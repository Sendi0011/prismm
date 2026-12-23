import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { isAccountId } from "./strkey-validation";
import type {
  AuthorizationEntry,
  ContractEvent,
  ContractInfo,
  ContractWasmInfo,
  InvocationHistoryItem,
  SimulationFootprint,
  StorageEntry,
} from "@/types";
import {
  coerceArgInput,
  decodeInvocation,
  decodeScVal,
  decodeSimulationAuthorizations,
  decodeSimulationEvents,
  decodeSimulationFootprint,
  describeAuthorizations,
  getSorobanResourceFeeCharges,
  parseContractWasmSpec,
  scValToDisplay,
  scValTypeLabel,
  type ParsedTypeDef,
  type SorobanResourceFeeCharges,
} from "./xdr";
import { config } from "./config";
// Re-exported for callers that already import key helpers from this module.
export {
  SIMPLE_STORAGE_KEY_KINDS,
  type SimpleStorageKeyKind,
} from "./storage-key-validation";
import type { HistoryPage, PageRequest } from "./history-cursor";
import { classifyStorageEntry, withStorageState } from "./storage-state";
import { EVENT_PAGE_SIZE, INVOCATION_PAGE_SIZE } from "./contract-lists";
import { cache } from "./request-cache";
import {
  isIndexerConfigured,
  getIndexedContract,
  getIndexedInvocations,
  getIndexedEvents,
  getIndexedStorageEntries,
  getIndexedStorageEntriesPage,
  getIndexedInvocationReturnValue,
  getIndexedTransactionEvents,
} from "./indexed-db";
import { encodeStorageCursor, type StorageCursor } from "./storage-cursor";
import { formatHostError } from "./contract-error";

const RPC_URL = config.sorobanRpcUrl;

let _server: rpc.Server | undefined;
function server(): rpc.Server {
  if (!_server) _server = new rpc.Server(RPC_URL, { timeout: 10_000 });
  return _server;
}

/**
 * Stellar Asset Contracts don't keep `name` / `symbol` / `decimals` as separate
 * instance keys — they pack all three into a single map under a `METADATA` key.
 * Read that map (and still accept the direct keys as a fallback for other
 * layouts), rendering the map's `decimal` field as `decimals`.
 */
export function extractSacAssetDetails(
  storage: xdr.ScMapEntry[]
): { name?: string; symbol?: string; decimals?: number } | undefined {
  const details: { name?: string; symbol?: string; decimals?: number } = {};
  for (const entry of storage) {
    const key = scValToDisplay(entry.key());
    if (key.includes("METADATA")) {
      const meta = decodeScVal(entry.val());
      if (meta && typeof meta === "object" && !Array.isArray(meta)) {
        const map = meta as Record<string, unknown>;
        if (typeof map.name === "string") details.name = map.name;
        if (typeof map.symbol === "string") details.symbol = map.symbol;
        const dec = Number(map.decimal);
        if (Number.isFinite(dec)) details.decimals = dec;
      }
      continue;
    }
    if (key === "name") details.name = scValToDisplay(entry.val());
    if (key === "symbol") details.symbol = scValToDisplay(entry.val());
    if (key === "decimals") {
      const dec = Number(scValToDisplay(entry.val()));
      if (Number.isFinite(dec)) details.decimals = dec;
    }
  }
  return details.name || details.symbol || details.decimals !== undefined
    ? details
    : undefined;
}

export type ContractInfoResult =
  | { status: "found"; info: ContractInfo }
  | { status: "missing" }
  | { status: "unavailable" };

/** Read a WASM code entry by hash. Returns null when RPC has no such entry or cannot answer. */
async function fetchCodeEntry(
  wasmHashHex: string
): Promise<rpc.Api.LedgerEntryResult | null> {
  try {
    const key = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHashHex, "hex") })
    );
    const { entries } = await server().getLedgerEntries(key);
    return entries[0]?.val ? entries[0] : null;
  } catch {
    return null;
  }
}

async function fetchContractInfo(
  contractId: string
): Promise<ContractInfoResult> {
  let key: xdr.LedgerKey;
  try {
    key = new Contract(contractId).getFootprint();
  } catch {
    return { status: "missing" };
  }

  let entry: rpc.Api.LedgerEntryResult | undefined;
  try {
    ({
      entries: [entry],
    } = await server().getLedgerEntries(key));
  } catch {
    return { status: "unavailable" };
  }
  if (!entry?.val) return { status: "missing" };

  let info: ContractInfo;
  try {
    const instance = entry.val.contractData().val().instance();
    const executable = instance.executable();
    const isWasm = executable.switch().name === "contractExecutableWasm";
    const instanceStorage: StorageEntry[] = (instance.storage() ?? []).map(
      (e) => ({
        key: scValToDisplay(e.key()),
        value: scValToDisplay(e.val()),
        durability: "instance" as const,
      })
    );

    const assetDetails = isWasm
      ? undefined
      : extractSacAssetDetails(instance.storage() ?? []);

    info = {
      executable: isWasm ? "wasm" : "stellar_asset",
      wasmHash: isWasm ? executable.wasmHash().toString("hex") : undefined,
      liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
      lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
      instanceStorage,
      assetDetails,
    };
  } catch {
    return { status: "unavailable" };
  }

  // The instance and the WASM code entry each have their own TTL. Read the code
  // entry in a second call, because its key needs the hash from the instance.
  const [latest, codeEntry] = await Promise.all([
    latestLedgerSeq(),
    info.wasmHash ? fetchCodeEntry(info.wasmHash) : Promise.resolve(null),
  ]);
  if (latest !== null) {
    info.instanceState = classifyStorageEntry(
      "persistent",
      info.liveUntilLedgerSeq,
      latest
    );
    if (codeEntry) {
      info.codeLiveUntilLedgerSeq = codeEntry.liveUntilLedgerSeq;
      info.codeState = classifyStorageEntry(
        "persistent",
        codeEntry.liveUntilLedgerSeq,
        latest
      );
    }
  }

  try {
    const indexed = await getIndexedContract(contractId);
    return {
      ...info,
      creator: indexed?.creator,
      deploymentLedger: indexed?.deploymentLedger,
    };
  } catch (err) {
    console.error("Failed to retrieve indexed contract info:", err);
    return info;
  }
}

/**
 * Request-scoped, memoised contract lookup. Multiple callers within the same
 * server request share a single RPC getLedgerEntries call and DB query.
 */
export const getContractInfo: (
  contractId: string
) => Promise<ContractInfoResult> = cache(fetchContractInfo);

/**
 * A storage key's type. Any Soroban spec type string is accepted — including
 * contract-defined unions/enums such as `DataKey` and compound types such as
 * `Vec<Symbol>` — so a key can be written exactly as the contract declares it.
 */
export type StorageKeyKind = string;

/**
 * Build a storage key ScVal with the same coercion the invoke tool uses, so
 * contract-defined and compound key types work here too. The four simple
 * kinds remain as the UI's presets.
 */
export function parseStorageKeyInput(
  raw: string,
  specType: StorageKeyKind,
  types: ParsedTypeDef[] = []
): xdr.ScVal {
  return coerceArgInput(raw, specType, types);
}

/** Latest ledger sequence, or null when RPC can't tell us (labels stay neutral then). */
async function latestLedgerSeq(): Promise<number | null> {
  try {
    return (await server().getLatestLedger()).sequence;
  } catch {
    return null;
  }
}

export async function lookupStorageEntry(
  contractId: string,
  key: xdr.ScVal,
  durability: "persistent" | "temporary"
): Promise<StorageEntry | null> {
  const keyDisplay = scValToDisplay(key);
  try {
    const [entry, latest] = await Promise.all([
      server().getContractData(
        contractId,
        key,
        durability === "temporary"
          ? rpc.Durability.Temporary
          : rpc.Durability.Persistent
      ),
      latestLedgerSeq(),
    ]);
    const found: StorageEntry = {
      key: keyDisplay,
      value: scValToDisplay(entry.val.contractData().val()),
      valueType: scValTypeLabel(entry.val.contractData().val()),
      durability,
      liveUntilLedgerSeq: entry.liveUntilLedgerSeq ?? undefined,
    };
    return latest === null ? found : withStorageState(found, latest);
  } catch {
    // getContractData throws for entries past their TTL, which looks identical
    // to a key that never existed. If the indexer saw the key, report its last
    // observation with the expired/archived label instead of "not found".
    if (!isIndexerConfigured()) return null;
    const indexed = await getIndexedStorageEntries(contractId);
    const match = indexed.find(
      (e) => e.keyDisplay === keyDisplay && e.durability === durability
    );
    if (!match) return null;
    const latest = await latestLedgerSeq();
    if (
      latest === null ||
      classifyStorageEntry(durability, match.liveUntilLedger, latest) === "live"
    ) {
      return null;
    }
    return withStorageState(
      {
        key: keyDisplay,
        value: match.valueDisplay,
        durability,
        liveUntilLedgerSeq: match.liveUntilLedger ?? undefined,
      },
      latest
    );
  }
}

export interface FullStoragePage {
  entries: StorageEntry[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

/** One page of a contract's full indexed storage. Requires an indexer; otherwise returns an empty page. */
export async function getFullStorageEntriesPage(
  contractId: string,
  { limit, cursor }: { limit: number; cursor?: StorageCursor }
): Promise<FullStoragePage> {
  if (!isIndexerConfigured()) return { entries: [], nextCursor: null };
  const [indexed, latest] = await Promise.all([
    getIndexedStorageEntriesPage(contractId, { limit, after: cursor }),
    latestLedgerSeq(),
  ]);
  return {
    entries: indexed.entries.map((e) => {
      const entry: StorageEntry = {
        key: e.keyDisplay,
        value: e.valueDisplay,
        durability: e.durability as StorageEntry["durability"],
        liveUntilLedgerSeq: e.liveUntilLedger ?? undefined,
      };
      return latest === null ? entry : withStorageState(entry, latest);
    }),
    nextCursor: indexed.nextCursor ? encodeStorageCursor(indexed.nextCursor) : null,
  };
}

/**
 * XLM held by a contract. The native asset contract keeps each holder's balance
 * as a persistent `Balance(<address>)` entry, so read that entry from the
 * native SAC. Returns the amount in stroops, or null when the contract has no
 * such entry (or RPC can't read it).
 */
export async function getContractXlmBalance(
  contractId: string
): Promise<bigint | null> {
  const nativeSac = Asset.native().contractId(config.networkPassphrase);
  const key = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("Balance"),
    new Address(contractId).toScVal(),
  ]);
  try {
    const entry = await server().getContractData(
      nativeSac,
      key,
      rpc.Durability.Persistent
    );
    const balance = scValToNative(entry.val.contractData().val()) as {
      amount: bigint;
    };
    return balance.amount;
  } catch {
    return null;
  }
}

/**
 * Cache of parsed WASM ABI results keyed by the WASM hash (hex string). A
 * WASM with a given hash is immutable on-chain, so the parsed result never
 * changes. The cache is bounded to 200 entries; the oldest entry is evicted
 * when the cap is reached.
 */
const wasmAbiCache = new Map<string, ContractWasmInfo>();
const WASM_CACHE_MAX = 200;

/**
 * Fetch WASM bytecode size and best-effort parse its embedded ABI (contract
 * spec), if any. Callers that already loaded the contract info can pass it in
 * to avoid a second lookup; otherwise the request-cached `getContractInfo` is
 * used so concurrent callers still share one RPC call.
 */
export async function getContractWasmInfo(
  contractId: string,
  providedInfo?: ContractInfo | null
): Promise<ContractWasmInfo | null> {
  try {
    // Read the WASM hash from the contract instance entry first so we can
    // serve a cache hit without downloading the bytecode at all.
    let info: ContractInfo | null;
    if (providedInfo === undefined) {
      const result = await getContractInfo(contractId);
      if (result.status !== "found") return null;
      info = result.info;
    } else {
      info = providedInfo;
    }
    if (info?.wasmHash && wasmAbiCache.has(info.wasmHash)) {
      return wasmAbiCache.get(info.wasmHash)!;
    }

    const wasm = await server().getContractWasmByContractId(contractId);
    // Parse once: the spec section is read once and all entry kinds are
    // extracted from that single pass.
    const parsed = parseContractWasmSpec(wasm);
    const result: ContractWasmInfo = {
      size: wasm.length,
      functions: parsed.functions,
      events: parsed.events,
      types: parsed.types,
      build: parsed.build,
    };

    if (info?.wasmHash) {
      if (wasmAbiCache.size >= WASM_CACHE_MAX) {
        // Evict the oldest entry (Map preserves insertion order).
        const firstKey = wasmAbiCache.keys().next().value;
        if (firstKey !== undefined) wasmAbiCache.delete(firstKey);
      }
      wasmAbiCache.set(info.wasmHash, result);
    }

    return result;
  } catch {
    return null;
  }
}

/** The raw WASM bytecode, for download. Null when RPC cannot return it. */
export async function getContractWasmBytes(
  contractId: string
): Promise<Buffer | null> {
  try {
    return await server().getContractWasmByContractId(contractId);
  } catch {
    return null;
  }
}

/** Exported for testing only — clears the in-memory WASM ABI cache. */
export function _clearWasmAbiCacheForTesting(): void {
  wasmAbiCache.clear();
}


export interface ContractEventsPage extends HistoryPage<ContractEvent> {
  /**
   * Human-readable reason the RPC lookup failed, or null on success. Kept
   * separate from `items` so an RPC outage isn't mistaken for a contract that
   * genuinely emitted no events.
   */
  error: string | null;
}

/**
 * One page of a contract's events, newest first. The indexer's history pages
 * by cursor. The RPC fallback only has its retention window, so it returns that
 * window once and never offers a next page; it has nothing older to continue to.
 */
export async function getContractEventsPage(
  contractId: string,
  request: PageRequest
): Promise<ContractEventsPage> {
  if (isIndexerConfigured()) {
    const indexed = await getIndexedEvents(contractId, request);
    return {
      items: indexed.items.map((e) => ({
        id: e.eventId,
        contractId,
        type: e.type,
        topic: e.topic,
        value: e.value,
        txHash: e.txHash,
        ledger: e.ledger,
        timestamp: e.createdAt,
      })),
      nextCursor: indexed.nextCursor,
      error: null,
    };
  }
  if (request.before) return { items: [], nextCursor: null, error: null };
  return {
    ...(await getContractEventsFromRpc(contractId, request.limit)),
    nextCursor: null,
  };
}

interface RpcEventsResult {
  items: ContractEvent[];
  error: string | null;
}

const RPC_HEALTH_CACHE_MS = 30_000;
let rpcOldestLedgerCache:
  { oldestLedger: number; expiresAt: number } | undefined;

async function rpcOldestLedger(s: rpc.Server): Promise<number | null> {
  const now = Date.now();
  if (rpcOldestLedgerCache && rpcOldestLedgerCache.expiresAt > now) {
    return rpcOldestLedgerCache.oldestLedger;
  }
  try {
    const health = await s.getHealth();
    if (!Number.isFinite(health.oldestLedger)) return null;
    rpcOldestLedgerCache = {
      oldestLedger: health.oldestLedger,
      expiresAt: now + RPC_HEALTH_CACHE_MS,
    };
    return health.oldestLedger;
  } catch {
    return null;
  }
}

/** Exported for testing only — clears the cached RPC retention window. */
export function _clearRpcHealthCacheForTesting(): void {
  rpcOldestLedgerCache = undefined;
}

async function getContractEventsFromRpc(
  contractId: string,
  limit: number
): Promise<RpcEventsResult> {
  try {
    const s = server();
    const latest = await s.getLatestLedger();
    const startLedger = Math.max(1, latest.sequence - 17280);
    
    let events: rpc.Api.EventResponse[] = [];
    let currentStart = startLedger;
    let cursor: string | undefined;

    while (events.length < limit) {
      const res = await s.getEvents({
        startLedger: currentStart,
        filters: [{ type: "contract", contractIds: [contractId] }],
        limit: 200,
        cursor,
      });

      if (res.events.length === 0) break;
      
      events = res.events;
      
      if (!res.latestLedger || res.events.length < 200) break;
      
      cursor = res.events[res.events.length - 1].pagingToken;
    }

    const items = events
      .slice(-limit)
      .map((e) => ({
        id: e.id,
        contractId,
        type: e.type,
        topic: e.topic.map(scValToDisplay),
        topicTypes: e.topic.map(scValTypeLabel),
        value: scValToDisplay(e.value),
        valueType: scValTypeLabel(e.value),
        txHash: e.txHash,
        ledger: e.ledger,
        timestamp: e.ledgerClosedAt,
      }))
      .reverse();
    return { items, error: null };
  } catch (err) {
    return {
      items: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}


export interface InvocationHistoryPage extends HistoryPage<InvocationHistoryItem> {
  /**
   * Human-readable reason the RPC lookup failed, or null on success. Kept
   * separate from `items`, as for ContractEventsPage, so an RPC outage is not
   * reported as a contract with no invocations.
   */
  error: string | null;
}

/** One page of a contract's invocation history. The RPC fallback pages as getContractEventsPage does. */
export async function getInvocationHistoryPage(
  contractId: string,
  request: PageRequest
): Promise<InvocationHistoryPage> {
  if (isIndexerConfigured()) {
    const indexed = await getIndexedInvocations(contractId, request);
    return {
      items: indexed.items.map((i) => ({
        txHash: i.txHash,
        ledger: i.ledger,
        timestamp: i.createdAt,
        functionName: i.functionName,
        args: Array.isArray(i.args) ? i.args.map((a) => String(a)) : undefined,
        successful: i.successful,
        caller: i.sourceAccount || undefined,
      })),
      nextCursor: indexed.nextCursor,
      error: null,
    };
  }
  if (request.before) return { items: [], nextCursor: null, error: null };
  return {
    ...(await getInvocationHistoryFromRpc(contractId, request.limit)),
    nextCursor: null,
  };
}

async function getInvocationHistoryFromRpc(
  contractId: string,
  limit: number
): Promise<{ items: InvocationHistoryItem[]; error: string | null }> {
  const { items: events, error } = await getContractEventsFromRpc(
    contractId,
    200
  );
  // Without this check an RPC outage would look like a contract with no calls.
  if (error) return { items: [], error };
  const txHashes = Array.from(new Set(events.map((e) => e.txHash))).slice(
    0,
    limit
  );

  const CONCURRENCY = 4;
  const items: (InvocationHistoryItem | null)[] = [];
  for (let i = 0; i < txHashes.length; i += CONCURRENCY) {
    const batch = txHashes.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (txHash): Promise<InvocationHistoryItem | null> => {
        try {
          const res = await server().getTransaction(txHash);
          if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND)
            return null;
          const invocation = decodeInvocation(res.envelopeXdr);
          return {
            txHash,
            ledger: res.ledger,
            timestamp: new Date(res.createdAt * 1000).toISOString(),
            functionName: invocation?.functionName,
            args: invocation?.args,
            successful: res.status === rpc.Api.GetTransactionStatus.SUCCESS,
          };
        } catch {
          return null;
        }
      })
    );
    items.push(...results);
  }

  return {
    items: items
      .filter((i): i is InvocationHistoryItem => i !== null)
      .sort((a, b) => b.ledger - a.ledger),
    error: null,
  };
}

export async function getInvocationReturnValue(
  txHash: string
): Promise<string | null> {
  try {
    const indexed = await getIndexedInvocationReturnValue(txHash);
    if (indexed !== null) return indexed;
  } catch (err) {
    console.error("Failed to retrieve indexed invocation return value:", err);
  }

  try {
    const res = await server().getTransaction(txHash);
    if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) return null;
    return res.returnValue ? scValToDisplay(res.returnValue) : null;
  } catch {
    return null;
  }
}

/**
 * Charged Soroban resource fees from RPC transaction meta (ext v1). Null when
 * unavailable (non-Soroban tx, meta missing, or RPC not reachable).
 */
export async function getTransactionResourceFeeCharges(
  txHash: string
): Promise<SorobanResourceFeeCharges | null> {
  try {
    const res = await server().getTransaction(txHash);
    if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return null;
    const meta = (res as { resultMetaXdr?: xdr.TransactionMeta; resultMeta?: xdr.TransactionMeta })
      .resultMetaXdr ?? (res as { resultMeta?: xdr.TransactionMeta }).resultMeta;
    if (!meta) return null;
    return getSorobanResourceFeeCharges(meta);
  } catch {
    return null;
  }
}

/**
 * Convert the contract events RPC reports for one transaction, grouped by
 * operation, into the same shape the event log renders everywhere else.
 */
export function contractEventsFromRpc(
  groups: xdr.ContractEvent[][],
  txHash: string,
  ledger: number,
  timestamp: string
): ContractEvent[] {
  return groups.flat().flatMap((event, i): ContractEvent[] => {
    try {
      const id = event.contractId();
      if (!id) return [];
      const body = event.body().v0();
      return [
        {
          id: `${txHash}-${i}`,
          contractId: StrKey.encodeContract(id as unknown as Buffer),
          type: event.type().name,
          topic: body.topics().map(scValToDisplay),
          topicTypes: body.topics().map(scValTypeLabel),
          value: scValToDisplay(body.data()),
          valueType: scValTypeLabel(body.data()),
          txHash,
          ledger,
          timestamp,
        },
      ];
    } catch {
      // A malformed event shouldn't hide the rest of the transaction's events.
      return [];
    }
  });
}

/**
 * The contract events a transaction emitted: from the indexer when it is
 * configured, otherwise from RPC while it still holds the transaction.
 */
export async function getTransactionEvents(
  txHash: string
): Promise<ContractEvent[]> {
  try {
    const indexed = await getIndexedTransactionEvents(txHash);
    if (indexed !== null) {
      return indexed.map((e) => ({
        id: e.eventId,
        contractId: e.contractId,
        type: e.type,
        topic: e.topic,
        value: e.value,
        txHash: e.txHash,
        ledger: e.ledger,
        timestamp: e.createdAt,
      }));
    }
  } catch (err) {
    console.error("Failed to retrieve indexed transaction events:", err);
  }

  try {
    const res = await server().getTransaction(txHash);
    if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return [];
    return contractEventsFromRpc(
      res.events.contractEventsXdr,
      txHash,
      res.ledger,
      new Date(res.createdAt * 1000).toISOString()
    );
  } catch {
    return [];
  }
}

/**
 * The first host error in a transaction's diagnostic events, formatted the way
 * Stellar tooling prints it. Each error the host raises is recorded as a topic
 * `scvError`, so that is what is searched for.
 */
export function hostErrorFromDiagnostics(
  diagnostics: xdr.DiagnosticEvent[]
): string | null {
  for (const diagnostic of diagnostics) {
    try {
      for (const topic of diagnostic.event().body().v0().topics()) {
        if (topic.switch().name === "scvError")
          return formatHostError(topic.error());
      }
    } catch {
      // A malformed diagnostic shouldn't hide the ones after it.
    }
  }
  return null;
}

/**
 * The host error that trapped a failed Soroban transaction, read from the
 * diagnostic events RPC keeps for recent transactions. Null when there is none.
 */
export async function getTransactionHostError(
  txHash: string
): Promise<string | null> {
  try {
    const res = await server().getTransaction(txHash);
    if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return null;
    return hostErrorFromDiagnostics(res.diagnosticEventsXdr ?? []);
  } catch {
    return null;
  }
}

export interface NetworkActivityItem {
  contractId: string;
  topic: string;
  txHash: string;
  ledger: number;
  timestamp: string;
}

export async function getRecentNetworkActivity(
  limit = 5
): Promise<NetworkActivityItem[]> {
  try {
    const s = server();
    const latest = await s.getLatestLedger();
    
    let events: rpc.Api.EventResponse[] = [];
    let currentStart = Math.max(1, latest.sequence - 100);
    let cursor: string | undefined;

    while (events.length < limit) {
      const res = await s.getEvents({
        startLedger: currentStart,
        filters: [{ type: "contract" }],
        limit: 200,
        cursor,
      });

      if (res.events.length === 0) break;
      
      events = res.events;
      
      if (!res.latestLedger || res.events.length < 200) break;
      
      cursor = res.events[res.events.length - 1].pagingToken;
    }

    return events
      .slice(-limit)
      .map((e) => ({
        contractId: e.contractId?.toString() ?? "",
        topic: e.topic[0] ? scValToDisplay(e.topic[0]) : "event",
        txHash: e.txHash,
        ledger: e.ledger,
        timestamp: e.ledgerClosedAt,
      }))
      .reverse();
  } catch {
    return [];
  }
}

export interface SimulationResult {
  success: boolean;
  returnValue?: string;
  error?: string;
  resourceFeeStroops?: string;
  instructions?: number;
  /** Decoded authorization entries (signer + call tree) from `result.auth`. */
  auth?: AuthorizationEntry[];
  /** Contract events emitted during the simulation. */
  events?: ContractEvent[];
  /** Storage footprint and I/O figures from `transactionData`. */
  footprint?: SimulationFootprint;
  needsRestore?: {
    minResourceFeeStroops: string;
  };
}

export async function simulateInvocation(
  contractId: string,
  functionName: string,
  args: xdr.ScVal[],
  /** G… account to simulate as. A random, unfunded one is used when left out. */
  sourceAddress?: string
): Promise<SimulationResult> {
  try {
    const network = config.networkPassphrase;
    if (sourceAddress !== undefined && !isAccountId(sourceAddress)) {
      return { success: false, error: "Invalid source account address" };
    }
    // A chosen account is loaded so the transaction carries its real sequence number.
    const source = sourceAddress
      ? await server().getAccount(sourceAddress)
      : new Account(Keypair.random().publicKey(), "0");
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(source, {
      fee: BASE_FEE,
      networkPassphrase: network,
    })
      .addOperation(contract.call(functionName, ...args))
      .setTimeout(30)
      .build();

    const sim = await server().simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      return { success: false, error: sim.error };
    }
    if (rpc.Api.isSimulationRestore(sim)) {
      return {
        success: false,
        error: "Simulation requires restoring archived entries",
        needsRestore: {
          minResourceFeeStroops: sim.restorePreamble.minResourceFee,
        },
      };
    }
    const resources = sim.transactionData.build().resources();
    return {
      success: true,
      returnValue: sim.result?.retval
        ? scValToDisplay(sim.result.retval)
        : undefined,
      resourceFeeStroops: String(sim.minResourceFee),
      instructions: resources.instructions(),
      auth: sim.result?.auth
        ? decodeSimulationAuthorizations(sim.result.auth)
        : undefined,
      events: decodeSimulationEvents(sim.events, contractId),
      footprint: decodeSimulationFootprint(resources),
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
