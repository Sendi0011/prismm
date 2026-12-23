import { Address, StrKey, xdr, nativeToScVal } from "@stellar/stellar-sdk";
import type { ParsedTypeDef } from "./spec";

/** Split a type's argument list on top-level commas, respecting nesting. */
function splitTypeArgs(inner: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of inner) {
    if (char === "<" || char === "(") depth++;
    if (char === ">" || char === ")") depth--;
    if (char === "," && depth === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

/** Match a generic spec type like "Vec<Symbol>" or "Map<Symbol, U32>". */
function parseGeneric(
  specType: string
): { name: string; args: string[] } | null {
  const match = /^([A-Za-z]+)<(.+)>$/.exec(specType.trim());
  if (!match) return null;
  return { name: match[1].toLowerCase(), args: splitTypeArgs(match[2]) };
}

/** Match a tuple spec type like "(U32, Symbol)" and split its element types. */
function parseTuple(specType: string): string[] | null {
  const match = /^\((.+)\)$/.exec(specType.trim());
  return match ? splitTypeArgs(match[1]) : null;
}

/**
 * Parse a Vec or Map argument's JSON. A malformed value is reported with the
 * type and the shape it should take, not as the parser's bare SyntaxError.
 */
function parseJsonArg(raw: string, specType: string, shape: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${specType} expects ${shape}.`);
  }
}

/** Feed a JSON element back through the string-based coercion. */
function elementInput(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

interface IntegerBounds {
  min: bigint;
  max: bigint;
}

function unsignedBounds(bits: number): IntegerBounds {
  return { min: BigInt(0), max: BigInt(2) ** BigInt(bits) - BigInt(1) };
}

function signedBounds(bits: number): IntegerBounds {
  const half = BigInt(2) ** BigInt(bits - 1);
  return { min: -half, max: half - BigInt(1) };
}

/** The inclusive range each integer argument type can hold. */
const INTEGER_BOUNDS = {
  u32: unsignedBounds(32),
  i32: signedBounds(32),
  u64: unsignedBounds(64),
  i64: signedBounds(64),
  u128: unsignedBounds(128),
  i128: signedBounds(128),
  u256: unsignedBounds(256),
  i256: signedBounds(256),
};

/**
 * Read a whole-number argument and check it fits its type. Number and BigInt
 * accept more than that: "1.5" and "1e3" parse, and so does a value the type
 * can't hold, which the SDK then rejects or wraps.
 */
function parseInteger(
  raw: string,
  specType: string,
  bounds: IntegerBounds
): bigint {
  const digits = raw.trim();
  const pattern = bounds.min < BigInt(0) ? /^-?\d+$/ : /^\d+$/;
  const value = pattern.test(digits) ? BigInt(digits) : null;
  if (value === null || value < bounds.min || value > bounds.max) {
    throw new Error(
      `"${digits}" is not a valid ${specType}. ${specType} takes a whole number from ${bounds.min} to ${bounds.max}.`
    );
  }
  return value;
}

/**
 * Coerce a plain-text form input into an ScVal for a given spec type name
 * (as produced by parseContractSpec, e.g. "U32", "Address", "Vec<Symbol>").
 *
 * Scalars convert exactly. Compound types are decomposed and their elements
 * coerced against the declared element types, because inferring from JSON
 * alone gets them wrong in ways the contract rejects: ["a"] as Vec<Symbol>
 * infers scvString, and [1] as Vec<i128> infers scvU64.
 *
 * A contract's own structs, unions and enums are coerced from its parsed type
 * definitions when those are supplied. Without them — or for a name the
 * contract doesn't define — the fallback is best-effort JSON inference: good
 * enough for a preview tool, not a substitute for a typed SDK binding.
 */
export function coerceArgInput(
  raw: string,
  specType: string,
  types: ParsedTypeDef[] = []
): xdr.ScVal {
  const t = specType.toLowerCase();
  if (t === "bool") {
    // Anything but true or false is an error. "yes" or "1" would otherwise
    // quietly become false, and the call would run with the opposite of what
    // was meant.
    const word = raw.trim().toLowerCase();
    if (word !== "true" && word !== "false") {
      throw new Error(
        `"${raw.trim()}" is not a valid Bool. Bool takes true or false.`
      );
    }
    return nativeToScVal(word === "true");
  }
  if (t === "u32")
    return nativeToScVal(
      Number(parseInteger(raw, specType, INTEGER_BOUNDS.u32)),
      { type: "u32" }
    );
  if (t === "i32")
    return nativeToScVal(
      Number(parseInteger(raw, specType, INTEGER_BOUNDS.i32)),
      { type: "i32" }
    );
  if (t === "u64")
    return nativeToScVal(parseInteger(raw, specType, INTEGER_BOUNDS.u64), {
      type: "u64",
    });
  if (t === "timepoint")
    return nativeToScVal(
      parseInteger(raw, specType, INTEGER_BOUNDS.u64).toString(),
      { type: "timepoint" }
    );
  if (t === "duration")
    return nativeToScVal(
      parseInteger(raw, specType, INTEGER_BOUNDS.u64).toString(),
      { type: "duration" }
    );
  if (t === "i64")
    return nativeToScVal(parseInteger(raw, specType, INTEGER_BOUNDS.i64), {
      type: "i64",
    });
  if (t === "u128")
    return nativeToScVal(parseInteger(raw, specType, INTEGER_BOUNDS.u128), {
      type: "u128",
    });
  if (t === "i128")
    return nativeToScVal(parseInteger(raw, specType, INTEGER_BOUNDS.i128), {
      type: "i128",
    });
  if (t === "symbol") {
    const symbol = raw.trim();
    if (symbol.length === 0 || symbol.length > 32 || !/^[A-Za-z0-9_]+$/.test(symbol)) {
      throw new Error(
        `"${symbol}" is not a valid Symbol. Symbols must be 1 to 32 characters using only letters, numbers, and underscores.`
      );
    }
    return nativeToScVal(symbol, { type: "symbol" });
  }
  if (t === "string") return nativeToScVal(raw, { type: "string" });
  if (t === "address") {
    // Checked here rather than left to the SDK, whose error for a mistyped
    // address says nothing about what went wrong.
    const address = raw.trim();
    if (
      !StrKey.isValidEd25519PublicKey(address) &&
      !StrKey.isValidMed25519PublicKey(address) &&
      !StrKey.isValidContract(address)
    ) {
      throw new Error(
        `"${address}" is not a valid account or contract address.`
      );
    }
    return nativeToScVal(address, { type: "address" });
  }
  if (t === "bytes") {
    // Node's hex decoder stops at the first bad character without an error, so
    // "zz" would quietly become an empty buffer. Check the digits first.
    const hex = raw.trim().replace(/^0x/, "");
    if (!/^([0-9a-fA-F]{2})*$/.test(hex)) {
      throw new Error(
        `"${raw.trim()}" is not valid hex. Bytes take an even number of hex digits, optionally prefixed with 0x.`
      );
    }
    return nativeToScVal(Buffer.from(hex, "hex"), { type: "bytes" });
  }
  if (t === "void") return xdr.ScVal.scvVoid();

  const generic = parseGeneric(specType);

  // A fixed-length byte array (a hash, salt or key) is hex, and its length is
  // part of the type: a value of the wrong size is rejected here, not by the
  // contract.
  if (
    generic?.name === "bytesn" &&
    generic.args.length === 1 &&
    /^\d+$/.test(generic.args[0])
  ) {
    const length = Number(generic.args[0]);
    const hex = raw.trim().replace(/^0x/, "");
    if (!/^([0-9a-fA-F]{2})*$/.test(hex)) {
      throw new Error(
        `"${raw.trim()}" is not valid hex. ${specType} takes ${length} bytes as hex, optionally prefixed with 0x.`
      );
    }
    const bytes = Buffer.from(hex, "hex");
    if (bytes.length !== length) {
      throw new Error(
        `${specType} takes exactly ${length} bytes, got ${bytes.length}.`
      );
    }
    return nativeToScVal(bytes, { type: "bytes" });
  }

  // An absent Option is void; anything else is the inner type.
  if (generic?.name === "option" && generic.args.length === 1) {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.toLowerCase() === "null")
      return xdr.ScVal.scvVoid();
    return coerceArgInput(raw, generic.args[0], types);
  }

  if (generic?.name === "vec" && generic.args.length === 1) {
    const parsed = parseJsonArg(raw, specType, 'a JSON array, e.g. ["a", "b"]');
    if (!Array.isArray(parsed)) {
      throw new Error(`${specType} expects a JSON array, e.g. ["a", "b"].`);
    }
    return xdr.ScVal.scvVec(
      parsed.map((item) =>
        coerceArgInput(elementInput(item), generic.args[0], types)
      )
    );
  }

  if (generic?.name === "map" && generic.args.length === 2) {
    const parsed = parseJsonArg(
      raw,
      specType,
      'a JSON object, e.g. {"key": 1}'
    );
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error(`${specType} expects a JSON object, e.g. {"key": 1}.`);
    }
    const [keyType, valueType] = generic.args;
    // Soroban requires map keys in canonical order; handing nativeToScVal a
    // Map of already-typed ScVals lets the SDK do that sorting for us.
    const entries = new Map<xdr.ScVal, xdr.ScVal>();
    for (const [key, value] of Object.entries(parsed)) {
      entries.set(
        coerceArgInput(key, keyType, types),
        coerceArgInput(elementInput(value), valueType, types)
      );
    }
    return nativeToScVal(entries);
  }

  const tuple = parseTuple(specType);
  if (tuple) {
    const parsed = parseJsonArg(raw, specType, `a JSON array of ${tuple.length} value(s)`);
    if (!Array.isArray(parsed) || parsed.length !== tuple.length) {
      throw new Error(`${specType} expects a JSON array of ${tuple.length} value(s).`);
    }
    return xdr.ScVal.scvVec(
      parsed.map((item, i) => coerceArgInput(elementInput(item), tuple[i], types))
    );
  }

  const udt = types.find((def) => def.name === specType.trim());
  if (udt) return coerceUdtInput(raw, udt, types);

  try {
    return nativeToScVal(JSON.parse(raw));
  } catch {
    return nativeToScVal(raw);
  }
}

/** Soroban encodes a Rust tuple struct as a Vec, not a Map keyed by "0", "1", ... */
function isTupleStruct(fields: { name: string }[]): boolean {
  return fields.length > 0 && fields.every((field) => /^\d+$/.test(field.name));
}

/**
 * Coerce an input against one of the contract's own type definitions.
 *
 * The encodings are Soroban's, not ours: a named struct is a map keyed by
 * field-name symbols, a tuple struct is a vec, a union variant is a vec led by
 * the variant's name symbol, and a u32 enum is just its discriminant.
 */
function coerceUdtInput(
  raw: string,
  def: ParsedTypeDef,
  types: ParsedTypeDef[]
): xdr.ScVal {
  if (def.kind === "enum") {
    const trimmed = raw.trim();
    const byName = def.cases.find((c) => c.name === trimmed);
    if (byName) return nativeToScVal(byName.value, { type: "u32" });

    if (/^\d+$/.test(trimmed)) {
      const asNumber = Number(trimmed);
      if (def.cases.some((c) => c.value === asNumber)) {
        return nativeToScVal(asNumber, { type: "u32" });
      }
    }
    throw new Error(
      `${def.name} has no case ${trimmed || "(empty)"}. Expected one of: ${def.cases
        .map((c) => c.name)
        .join(", ")}.`
    );
  }

  if (def.kind === "error") {
    throw new Error(
      `${def.name} is an error type and can't be passed as an argument.`
    );
  }

  if (def.kind === "union") {
    // Either a bare variant name for a payload-free case, or {"Variant": [...]}.
    const trimmed = raw.trim();
    const bare = def.cases.find((c) => c.name === trimmed);
    if (bare) {
      if (bare.types.length > 0) {
        throw new Error(
          `${def.name}::${bare.name} takes ${bare.types.length} value(s). Pass {"${bare.name}": [...]}.`
        );
      }
      return xdr.ScVal.scvVec([nativeToScVal(bare.name, { type: "symbol" })]);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        `${def.name} expects a variant name or {"Variant": [...]}. Cases: ${def.cases
          .map((c) => c.name)
          .join(", ")}.`
      );
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error(`${def.name} expects an object like {"Variant": [...]}.`);
    }

    const [[name, payload] = [], ...rest] = Object.entries(
      parsed as Record<string, unknown>
    );
    if (!name || rest.length > 0) {
      throw new Error(
        `${def.name} expects exactly one variant, e.g. {"Variant": [...]}.`
      );
    }
    const unionCase = def.cases.find((c) => c.name === name);
    if (!unionCase) {
      throw new Error(
        `${def.name} has no case ${name}. Cases: ${def.cases.map((c) => c.name).join(", ")}.`
      );
    }

    const values = Array.isArray(payload) ? payload : [payload];
    if (values.length !== unionCase.types.length) {
      throw new Error(
        `${def.name}::${name} takes ${unionCase.types.length} value(s), got ${values.length}.`
      );
    }
    return xdr.ScVal.scvVec([
      nativeToScVal(name, { type: "symbol" }),
      ...unionCase.types.map((type, i) =>
        coerceArgInput(elementInput(values[i]), type, types)
      ),
    ]);
  }

  // struct
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      `${def.name} expects a JSON object with fields: ${def.fields
        .map((f) => `${f.name}: ${f.type}`)
        .join(", ")}.`
    );
  }

  if (isTupleStruct(def.fields)) {
    if (!Array.isArray(parsed) || parsed.length !== def.fields.length) {
      throw new Error(
        `${def.name} expects a JSON array of ${def.fields.length} value(s).`
      );
    }
    return xdr.ScVal.scvVec(
      def.fields.map((field, i) =>
        coerceArgInput(elementInput(parsed[i]), field.type, types)
      )
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `${def.name} expects a JSON object with fields: ${def.fields
        .map((f) => `${f.name}: ${f.type}`)
        .join(", ")}.`
    );
  }

  const payload = parsed as Record<string, unknown>;
  const declaredFields = new Set(def.fields.map((field) => field.name));
  const unknown = Object.keys(payload).filter((name) => !declaredFields.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `${def.name} has unknown field(s): ${unknown.join(", ")}. Declared fields: ${def.fields
        .map((field) => field.name)
        .join(", ")}.`
    );
  }
  const missing = def.fields
    .filter((field) => !(field.name in payload))
    .map((f) => f.name);
  if (missing.length > 0) {
    throw new Error(`${def.name} is missing field(s): ${missing.join(", ")}.`);
  }

  // Handing nativeToScVal a Map of typed ScVals leaves the canonical key
  // ordering Soroban requires to the SDK.
  const entries = new Map<xdr.ScVal, xdr.ScVal>();
  for (const field of def.fields) {
    entries.set(
      nativeToScVal(field.name, { type: "symbol" }),
      coerceArgInput(elementInput(payload[field.name]), field.type, types)
    );
  }
  return nativeToScVal(entries);
}

/** The base64 XDR an encode round-trip produces, for /xdr's encode mode. */
export interface EncodedScValResult {
  /** Base64 of the coerced ScVal itself. */
  scValXdr: string;
  /**
   * Base64 of the contract-data LedgerKey for the same value — the blob
   * getLedgerEntries wants — present only when a contract ID was supplied.
   */
  ledgerKeyXdr?: string;
}

/** The two contract-data durabilities, as the LedgerKey constructor wants them. */
const CONTRACT_DATA_DURABILITY = {
  persistent: () => xdr.ContractDataDurability.persistent(),
  temporary: () => xdr.ContractDataDurability.temporary(),
} as const;

/**
 * Encode a plain-text value as ScVal XDR for a given spec type, the inverse
 * of the decoder's job: coerce through the same path the invoke tool uses
 * (so Vec<U32> takes [1,2] and contract-defined types work when their
 * definitions are passed), then serialize to base64. A contract ID and
 * durability additionally produce the contract-data LedgerKey, which is the
 * shape getLedgerEntries and similar tooling take.
 */
export function encodeScVal(
  raw: string,
  specType: string,
  options: {
    contractId?: string;
    durability?: "persistent" | "temporary";
    /** Contract-defined type definitions, as for coerceArgInput. */
    types?: ParsedTypeDef[];
  } = {}
): EncodedScValResult {
  const scVal = coerceArgInput(raw, specType, options.types ?? []);
  const result: EncodedScValResult = { scValXdr: scVal.toXDR("base64") };

  if (options.contractId) {
    const durability = options.durability ?? "persistent";
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(options.contractId).toScAddress(),
        key: scVal,
        durability: CONTRACT_DATA_DURABILITY[durability](),
      })
    );
    result.ledgerKeyXdr = key.toXDR("base64");
  }
  return result;
}
