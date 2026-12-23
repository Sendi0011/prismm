import { Address, xdr } from "@stellar/stellar-sdk";
import type {
  AuthorizationCredentials,
  AuthorizationEntry,
  AuthorizedInvocationNode,
  ContractDeployment,
  FootprintEntry,
  OperationAuthorizations,
  OperationInvocation,
  ResourceUsage,
  SorobanInvocation,
  TransactionPreconditions,
  TransactionSignatures,
} from "@/types";
import { scValToDisplay } from "./display";
import { describeLedgerKey } from "./ledger-key";
export { describeCredentials } from "@/lib/auth-credentials";

/**
 * The v1 transaction body, unwrapping a fee bump to reach the inner one.
 *
 * Returns null for v0 envelopes: they predate Soroban and have a different
 * shape (a bare ed25519 key rather than a muxed account, and no Soroban
 * resource data), so callers looking for contract activity have nothing to
 * find in one.
 */
export function v1Tx(
  envelope: xdr.TransactionEnvelope
): xdr.Transaction | null {
  const kind = envelope.switch().name;
  if (kind === "envelopeTypeTxFeeBump")
    return envelope.feeBump().tx().innerTx().v1().tx();
  if (kind === "envelopeTypeTx") return envelope.v1().tx();
  return null;
}

/**
 * Decode every InvokeHostFunction contract call in a transaction envelope, in
 * operation order. A transaction can call several contracts, so each call is
 * tagged with the index of the operation it came from.
 */
export function decodeInvocations(
  envelope: xdr.TransactionEnvelope
): OperationInvocation[] {
  try {
    const tx = v1Tx(envelope);
    if (!tx) return [];
    const invocations: OperationInvocation[] = [];
    tx.operations().forEach((op, operationIndex) => {
      if (op.body().switch().name !== "invokeHostFunction") return;
      const hostFn = op.body().invokeHostFunctionOp().hostFunction();
      if (hostFn.switch().name !== "hostFunctionTypeInvokeContract") return;
      const invoke = hostFn.invokeContract();
      invocations.push({
        operationIndex,
        contractId: Address.fromScAddress(invoke.contractAddress()).toString(),
        functionName: invoke.functionName().toString(),
        args: invoke.args().map(scValToDisplay),
      });
    });
    return invocations;
  } catch {
    return [];
  }
}

/** Decode a transaction envelope's first InvokeHostFunction contract call (function name + args), if any. */
export function decodeInvocation(
  envelope: xdr.TransactionEnvelope
): SorobanInvocation | null {
  return decodeInvocations(envelope)[0] ?? null;
}

function describeAuthorizedFunction(fn: xdr.SorobanAuthorizedFunction): string {
  if (fn.switch().name !== "sorobanAuthorizedFunctionTypeContractFn") {
    return "create contract";
  }
  const call = fn.contractFn();
  const contract = Address.fromScAddress(call.contractAddress()).toString();
  const args = call.args().map(scValToDisplay).join(", ");
  return `${contract}.${call.functionName().toString()}(${args})`;
}

function authorizedInvocationNode(
  invocation: xdr.SorobanAuthorizedInvocation
): AuthorizedInvocationNode {
  return {
    label: describeAuthorizedFunction(invocation.function()),
    subInvocations: invocation.subInvocations().map(authorizedInvocationNode),
  };
}

/**
 * Decode one SorobanAuthorizationEntry: the credentials that authorized it and
 * the call tree it covers. The tree's sub-invocations are the contract-to-
 * contract calls made under that authorization.
 */
export function decodeAuthorizationEntry(
  entry: xdr.SorobanAuthorizationEntry
): AuthorizationEntry {
  const credentials = entry.credentials();
  const kind = credentials.switch().name;
  let description: AuthorizationCredentials;
  if (kind === "sorobanCredentialsSourceAccount") {
    description = { kind: "sourceAccount" };
  } else if (kind === "sorobanCredentialsAddress") {
    const address = credentials.address();
    description = {
      kind: "address",
      address: Address.fromScAddress(address.address()).toString(),
      nonce: address.nonce().toString(),
      expirationLedger: address.signatureExpirationLedger(),
    };
  } else if (kind === "sorobanCredentialsAddressV2") {
    const address = credentials.addressV2();
    description = {
      kind: "address",
      address: Address.fromScAddress(address.address()).toString(),
      nonce: address.nonce().toString(),
      expirationLedger: address.signatureExpirationLedger(),
      variant: "v2",
    };
  } else if (kind === "sorobanCredentialsAddressWithDelegates") {
    const delegated = credentials.addressWithDelegates();
    const address = delegated.addressCredentials();
    description = {
      kind: "address",
      address: Address.fromScAddress(address.address()).toString(),
      nonce: address.nonce().toString(),
      expirationLedger: address.signatureExpirationLedger(),
      variant: "delegated",
      delegates: delegated
        .delegates()
        .map((d) => Address.fromScAddress(d.address()).toString()),
    };
  } else {
    description = { kind: "other", type: kind };
  }
  return {
    credentials: description,
    root: authorizedInvocationNode(entry.rootInvocation()),
  };
}

function wasmHashOf(executable: xdr.ContractExecutable): string | null {
  return executable.switch().name === "contractExecutableWasm"
    ? bytesToHex(executable.wasmHash())
    : null;
}

/**
 * Decode each contract creation (CreateContract, CreateContractV2) and WASM
 * upload in a transaction, in operation order. An upload carries its code, so
 * its hash is computed here with SHA-256, the hash the ledger stores it under.
 */
export async function decodeDeployments(
  envelope: xdr.TransactionEnvelope
): Promise<ContractDeployment[]> {
  try {
    const tx = v1Tx(envelope);
    if (!tx) return [];
    const deployments: ContractDeployment[] = [];
    const operations = tx.operations();
    for (
      let operationIndex = 0;
      operationIndex < operations.length;
      operationIndex++
    ) {
      const op = operations[operationIndex];
      if (op.body().switch().name !== "invokeHostFunction") continue;
      const hostFn = op.body().invokeHostFunctionOp().hostFunction();
      const kind = hostFn.switch().name;
      if (kind === "hostFunctionTypeCreateContractV2") {
        const args = hostFn.createContractV2();
        deployments.push({
          operationIndex,
          kind: "createContractV2",
          wasmHash: wasmHashOf(args.executable()),
          constructorArgs: args.constructorArgs().map(scValToDisplay),
        });
      } else if (kind === "hostFunctionTypeCreateContract") {
        deployments.push({
          operationIndex,
          kind: "createContract",
          wasmHash: wasmHashOf(hostFn.createContract().executable()),
          constructorArgs: [],
        });
      } else if (kind === "hostFunctionTypeUploadContractWasm") {
        const wasm = hostFn.wasm();
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new Uint8Array(wasm)
        );
        deployments.push({
          operationIndex,
          kind: "uploadWasm",
          wasmHash: bytesToHex(new Uint8Array(digest)),
          wasmSize: wasm.length,
          constructorArgs: [],
        });
      }
    }
    return deployments;
  } catch {
    return [];
  }
}

/**
 * Decode the authorization entries each InvokeHostFunction operation carries,
 * in operation order. Operations with no entries are left out.
 */
export function decodeAuthorizations(
  envelope: xdr.TransactionEnvelope
): OperationAuthorizations[] {
  try {
    const tx = v1Tx(envelope);
    if (!tx) return [];
    const out: OperationAuthorizations[] = [];
    tx.operations().forEach((op, operationIndex) => {
      if (op.body().switch().name !== "invokeHostFunction") return;
      const entries = op.body().invokeHostFunctionOp().auth();
      if (entries.length) {
        out.push({
          operationIndex,
          entries: entries.map(decodeAuthorizationEntry),
        });
      }
    });
    return out;
  } catch {
    return [];
  }
}

function bytesToHex(bytes: Iterable<number>): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Decode a transaction envelope's Soroban resource data: limits, the resource
 * fee, and every ledger entry in its footprint (read-only and read-write).
 *
 * `feeChargedStroops`, when supplied from Horizon's transaction record, lets
 * the caller split the total fee into its inclusion and resource parts.
 */
function ledgerKeyLabel(key: xdr.LedgerKey): string {
  return describeLedgerKey(key);
}

export interface SorobanResourceFeeCharges {
  nonRefundableStroops: string;
  refundableStroops: string;
  rentFeeStroops?: string;
  chargedStroops: string;
}

/** Charged Soroban resource fees from transaction meta (sorobanMeta ext v1). */
export function getSorobanResourceFeeCharges(
  meta: xdr.TransactionMeta
): SorobanResourceFeeCharges | null {
  try {
    const v = meta.switch();
    const sorobanMeta =
      v === 3 ? meta.v3().sorobanMeta() : v === 4 ? meta.v4().sorobanMeta() : null;
    if (!sorobanMeta) return null;
    const ext = sorobanMeta.ext();
    if (ext.switch() !== 1) return null;
    const v1 = ext.v1();
    const nonRefundable = v1.totalNonRefundableResourceFeeCharged().toString();
    const refundable = v1.totalRefundableResourceFeeCharged().toString();
    const rent = v1.rentFeeCharged().toString();
    return {
      nonRefundableStroops: nonRefundable,
      refundableStroops: refundable,
      rentFeeStroops: rent,
      chargedStroops: (BigInt(nonRefundable) + BigInt(refundable)).toString(),
    };
  } catch {
    return null;
  }
}

export function getResourceUsage(
  envelope: xdr.TransactionEnvelope,
  feeChargedStroops?: string | number,
  resourceFeeCharges?: SorobanResourceFeeCharges | null
): ResourceUsage | null {
  try {
    const tx = v1Tx(envelope);
    if (!tx) return null;
    const ext = tx.ext();
    if (ext.switch() !== 1) return null;
    const data = ext.sorobanData();
    const resources = data.resources();
    const footprint = resources.footprint();
    // Protocol 23 lists the read-write entries restored from the archive by
    // their index in the read-write footprint.
    const dataExt = data.ext();
    const restored = new Set<number>(
      dataExt.switch() === 1
        ? dataExt.resourceExt().archivedSorobanEntries()
        : []
    );
    const footprintEntries: FootprintEntry[] = [
      ...footprint.readOnly().map((key): FootprintEntry => ({
        access: "read",
        label: describeLedgerKey(key),
      })),
      ...footprint.readWrite().map((key, index): FootprintEntry => ({
        access: "write",
        label: ledgerKeyLabel(key),
        ...(restored.has(index) ? { restored: true } : {}),
      })),
    ];
    const resourceFeeStroops = data.resourceFee().toString();
    const chargedResourceFeeStroops = resourceFeeCharges?.chargedStroops;
    const inclusionFeeStroops =
      feeChargedStroops === undefined
        ? undefined
        : (
            BigInt(feeChargedStroops) -
            BigInt(chargedResourceFeeStroops ?? resourceFeeStroops)
          ).toString();
    return {
      instructions: resources.instructions(),
      readBytes: resources.diskReadBytes(),
      writeBytes: resources.writeBytes(),
      resourceFeeStroops,
      ...(chargedResourceFeeStroops !== undefined
        ? {
            resourceFeeChargedStroops: chargedResourceFeeStroops,
            resourceFeeRefundStroops: (
              BigInt(resourceFeeStroops) - BigInt(chargedResourceFeeStroops)
            ).toString(),
          }
        : {}),
      footprint: footprintEntries,
      ...(inclusionFeeStroops !== undefined ? { inclusionFeeStroops } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * The preconditions an envelope states: time and ledger bounds, sequence
 * conditions and extra signers. Null when it states none. Fee bumps unwrap to
 * the inner transaction, which is where the preconditions live.
 */
export function decodePreconditions(
  envelope: xdr.TransactionEnvelope
): TransactionPreconditions | null {
  const tx = v1Tx(envelope);
  if (!tx) return null;
  const cond = tx.cond();
  const kind = cond.switch().name;
  if (kind === "precondNone") return null;
  if (kind === "precondTime") {
    const bounds = cond.timeBounds();
    return {
      timeBounds: {
        minTime: bounds.minTime().toString(),
        maxTime: bounds.maxTime().toString(),
      },
      extraSignerCount: 0,
    };
  }
  const v2 = cond.v2();
  const timeBounds = v2.timeBounds();
  const ledgerBounds = v2.ledgerBounds();
  const minSeqNum = v2.minSeqNum();
  const minSeqAge = v2.minSeqAge().toString();
  const minSeqLedgerGap = v2.minSeqLedgerGap();
  return {
    timeBounds: timeBounds
      ? {
          minTime: timeBounds.minTime().toString(),
          maxTime: timeBounds.maxTime().toString(),
        }
      : undefined,
    ledgerBounds: ledgerBounds
      ? {
          minLedger: ledgerBounds.minLedger(),
          maxLedger: ledgerBounds.maxLedger(),
        }
      : undefined,
    minSeqNum: minSeqNum ? minSeqNum.toString() : undefined,
    minSeqAge: minSeqAge === "0" ? undefined : minSeqAge,
    minSeqLedgerGap: minSeqLedgerGap || undefined,
    extraSignerCount: v2.extraSigners().length,
  };
}

/**
 * The signature hints on an envelope. A hint is the last four bytes of the
 * signing key, so it says which key signed without revealing the signature.
 * Fee bumps list the outer signatures and the wrapped transaction's own.
 */
export function decodeSignatures(
  envelope: xdr.TransactionEnvelope
): TransactionSignatures | null {
  const hints = (sigs: xdr.DecoratedSignature[]) =>
    sigs.map((s) => s.hint().toString("hex"));
  switch (envelope.switch().name) {
    case "envelopeTypeTxV0":
      return { outer: hints(envelope.v0().signatures()) };
    case "envelopeTypeTx":
      return { outer: hints(envelope.v1().signatures()) };
    case "envelopeTypeTxFeeBump": {
      const bump = envelope.feeBump();
      return {
        outer: hints(bump.signatures()),
        inner: hints(bump.tx().innerTx().v1().signatures()),
      };
    }
    default:
      return null;
  }
}
