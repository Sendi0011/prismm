import { Pool, type PoolConfig } from "pg";
import { takePage, type HistoryPage, type PageRequest } from "./history-cursor";
import type { StorageCursor } from "./storage-cursor";

let pool: Pool | undefined;

/** pg's own defaults, pinned here so the pool behaves the same across pg upgrades. */
const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 10_000;

type EnvLike = Record<string, string | undefined>;

function parsePositiveInt(
  name: string,
  raw: string | undefined,
  fallback: number
): number {
  const value = raw?.trim();
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(
      `${name} must be a positive integer, got ${JSON.stringify(raw)}`
    );
  }
  return parsed;
}

/**
 * `DATABASE_SSL` turns on TLS for managed Postgres. `no-verify` encrypts without
 * validating the server certificate, for providers whose CA is not in Node's
 * trust store. Unset means no TLS, which is what local compose uses.
 */
function parseSsl(raw: string | undefined): PoolConfig["ssl"] {
  const value = raw?.trim().toLowerCase();
  if (!value || value === "false") return undefined;
  if (value === "true") return true;
  if (value === "no-verify") return { rejectUnauthorized: false };
  throw new Error(
    `DATABASE_SSL must be "true", "false" or "no-verify", got ${JSON.stringify(raw)}`
  );
}

/** Build the pool's config from an environment, defaulting to pg's values. */
export function poolConfigFromEnv(env: EnvLike): PoolConfig {
  return {
    connectionString: env.DATABASE_URL,
    max: parsePositiveInt(
      "DATABASE_POOL_MAX",
      env.DATABASE_POOL_MAX,
      DEFAULT_POOL_MAX
    ),
    idleTimeoutMillis: parsePositiveInt(
      "DATABASE_IDLE_TIMEOUT_MS",
      env.DATABASE_IDLE_TIMEOUT_MS,
      DEFAULT_IDLE_TIMEOUT_MS
    ),
    ssl: parseSsl(env.DATABASE_SSL),
  };
}

/** Whether a Postgres-backed indexer is configured for this deployment (see indexer/). */
export function isIndexerConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

/** Test whether the configured Postgres database is reachable and accepting queries. */
export async function checkDatabaseHealth(): Promise<boolean> {
  if (!isIndexerConfigured()) return true;
  try {
    const { rows } = await getPool().query("SELECT 1 as healthy");
    return rows.length > 0;
  } catch {
    return false;
  }
}

function getPool(): Pool {
  if (!pool) pool = new Pool(poolConfigFromEnv(process.env));
  return pool;
}

export interface IndexedInvocation {
  txHash: string;
  ledger: number;
  createdAt: string;
  functionName: string;
  args: unknown;
  successful: boolean;
  sourceAccount: string;
}

/** The stored return value for a transaction, when the indexer has one. */
export async function getIndexedInvocationReturnValue(
  txHash: string
): Promise<string | null> {
  if (!isIndexerConfigured()) return null;
  const { rows } = await getPool().query(
    `SELECT "returnValue" FROM "Invocation" WHERE "txHash" = $1`,
    [txHash]
  );
  return rows[0]?.returnValue ?? null;
}

/**
 * One page of a contract's invocation history since the indexer started, newest
 * first. `before` continues from the cursor a previous page returned.
 */
export async function getIndexedInvocations(
  contractId: string,
  { limit, before }: PageRequest
): Promise<HistoryPage<IndexedInvocation>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  const { rows } = await getPool().query(
    `SELECT id, "txHash", ledger, "createdAt", "functionName", args, successful, "sourceAccount", "applicationOrder", "opIndex"
     FROM "Invocation"
     WHERE "contractId" = $1
       AND ($2::int IS NULL OR (ledger, "applicationOrder", "opIndex", id) < ($2::int, $3::int, $4::int, $5::text))
     ORDER BY ledger DESC,
              "applicationOrder" DESC NULLS LAST,
              "opIndex" DESC,
              id DESC
     LIMIT $6`,
    [contractId, before?.ledger ?? null, before?.applicationOrder ?? null, before?.opIndex ?? null, before?.id ?? null, limit + 1]
  );
  const page = takePage(rows, limit);
  return {
    items: page.rows.map((r) => ({
      txHash: r.txHash,
      ledger: r.ledger,
      createdAt: r.createdAt.toISOString(),
      functionName: r.functionName,
      args: r.args,
      successful: r.successful,
      sourceAccount: r.sourceAccount,
    })),
    nextCursor: page.nextCursor,
  };
}

export interface IndexedContract {
  creator: string;
  deploymentLedger: number;
}

export async function getIndexedContract(
  contractId: string
): Promise<IndexedContract | null> {
  if (!isIndexerConfigured()) return null;
  const { rows } = await getPool().query(
    `SELECT creator, "deploymentLedger" FROM "Contract" WHERE "contractId" = $1`,
    [contractId]
  );
  if (!rows[0]) return null;
  return {
    creator: rows[0].creator,
    deploymentLedger: rows[0].deploymentLedger,
  };
}

export interface IndexedContractByCreator {
  contractId: string;
  deploymentLedger: number;
}

export async function getIndexedContractsByCreator(
  creator: string
): Promise<IndexedContractByCreator[]> {
  if (!isIndexerConfigured()) return [];
  const { rows } = await getPool().query(
    `SELECT "contractId", "deploymentLedger" FROM "Contract" WHERE creator = $1 ORDER BY "deploymentLedger" DESC`,
    [creator]
  );
  return rows.map((r) => ({
    contractId: r.contractId,
    deploymentLedger: r.deploymentLedger,
  }));
}

export interface IndexedEvent {
  eventId: string;
  type: string;
  topic: string[];
  value: string;
  txHash: string;
  ledger: number;
  createdAt: string;
}

/**
 * One page of a contract's event history since the indexer started, newest
 * first. `before` continues from the cursor a previous page returned.
 */
/** Every contract event the indexer recorded for one transaction, in emission order. */
export async function getIndexedTransactionEvents(
  txHash: string
): Promise<(IndexedEvent & { contractId: string })[] | null> {
  if (!isIndexerConfigured()) return null;
  const { rows } = await getPool().query(
    `SELECT id, "eventId", "contractId", type, topic, value, ledger, "createdAt", "opIndex", "eventIndex"
     FROM "ContractEventRecord"
     WHERE "txHash" = $1
     ORDER BY ledger, "opIndex", "eventIndex"`,
    [txHash]
  );
  return rows.map((r) => ({
    eventId: r.eventId,
    contractId: r.contractId,
    type: r.type,
    topic: r.topic,
    value: r.value,
    txHash,
    ledger: r.ledger,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getIndexedEvents(
  contractId: string,
  { limit, before }: PageRequest
): Promise<HistoryPage<IndexedEvent>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  const { rows } = await getPool().query(
    `SELECT id, "eventId", type, topic, value, "txHash", ledger, "createdAt", "applicationOrder", "opIndex", "eventIndex"
     FROM "ContractEventRecord"
     WHERE "contractId" = $1
       AND ($2::int IS NULL OR (ledger, "applicationOrder", "opIndex", "eventIndex", id) < ($2::int, $3::int, $4::int, $5::int, $6::text))
     ORDER BY ledger DESC, "applicationOrder" DESC NULLS LAST, "opIndex" DESC, "eventIndex" DESC, id DESC
     LIMIT $7`,
    [contractId, before?.ledger ?? null, before?.applicationOrder ?? null, before?.opIndex ?? null, before?.eventIndex ?? null, before?.id ?? null, limit + 1]
  );
  const page = takePage(rows, limit);
  return {
    items: page.rows.map((r) => ({
      eventId: r.eventId,
      type: r.type,
      topic: r.topic,
      value: r.value,
      txHash: r.txHash,
      ledger: r.ledger,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

/**
 * Key the indexer stores for an instance's WASM hash (see indexer decode.ts).
 * It is bookkeeping for upgrade tracking, not a contract storage key.
 */
export const WASM_HASH_KEY = "__wasm_hash__";

export interface IndexedStorageEntry {
  liveUntilLedger: number | null;
  durability: string;
  keyDisplay: string;
  valueDisplay: string;
  ledger: number;
}

/**
 * Every storage key the indexer has ever seen for this contract, at its
 * most recent known value — the full-enumeration capability plain RPC
 * access can't provide at all. Only reflects activity since the indexer
 * started (forward-only, no historical backfill).
 */
export async function getIndexedStorageEntries(
  contractId: string
): Promise<IndexedStorageEntry[]> {
  if (!isIndexerConfigured()) return [];
  const { rows } = await getPool().query(
    `SELECT latest.*, ttl."liveUntilLedger" FROM (
       SELECT DISTINCT ON (durability, "keyDisplay")
         durability, "keyDisplay", "valueDisplay", ledger, "changeType", "keyHash"
       FROM "StorageChange"
       WHERE "contractId" = $1 AND "changeType" != 'state'
       ORDER BY durability, "keyDisplay", ledger DESC, id DESC
     ) latest
     LEFT JOIN LATERAL (
       SELECT "liveUntilLedger" FROM "TtlChange"
       WHERE "keyHash" = latest."keyHash"
       ORDER BY ledger DESC, id DESC LIMIT 1
     ) ttl ON TRUE`,
    [contractId]
  );
  return rows
    .filter((r) => r.changeType !== "removed")
    .filter(
      (r) => !(r.durability === "instance" && r.keyDisplay === WASM_HASH_KEY)
    )
    .map((r) => ({
      durability: r.durability,
      keyDisplay: r.keyDisplay,
      valueDisplay: r.valueDisplay,
      ledger: r.ledger,
      liveUntilLedger: r.liveUntilLedger ?? null,
    }));
}

export interface IndexedWasmUpgrade {
  wasmHash: string;
  ledger: number;
  txHash: string;
  createdAt: string;
}

/**
 * Keep only the entries where the WASM hash changed, so the first entry is the
 * deployed code and each later one is an upgrade. The indexer writes the
 * instance row on every instance update, so unchanged hashes repeat. Input
 * must be in ledger order.
 */
export function collapseWasmHashChanges<T extends { wasmHash: string }>(
  changes: T[]
): T[] {
  const out: T[] = [];
  for (const change of changes) {
    if (out.length === 0 || out[out.length - 1].wasmHash !== change.wasmHash) {
      out.push(change);
    }
  }
  return out;
}

/** Every WASM hash the contract's instance has had since the indexer started, oldest first. */
export async function getIndexedWasmUpgrades(
  contractId: string
): Promise<IndexedWasmUpgrade[]> {
  if (!isIndexerConfigured()) return [];
  const { rows } = await getPool().query(
    `SELECT "valueDisplay", ledger, "txHash", "createdAt"
     FROM "StorageChange"
     WHERE "contractId" = $1
       AND durability = 'instance'
       AND "keyDisplay" = $2
       AND "changeType" IN ('created', 'updated')
     ORDER BY ledger, "opIndex", id`,
    [contractId, WASM_HASH_KEY]
  );
  return collapseWasmHashChanges(
    rows.map((r) => ({
      wasmHash: r.valueDisplay,
      ledger: r.ledger,
      txHash: r.txHash,
      createdAt: r.createdAt.toISOString(),
    }))
  );
}

/**
 * One page of a contract's full storage listing, keyed by durability and key
 * and ordered the same way. `after` continues from the previous page's last key.
 * Keys whose latest change is a removal are left out.
 */
export async function getIndexedStorageEntriesPage(
  contractId: string,
  { limit, after }: { limit: number; after?: StorageCursor }
): Promise<{ entries: IndexedStorageEntry[]; nextCursor: StorageCursor | null }> {
  if (!isIndexerConfigured()) return { entries: [], nextCursor: null };
  const { rows } = await getPool().query(
    `SELECT latest.*, ttl."liveUntilLedger" FROM (
       SELECT DISTINCT ON (durability, "keyDisplay")
         durability, "keyDisplay", "valueDisplay", ledger, "changeType", "keyHash"
       FROM "StorageChange"
       WHERE "contractId" = $1 AND "changeType" != 'state'
         AND ($2::text IS NULL OR (durability, "keyDisplay") > ($2::text, $3::text))
       ORDER BY durability, "keyDisplay", ledger DESC, id DESC
     ) latest
     LEFT JOIN LATERAL (
       SELECT "liveUntilLedger" FROM "TtlChange"
       WHERE "keyHash" = latest."keyHash"
       ORDER BY ledger DESC, id DESC LIMIT 1
     ) ttl ON TRUE
     WHERE latest."changeType" != 'removed'
     ORDER BY latest.durability, latest."keyDisplay"
     LIMIT $4`,
    [contractId, after?.durability ?? null, after?.keyDisplay ?? null, limit + 1]
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    entries: page.map((r) => ({
      durability: r.durability,
      keyDisplay: r.keyDisplay,
      valueDisplay: r.valueDisplay,
      ledger: r.ledger,
      liveUntilLedger: r.liveUntilLedger ?? null,
    })),
    nextCursor: rows.length > limit && last ? { durability: last.durability, keyDisplay: last.keyDisplay } : null,
  };
}

export interface IndexedGap {
  fromLedger: number;
  toLedger: number;
  reason: string;
  createdAt: string;
}

/**
 * Ledger ranges the live indexer skipped without indexing (see indexer's
 * IndexerGap). Gaps apply to every contract, so this is not keyed by contract.
 */
export async function getIndexedGaps(): Promise<IndexedGap[]> {
  if (!isIndexerConfigured()) return [];
  const { rows } = await getPool().query(
    `SELECT "fromLedger", "toLedger", reason, "createdAt"
     FROM "IndexerGap"
     ORDER BY "fromLedger"`
  );
  return rows.map((r) => ({
    fromLedger: r.fromLedger,
    toLedger: r.toLedger,
    reason: r.reason,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** How far the indexer has processed, and when it last made progress. */
export interface IndexerCursorStatus {
  lastLedger: number;
  updatedAt: string;
}

/**
 * The singleton IndexerCursor row. `updatedAt` advances whenever the indexer
 * commits progress, so comparing it with now tells us whether indexed lists
 * are actually current or silently stale.
 */
export async function getIndexerCursor(): Promise<IndexerCursorStatus | null> {
  if (!isIndexerConfigured()) return null;
  const { rows } = await getPool().query(
    `SELECT "lastLedger", "updatedAt" FROM "IndexerCursor" WHERE id = 1`
  );
  if (!rows[0]) return null;
  return {
    lastLedger: rows[0].lastLedger,
    updatedAt: rows[0].updatedAt.toISOString(),
  };
}
