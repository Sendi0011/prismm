import { createHash } from "node:crypto";
import { Address, StrKey, xdr } from "@stellar/stellar-sdk";
import { scValToDisplay } from "@prism/scval-display";

// Shared with the frontend so a value renders the same string in both.
export { scValToDisplay };

function scValToXdr(val: xdr.ScVal): string {
  return val.toXDR("base64");
}

export interface DecodedInvocation {
  contractId: string;
  functionName: string;
  args: unknown;
  opIndex: number;
  applicationOrder?: number;
}

function unwrapTx(envelope: xdr.TransactionEnvelope) {
  return envelope.switch().name === "envelopeTypeTxFeeBump"
    ? envelope.feeBump().tx().innerTx().v1().tx()
    : envelope.v1().tx();
}

export function decodeInvocation(
  envelope: xdr.TransactionEnvelope
): DecodedInvocation[] {
  const invocations: DecodedInvocation[] = [];
  try {
    const tx = unwrapTx(envelope);
    for (let opIndex = 0; opIndex < tx.operations().length; opIndex++) {
      try {
        const op = tx.operations()[opIndex];
        if (op.body().switch().name !== "invokeHostFunction") continue;
        const hostFn = op.body().invokeHostFunctionOp().hostFunction();
        if (hostFn.switch().name !== "hostFunctionTypeInvokeContract") continue;
        const invoke = hostFn.invokeContract();
        invocations.push({
          contractId: Address.fromScAddress(invoke.contractAddress()).toString(),
          functionName: invoke.functionName().toString(),
          args: invoke.args().map(scValToDisplay),
          opIndex,
        });
      } catch (err) {
        console.warn(`Failed to decode operation at index ${opIndex}:`, err);
      }
    }
    return invocations;
  } catch {
    return [];
  }
}

export function extractInvocationReturnValue(
  meta: xdr.TransactionMeta
): string | null {
  const returnValue = sorobanReturnValue(meta);
  return returnValue ? scValToDisplay(returnValue) : null;
}

export interface DecodedContractCreation {
  contractId: string;
  creator: string;
  /** Hex hash of the uploaded WASM the contract was deployed from; null for a Stellar Asset Contract. */
  wasmHash: string | null;
}

export function decodeContractCreation(
  envelope: xdr.TransactionEnvelope,
  meta: xdr.TransactionMeta,
  creator: string
): DecodedContractCreation | null {
  try {
    const tx = unwrapTx(envelope);
    const hostFunctions = tx.operations().flatMap((op) =>
      op.body().switch().name === "invokeHostFunction" ? [op.body().invokeHostFunctionOp().hostFunction()] : []
    );
    const creation = hostFunctions.find((hostFunction) => {
      const kind = hostFunction.switch().name;
      return (
        kind === "hostFunctionTypeCreateContract" ||
        kind === "hostFunctionTypeCreateContractV2"
      );
    });
    if (!creation) return null;
    const returnValue = sorobanReturnValue(meta);
    if (!returnValue) return null;
    if (returnValue.switch().name !== "scvAddress") return null;
    const args =
      creation.switch().name === "hostFunctionTypeCreateContractV2" ? creation.createContractV2() : creation.createContract();
    const executable = args.executable();
    return {
      contractId: Address.fromScAddress(returnValue.address()).toString(),
      creator,
      wasmHash:
        executable.switch().name === "contractExecutableWasm" ? executable.wasmHash().toString("hex") : null,
    };
  } catch {
    return null;
  }
}

function sorobanReturnValue(meta: xdr.TransactionMeta): xdr.ScVal | null {
  try {
    if (meta.switch() === 3)
      return meta.v3().sorobanMeta()?.returnValue() ?? null;
    if (meta.switch() === 4)
      return meta.v4().sorobanMeta()?.returnValue() ?? null;
  } catch {
    return null;
  }
  return null;
}

export interface DecodedStorageChange {
  contractId: string;
  durability: "persistent" | "temporary" | "instance";
  keyDisplay: string;
  keyXdr: string;
  valueDisplay: string | null;
  changeType: "created" | "updated" | "removed" | "state" | "restored";
  keyHash?: string;
  opIndex: number;
}

/**
 * Extract every ContractData ledger-entry change from a transaction's
 * per-operation meta. Includes "state" rows (the entry's value immediately
 * before this operation) alongside created/updated/removed, giving a full
 * append-only change log rather than just latest-value snapshots.
 */
/** Hash the XDR LedgerKey exactly as Stellar TTL entries reference it. */
function contractDataKeyHash(cd: {
  contract(): xdr.ScAddress;
  key(): xdr.ScVal;
  durability(): xdr.ContractDataDurability;
}): string {
  const key = new xdr.LedgerKeyContractData({
    contract: cd.contract(),
    key: cd.key(),
    durability: cd.durability(),
  });
  return createHash("sha256")
    .update(xdr.LedgerKey.contractData(key).toXDR())
    .digest("hex");
}

export interface DecodedTtlChange {
  keyHash: string;
  liveUntilLedger: number | null;
  changeType?: "created" | "updated" | "removed" | "restored";
}

/** TTL ledger entries carry the hash of their corresponding contract-data key. */
export function extractTtlChanges(
  meta: xdr.TransactionMeta
): DecodedTtlChange[] {
  const version = meta.switch();
  const value = version === 4 ? meta.v4() : version === 3 ? meta.v3() : null;
  if (!value) return [];
  const changes: DecodedTtlChange[] = [];
  for (const operation of value.operations()) {
    for (const change of operation.changes()) {
      const kind = change.switch().name;
      if (kind === "ledgerEntryRemoved") {
        const key = change.removed();
        if (key.switch().name === "ttl") {
          changes.push({
            keyHash: Buffer.from(key.ttl().keyHash()).toString("hex"),
            liveUntilLedger: null,
            changeType: "removed",
          });
        }
        continue;
      }
      const entry =
        kind === "ledgerEntryCreated"
          ? change.created()
          : kind === "ledgerEntryUpdated"
            ? change.updated()
            : kind === "ledgerEntryRestored"
              ? change.restored()
              : null;
      if (!entry || entry.data().switch().name !== "ttl") continue;
      const ttl = entry.data().ttl();
      const changeType =
        kind === "ledgerEntryCreated"
          ? "created"
          : kind === "ledgerEntryUpdated"
            ? "updated"
            : "restored";
      changes.push({
        keyHash: Buffer.from(ttl.keyHash()).toString("hex"),
        liveUntilLedger: ttl.liveUntilLedgerSeq(),
        changeType,
      });
    }
  }
  return changes;
}

export function extractStorageChanges(
  meta: xdr.TransactionMeta
): DecodedStorageChange[] {
  const switchValue = meta.switch();
  const v =
    switchValue === 4 ? meta.v4() : switchValue === 3 ? meta.v3() : null;
  if (!v) return [];

  const out: DecodedStorageChange[] = [];
  for (let opIndex = 0; opIndex < v.operations().length; opIndex++) {
    const opMeta = v.operations()[opIndex];
    const changes = opMeta.changes();

    // Build a map of instance state entries for quick lookup
    const instanceStateMap = new Map<string, xdr.ContractDataEntry>();
    for (const change of changes) {
      const kind = change.switch().name;
      if (kind !== "ledgerEntryState") continue;
      const entry = change.state();
      const data = entry.data();
      if (data.switch().name !== "contractData") continue;
      const cd = data.contractData();
      if (cd.key().switch().name === "scvLedgerKeyContractInstance") {
        const contractId = Address.fromScAddress(cd.contract()).toString();
        instanceStateMap.set(contractId, cd);
      }
    }

    for (const change of changes) {
      const kind = change.switch().name;
      if (kind === "ledgerEntryRemoved") {
        const key = change.removed();
        if (key.switch().name !== "contractData") continue;
        const cd = key.contractData();
        out.push({
          contractId: Address.fromScAddress(cd.contract()).toString(),
          durability: cd.durability().name as "persistent" | "temporary",
          keyDisplay: scValToDisplay(cd.key()),
          keyXdr: scValToXdr(cd.key()),
          valueDisplay: null,
          changeType: "removed",
          keyHash: contractDataKeyHash(cd),
          opIndex,
        });
        continue;
      }

      const entry =
        kind === "ledgerEntryCreated"
          ? change.created()
          : kind === "ledgerEntryUpdated"
            ? change.updated()
            : kind === "ledgerEntryState"
              ? change.state()
              : kind === "ledgerEntryRestored"
                ? change.restored()
                : null;
      if (!entry) continue;

      const data = entry.data();
      if (data.switch().name !== "contractData") continue;
      const cd = data.contractData();
      const isInstanceKey =
        cd.key().switch().name === "scvLedgerKeyContractInstance";
      const changeType =
        kind === "ledgerEntryCreated"
          ? "created"
          : kind === "ledgerEntryUpdated"
            ? "updated"
            : kind === "ledgerEntryRestored"
              ? "restored"
              : "state";
      const contractId = Address.fromScAddress(cd.contract()).toString();

      if (isInstanceKey) {
        const preImage = kind === "ledgerEntryUpdated" ? instanceStateMap.get(contractId)?.val() : undefined;
        out.push(
          ...expandInstanceEntry(contractId, cd.val(), changeType, opIndex, preImage).map(
            (row) => ({
              ...row,
              keyHash: contractDataKeyHash(cd),
            })
          )
        );
        continue;
      }

      out.push({
        contractId,
        durability: cd.durability().name as "persistent" | "temporary",
        keyDisplay: scValToDisplay(cd.key()),
        keyXdr: scValToXdr(cd.key()),
        valueDisplay: scValToDisplay(cd.val()),
        changeType,
        keyHash: contractDataKeyHash(cd),
        opIndex,
      });
    }
  }
  return out;
}

/**
 * The contract instance entry's value is an ScContractInstance struct
 * (executable + an instance-storage map), not plain data — unpack it into
 * one row for the WASM hash (tracks upgrades) plus one row per instance
 * storage entry, rather than dumping the struct as an opaque blob.
 *
 * When an updated entry is compared with its pre-image (state), emit
 * "removed" rows for keys that disappeared.
 */
function expandInstanceEntry(
  contractId: string,
  val: xdr.ScVal,
  changeType: DecodedStorageChange["changeType"],
  opIndex: number,
  preImage?: xdr.ScVal
): DecodedStorageChange[] {
  if (val.switch().name !== "scvContractInstance") return [];
  const instance = val.instance();
  const out: DecodedStorageChange[] = [];

  const executable = instance.executable();
  if (executable.switch().name === "contractExecutableWasm") {
    out.push({
      contractId,
      durability: "instance",
      keyDisplay: "__wasm_hash__",
      keyXdr: "__wasm_hash__",
      valueDisplay: executable.wasmHash().toString("hex"),
      changeType,
      opIndex,
    });
  }

  const currentKeys = new Map(
    (instance.storage() ?? []).map((entry) => [
      scValToXdr(entry.key()),
      entry,
    ])
  );

  for (const entry of instance.storage() ?? []) {
    out.push({
      contractId,
      durability: "instance",
      keyDisplay: scValToDisplay(entry.key()),
      keyXdr: scValToXdr(entry.key()),
      valueDisplay: scValToDisplay(entry.val()),
      changeType,
      opIndex,
    });
  }

  if (preImage && preImage.switch().name === "scvContractInstance" && changeType === "updated") {
    const oldInstance = preImage.instance();
    const oldKeys = new Map(
      (oldInstance.storage() ?? []).map((entry) => [
        scValToXdr(entry.key()),
        entry,
      ])
    );

    for (const [oldKeyXdr] of oldKeys) {
      if (!currentKeys.has(oldKeyXdr)) {
        const oldEntry = oldKeys.get(oldKeyXdr)!;
        out.push({
          contractId,
          durability: "instance",
          keyDisplay: scValToDisplay(oldEntry.key()),
          keyXdr: oldKeyXdr,
          valueDisplay: null,
          changeType: "removed",
          opIndex,
        });
      }
    }
  }

  return out;
}

export interface DecodedEvent {
  eventId: string;
  contractId: string;
  type: string;
  topic: string[];
  value: string;
  opIndex?: number;
  eventIndex?: number;
  applicationOrder?: number;
}

/**
 * Extract contract-type events (skips system/diagnostic) from a transaction's
 * meta. V4 carries events per operation; V3 carries them once on the
 * transaction's Soroban meta. A Soroban transaction has exactly one operation,
 * so V3's events are attributed to operation 0.
 */
export function extractEvents(
  meta: xdr.TransactionMeta,
  txHash: string
): DecodedEvent[] {
  const switchValue = meta.switch();
  if (switchValue === 3) {
    const events = meta.v3().sorobanMeta()?.events() ?? [];
    return events.flatMap((event, eventIndex) =>
      decodeEvent(event, txHash, 0, eventIndex)
    );
  }
  if (switchValue !== 4) return [];

  const out: DecodedEvent[] = [];
  meta
    .v4()
    .operations()
    .forEach((opMeta, opIndex) => {
      opMeta.events().forEach((event, eventIndex) => {
        out.push(...decodeEvent(event, txHash, opIndex, eventIndex));
      });
    });
  return out;
}

function decodeEvent(
  event: xdr.ContractEvent,
  txHash: string,
  opIndex: number,
  eventIndex: number
): DecodedEvent[] {
  if (event.type().name !== "contract") return [];
  // The generated type says Hash (Opaque[]) but js-xdr represents fixed
  // opaque values as Buffer at runtime — same as elsewhere in this codebase.
  let contractIdBuf: Buffer | null;
  try {
    contractIdBuf = event.contractId() as unknown as Buffer | null;
  } catch {
    return [];
  }
  if (!contractIdBuf) return [];

  const body = event.body().v0();
  return [
    {
      eventId: `${txHash}-${opIndex}-${eventIndex}`,
      contractId: StrKey.encodeContract(contractIdBuf),
      type: event.type().name,
      topic: body.topics().map(scValToDisplay),
      value: scValToDisplay(body.data()),
      opIndex,
      eventIndex,
    },
  ];
}
