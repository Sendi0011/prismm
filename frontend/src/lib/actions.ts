"use server";

import { headers } from "next/headers";
import {
  coerceArgInput,
  decodeAnyXdr,
  encodeScVal,
  type EncodedScValResult,
  type XdrDecodeResult,
} from "./xdr";
import {
  lookupStorageEntry,
  parseStorageKeyInput,
  simulateInvocation,
  type StorageKeyKind,
  type SimulationResult,
} from "./soroban";
import { rateLimitAction } from "./rate-limit";
import { MAX_SIMULATE_BYTES, simulateInputError } from "./simulate-limits";
import type { ContractTypeDef, StorageEntry } from "@/types";
import { isContractId } from "./strkey-validation";

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

// Server actions are public POST endpoints, so each one is rate-limited like
// the route it mirrors (#227). The scopes match those routes, so a simulation
// run from the UI counts against the same allowance as one sent to the API.

export async function lookupStorageKeyAction(
  contractId: string,
  kind: StorageKeyKind,
  rawKey: string,
  durability: "persistent" | "temporary",
  // The contract's own type definitions, forwarded from the page that already
  // parsed them. Needed to coerce keys that are union/enum variants such as
  // DataKey::Note, exactly as simulateInvocationAction does for arguments.
  types: ContractTypeDef[] = []
): Promise<StorageEntry | { error: string }> {
  if (!isContractId(contractId)) return { error: "Invalid contract ID" };
  if (!rawKey.trim()) return { error: "Enter a key to look up." };
  if (byteLength(rawKey) > MAX_SIMULATE_BYTES) {
    return { error: `Key is larger than ${MAX_SIMULATE_BYTES / 1024} KB.` };
  }
  if (byteLength(JSON.stringify(types)) > MAX_SIMULATE_BYTES) {
    return { error: `types is larger than ${MAX_SIMULATE_BYTES / 1024} KB.` };
  }
  try {
    const key = parseStorageKeyInput(rawKey.trim(), kind, types);
    const entry = await lookupStorageEntry(contractId, key, durability);
    return (
      entry ?? {
        error:
          "No entry found — check the key type/durability, or it may not exist.",
      }
    );
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Invalid key." };
  }
}

/**
 * Decode a pasted base64 XDR blob. Runs server-side so the stellar-sdk XDR
 * machinery stays out of the client bundle, matching how the rest of Prism's
 * decoding works.
 */
const XDR_INPUT_LIMIT = 64 * 1024; // 64 KB of base64

export async function decodeXdrAction(
  input: string,
  type?: XdrTypeName | "auto"
): Promise<XdrDecodeResult | { error: string }> {
  // No route mirrors this action, so it gets the default per-scope limit.
  const limited = await rateLimitAction(headers(), { scope: "xdr-decode" });
  if (limited) return { error: limited };
  if (!input.trim()) return { error: "Paste some base64 or hex XDR to decode." };
  if (input.length > XDR_INPUT_LIMIT) {
    return {
      error: `Input too large — maximum is ${XDR_INPUT_LIMIT / 1024} KB of base64.`,
    };
  }
  if (type !== undefined && type !== "auto" && !isXdrTypeName(type)) {
    return { error: `Unknown XDR type "${type}".` };
  }
  const chosenType = type && type !== "auto" ? type : undefined;
  const result = chosenType
    ? decodeAnyXdr(input, chosenType)
    : decodeAnyXdr(input);
  return (
    result ?? {
      error: chosenType
        ? `Not valid ${chosenType} XDR.`
        : "Not valid XDR of a type Prism recognizes (transaction envelope/result/meta, ledger entry or key, contract spec entry, or ScVal). Try selecting a type explicitly.",
    }
  );
}

/**
 * Encode a value as ScVal base64 XDR for its spec type — the encoder side of
 * /xdr. Mirrors decodeXdrAction's limits so the encode form can't be used to
 * hammer the server any harder than the decoder can.
 */
const SPEC_TYPE_LIMIT = 256;

export async function encodeScValAction(
  value: string,
  specType: string,
  options: {
    contractId?: string;
    durability?: "persistent" | "temporary";
  } = {}
): Promise<EncodedScValResult | { error: string }> {
  const limited = await rateLimitAction(headers(), { scope: "xdr-encode" });
  if (limited) return { error: limited };
  const type = specType.trim();
  if (!type) return { error: "Enter the value's spec type, e.g. Vec<U32>." };
  if (type.length > SPEC_TYPE_LIMIT) {
    return { error: "Spec type too long." };
  }
  if (!value.trim()) return { error: "Enter the value to encode." };
  if (value.length > XDR_INPUT_LIMIT) {
    return {
      error: `Value too large — maximum is ${XDR_INPUT_LIMIT / 1024} KB.`,
    };
  }
  const contractId = options.contractId?.trim();
  if (contractId && !isContractId(contractId)) {
    return { error: "Invalid contract ID" };
  }
  try {
    return encodeScVal(value, type, {
      contractId: contractId || undefined,
      durability: options.durability,
    });
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Invalid value.",
    };
  }
}

export async function simulateInvocationAction(
  contractId: string,
  functionName: string,
  args: { value: string; type: string }[],
  // The contract's own type definitions, forwarded from the page that already
  // parsed them rather than re-fetching the WASM on every simulation. They
  // only shape argument encoding for a read-only simulation, so the worst a
  // wrong one can do is produce a call the contract rejects.
  types: ContractTypeDef[] = [],
  /** Optional G… account to simulate as. */
  sourceAddress?: string
): Promise<SimulationResult> {
  if (!isContractId(contractId)) {
    return { success: false, error: "Invalid contract ID" };
  }
  try {
    const tooLarge = simulateInputError(args, types);
    if (tooLarge) return { success: false, error: tooLarge };
    const scArgs = args.map((a) => coerceArgInput(a.value, a.type, types));
    const source = sourceAddress?.trim();
    return source
      ? await simulateInvocation(contractId, functionName, scArgs, source)
      : await simulateInvocation(contractId, functionName, scArgs);
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Invalid arguments.",
    };
  }
}
