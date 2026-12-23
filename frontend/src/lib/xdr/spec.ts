import { xdr } from "@stellar/stellar-sdk";
import { XdrReader } from "@stellar/js-xdr";

export interface ParsedFunctionSpec {
  name: string;
  inputs: { name: string; type: string }[];
  outputs: string[];
  doc?: string;
}

/** One field of a declared event, and whether it rides in the topic list or the data payload. */
export interface EventParamSpec {
  name: string;
  type: string;
  location: "topic" | "data";
}

export interface ParsedEventSpec {
  /** The Rust type name, e.g. "NoteWritten". */
  name: string;
  /** Fixed leading topics every instance of this event carries, e.g. ["note_written"]. */
  prefixTopics: string[];
  params: EventParamSpec[];
  dataFormat: "map" | "vec" | "single-value";
  doc?: string;
}

function readUleb128(bytes: Uint8Array, offset: number): [number, number] {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const byte = bytes[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result >>> 0, pos];
    shift += 7;
    if (shift > 35) throw new Error("ULEB128 too large");
  }
  throw new Error("Unexpected end of ULEB128");
}

function readName(bytes: Uint8Array, offset: number): [string, number] {
  const [nameLen, afterLen] = readUleb128(bytes, offset);
  const end = afterLen + nameLen;
  if (end > bytes.length) throw new Error("Section name exceeds module size");
  const name = Buffer.from(bytes.slice(afterLen, end)).toString("utf8");
  return [name, end];
}

/**
 * Read raw "contractspecv0" custom section payload(s) by walking the WASM
 * section headers directly. This avoids compiling the module via
 * `new WebAssembly.Module(...)` just to extract one custom section.
 */
function readSpecSectionPayloads(wasm: Buffer): Buffer[] {
  const bytes = new Uint8Array(wasm);
  if (bytes.length < 8) return [];
  // WASM magic + version.
  if (
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    return [];
  }

  const payloads: Buffer[] = [];
  let offset = 8;
  while (offset < bytes.length) {
    const sectionId = bytes[offset++];
    const [sectionSize, bodyOffset] = readUleb128(bytes, offset);
    const sectionEnd = bodyOffset + sectionSize;
    if (sectionEnd > bytes.length) break;

    if (sectionId === 0) {
      const [name, nameEnd] = readName(bytes, bodyOffset);
      if (name === "contractspecv0") {
        payloads.push(Buffer.from(bytes.slice(nameEnd, sectionEnd)));
      }
    }

    offset = sectionEnd;
  }
  return payloads;
}

let specSectionReader = readSpecSectionPayloads;

/** Test hook: count/override spec section reads to verify single-parse behavior. */
export function _setSpecSectionReaderForTesting(
  reader: ((wasm: Buffer) => Buffer[]) | null
): void {
  specSectionReader = reader ?? readSpecSectionPayloads;
}

/**
 * Read every spec entry out of a contract's "contractspecv0" custom section.
 * Returns [] when the section is missing or unparsable — not every contract
 * embeds one (e.g. ones built without the spec-emitting macros).
 */
function readSpecEntries(wasm: Buffer): xdr.ScSpecEntry[] {
  try {
    const sections = specSectionReader(wasm);
    if (sections.length === 0) return [];

    const entries: xdr.ScSpecEntry[] = [];
    for (const section of sections) {
      const reader = new XdrReader(section);
      while (!reader.eof) {
        // stellar-sdk's generated .d.ts types read() as taking a Buffer, but
        // at runtime it reads from a stateful js-xdr cursor (XdrReader) — the
        // declaration is stale relative to the implementation.
        entries.push(xdr.ScSpecEntry.read(reader as unknown as Buffer));
      }
    }
    return entries;
  } catch {
    return [];
  }
}

/**
 * Parse the functions a contract exposes from its embedded spec (ABI).
 * Returns [] when the contract embeds no spec.
 */
export function parseContractSpec(wasm: Buffer): ParsedFunctionSpec[] {
  return parseContractWasmSpec(wasm).functions;
}

/** A type a contract defines in its own spec — the names that appear in its signatures. */
export type ParsedTypeDef =
  | {
      kind: "struct";
      name: string;
      doc?: string;
      fields: { name: string; type: string; doc?: string }[];
    }
  | {
      kind: "union";
      name: string;
      doc?: string;
      cases: { name: string; types: string[]; doc?: string }[];
    }
  | {
      kind: "enum";
      name: string;
      doc?: string;
      cases: { name: string; value: number; doc?: string }[];
    }
  | {
      kind: "error";
      name: string;
      doc?: string;
      cases: { name: string; value: number; doc?: string }[];
    };

function nonEmptyDoc(doc: string): string | undefined {
  return doc || undefined;
}

function parseFunctionEntry(entry: xdr.ScSpecEntry): ParsedFunctionSpec {
  const fn = entry.functionV0();
  return {
    name: fn.name().toString(),
    inputs: fn.inputs().map((input) => ({
      name: input.name().toString(),
      type: specTypeToString(input.type()),
    })),
    outputs: fn.outputs().map(specTypeToString),
    doc: nonEmptyDoc(fn.doc().toString()),
  };
}

const EVENT_DATA_FORMATS: Record<string, ParsedEventSpec["dataFormat"]> = {
  scSpecEventDataFormatMap: "map",
  scSpecEventDataFormatVec: "vec",
  scSpecEventDataFormatSingleValue: "single-value",
};

function parseEventEntry(entry: xdr.ScSpecEntry): ParsedEventSpec {
  const event = entry.eventV0();
  return {
    name: event.name().toString(),
    prefixTopics: event.prefixTopics().map((t) => t.toString()),
    params: event.params().map((param) => ({
      name: param.name().toString(),
      type: specTypeToString(param.type()),
      location:
        param.location().name === "scSpecEventParamLocationTopicList"
          ? ("topic" as const)
          : ("data" as const),
    })),
    dataFormat: EVENT_DATA_FORMATS[event.dataFormat().name] ?? "map",
    doc: nonEmptyDoc(event.doc().toString()),
  };
}

function parseTypeEntry(entry: xdr.ScSpecEntry): ParsedTypeDef | null {
  switch (entry.switch().name) {
    case "scSpecEntryUdtStructV0": {
      const def = entry.udtStructV0();
      return {
        kind: "struct",
        name: def.name().toString(),
        doc: nonEmptyDoc(def.doc().toString()),
        fields: def.fields().map((field) => ({
          name: field.name().toString(),
          type: specTypeToString(field.type()),
          doc: nonEmptyDoc(field.doc().toString()),
        })),
      };
    }
    case "scSpecEntryUdtUnionV0": {
      const def = entry.udtUnionV0();
      return {
        kind: "union",
        name: def.name().toString(),
        doc: nonEmptyDoc(def.doc().toString()),
        cases: def.cases().map((unionCase) => {
          if (unionCase.switch().name === "scSpecUdtUnionCaseTupleV0") {
            const tupleCase = unionCase.tupleCase();
            return {
              name: tupleCase.name().toString(),
              types: tupleCase.type().map(specTypeToString),
              doc: nonEmptyDoc(tupleCase.doc().toString()),
            };
          }
          const voidCase = unionCase.voidCase();
          return {
            name: voidCase.name().toString(),
            types: [],
            doc: nonEmptyDoc(voidCase.doc().toString()),
          };
        }),
      };
    }
    case "scSpecEntryUdtEnumV0": {
      const def = entry.udtEnumV0();
      return {
        kind: "enum",
        name: def.name().toString(),
        doc: nonEmptyDoc(def.doc().toString()),
        cases: def.cases().map((enumCase) => ({
          name: enumCase.name().toString(),
          value: enumCase.value(),
          doc: nonEmptyDoc(enumCase.doc().toString()),
        })),
      };
    }
    case "scSpecEntryUdtErrorEnumV0": {
      const def = entry.udtErrorEnumV0();
      return {
        kind: "error",
        name: def.name().toString(),
        doc: nonEmptyDoc(def.doc().toString()),
        cases: def.cases().map((errorCase) => ({
          name: errorCase.name().toString(),
          value: errorCase.value(),
          doc: nonEmptyDoc(errorCase.doc().toString()),
        })),
      };
    }
    default:
      return null;
  }
}

export interface ContractBuildMeta {
  /** Raw key/value pairs from `contractmetav0` (e.g. rsver, rssdkver). */
  meta: { key: string; value: string }[];
  /** Soroban host interface/protocol version from `contractenvmetav0`, if present. */
  env?: { protocol: number; preRelease: number; interfaceVersion: string };
}

export interface ParsedContractSpec {
  functions: ParsedFunctionSpec[];
  events: ParsedEventSpec[];
  types: ParsedTypeDef[];
  build: ContractBuildMeta;
}

function readNamedSectionPayloads(wasm: Buffer, sectionName: string): Buffer[] {
  const bytes = new Uint8Array(wasm);
  if (bytes.length < 8) return [];
  if (
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    return [];
  }
  const payloads: Buffer[] = [];
  let offset = 8;
  while (offset < bytes.length) {
    const sectionId = bytes[offset++];
    const [sectionSize, bodyOffset] = readUleb128(bytes, offset);
    const sectionEnd = bodyOffset + sectionSize;
    if (sectionEnd > bytes.length) break;
    if (sectionId === 0) {
      const [name, nameEnd] = readName(bytes, bodyOffset);
      if (name === sectionName) {
        payloads.push(Buffer.from(bytes.slice(nameEnd, sectionEnd)));
      }
    }
    offset = sectionEnd;
  }
  return payloads;
}

function parseContractMeta(wasm: Buffer): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const section of readNamedSectionPayloads(wasm, "contractmetav0")) {
    try {
      const reader = new XdrReader(section);
      while (!reader.eof) {
        const entry = xdr.ScMetaEntry.read(reader as unknown as Buffer);
        if (entry.switch().name === "scMetaV0") {
          const v0 = entry.v0();
          out.push({ key: v0.key().toString(), value: v0.val().toString() });
        }
      }
    } catch {
      // ignore malformed meta
    }
  }
  return out;
}

function parseContractEnvMeta(
  wasm: Buffer
): { protocol: number; preRelease: number; interfaceVersion: string } | undefined {
  for (const section of readNamedSectionPayloads(wasm, "contractenvmetav0")) {
    try {
      const reader = new XdrReader(section);
      while (!reader.eof) {
        const entry = xdr.ScEnvMetaEntry.read(reader as unknown as Buffer);
        if (entry.switch().name === "scEnvMetaKindInterfaceVersion") {
          const v = entry.interfaceVersion();
          // interface version is a u64 packed as (protocol << 32) | pre_release in newer formats,
          // but the SDK exposes protocol()/preRelease() accessors on ScEnvMetaEntryInterfaceVersion.
          const protocol = Number(v.protocol());
          const preRelease = Number(v.preRelease());
          const interfaceVersion = preRelease
            ? `${protocol}.${preRelease}`
            : String(protocol);
          return { protocol, preRelease, interfaceVersion };
        }
      }
    } catch {
      // ignore malformed meta
    }
  }
  return undefined;
}

/**
 * Parse all contract spec entries from the WASM once. This reads the
 * `contractspecv0` custom section a single time and classifies entries by kind.
 */
export function parseContractWasmSpec(wasm: Buffer): ParsedContractSpec {
  const functions: ParsedFunctionSpec[] = [];
  const events: ParsedEventSpec[] = [];
  const types: ParsedTypeDef[] = [];

  for (const entry of readSpecEntries(wasm)) {
    try {
      switch (entry.switch().name) {
        case "scSpecEntryFunctionV0":
          functions.push(parseFunctionEntry(entry));
          break;
        case "scSpecEntryEventV0":
          events.push(parseEventEntry(entry));
          break;
        default: {
          const typeDef = parseTypeEntry(entry);
          if (typeDef) types.push(typeDef);
          break;
        }
      }
    } catch {
      // A definition Prism can't read shouldn't cost us the ones it can.
    }
  }

  return {
    functions,
    events,
    types,
    build: { meta: parseContractMeta(wasm), env: parseContractEnvMeta(wasm) },
  };
}

export function parseContractBuildMeta(wasm: Buffer): ContractBuildMeta {
  return { meta: parseContractMeta(wasm), env: parseContractEnvMeta(wasm) };
}

/**
 * Parse the structs, unions and enums a contract defines.
 *
 * Function signatures refer to these by bare name — a function returning
 * `Result<Note>` says nothing about what a Note contains, and a storage key of
 * type `DataKey` says nothing about its variants. The definitions are in the
 * spec alongside the functions; Prism was reading past them.
 *
 * Soroban represents a Rust tuple struct as a struct whose fields are named
 * "0", "1", ... — reported as-is, since that's what the contract's own ABI
 * says and inventing names would be worse.
 */
export function parseContractTypes(wasm: Buffer): ParsedTypeDef[] {
  return parseContractWasmSpec(wasm).types;
}

/**
 * Parse the events a contract declares in its spec.
 *
 * Contracts built with soroban-sdk 25's `#[contractevent]` macro publish their
 * event schemas alongside their functions, which is what lets an explorer name
 * an event and label its fields instead of showing an anonymous list of ScVals.
 * Contracts that publish events as loose tuples declare nothing, so this
 * legitimately returns [] for most contracts in the wild.
 */
export function parseContractEvents(wasm: Buffer): ParsedEventSpec[] {
  return parseContractWasmSpec(wasm).events;
}

export function specTypeToString(type: xdr.ScSpecTypeDef): string {
  const kind = type.switch().name;
  switch (kind) {
    case "scSpecTypeVec":
      return `Vec<${specTypeToString(type.vec().elementType())}>`;
    case "scSpecTypeMap":
      return `Map<${specTypeToString(type.map().keyType())}, ${specTypeToString(type.map().valueType())}>`;
    case "scSpecTypeOption":
      return `Option<${specTypeToString(type.option().valueType())}>`;
    case "scSpecTypeResult":
      return `Result<${specTypeToString(type.result().okType())}, ${specTypeToString(type.result().errorType())}>`;
    case "scSpecTypeTuple":
      return `(${type.tuple().valueTypes().map(specTypeToString).join(", ")})`;
    case "scSpecTypeBytesN":
      return `BytesN<${type.bytesN().n()}>`;
    case "scSpecTypeUdt":
      return type.udt().name().toString();
    default:
      return kind.replace(/^scSpecType/, "");
  }
}
