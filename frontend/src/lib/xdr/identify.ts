import {
  Address,
  StrKey,
  encodeMuxedAccountToAddress,
  xdr,
} from "@stellar/stellar-sdk";
import {
  CANDIDATE_XDR_TYPES,
  isXdrTypeName,
  type XdrTypeName,
} from "@/lib/xdr-types";
import { decodeScVal, scValToDisplay } from "./display";
import {
  decodeAuthorizationEntry,
  decodeInvocations,
  decodePreconditions,
  decodeSignatures,
  describeCredentials,
  getResourceUsage,
  v1Tx,
} from "./invocation";
import { decodeLedgerKey } from "./ledger-key";
import { specTypeToString } from "./spec";
import type { TransactionPreconditions } from "@/types";

export { CANDIDATE_XDR_TYPES, isXdrTypeName };
export type { XdrTypeName };

export interface XdrField {
  label: string;
  value: string;
}

export interface XdrDecodeResult {
  type: XdrTypeName;
  fields: XdrField[];
  /**
   * True when the blob is a recognized type but its contents couldn't be
   * summarized, so `fields` is empty and the reader should be told so.
   */
  partial: boolean;
  /**
   * Set when the input arrived as hex rather than base64, so the result can
   * say the blob was converted before decoding. Absent for plain base64.
   */
  encoding?: "hex";
  /**
   * The whole decoded value as JSON (bigints and bytes rendered as strings),
   * for the collapsible "Full structure" view. Absent when the value can't be
   * serialized; the summary fields remain the primary view either way.
   */
  json?: string;
}

/**
 * Recover a base64 blob from a URL query parameter.
 *
 * Query strings decode "+" as a space, and base64 is full of pluses. Links
 * Prism generates are percent-encoded and round-trip exactly, but a
 * hand-assembled URL won't be — and base64 has no legitimate spaces, so any
 * space in a query parameter was a plus.
 */
export function base64FromQueryParam(raw: string): string {
  return raw.replace(/ /g, "+");
}

/** Strip whitespace/newlines that survive a copy-paste out of a terminal or JSON blob. */
export function normalizeBase64(input: string): string {
  return input.replace(/\s+/g, "");
}

function xdrCodec(name: XdrTypeName) {
  return xdr[name] as unknown as typeof xdr.ScVal;
}

/**
 * The hex digits of an input, or null when it isn't hex: an optional `0x`
 * prefix followed by an even number of hex digits. The even-length rule keeps
 * half a byte from being silently dropped by Buffer's tolerant hex decoder.
 */
function hexDigits(input: string): string | null {
  const trimmed = /^0x/i.test(input) ? input.slice(2) : input;
  return /^([0-9a-fA-F]{2})+$/.test(trimmed) ? trimmed : null;
}

function hexToBase64(hex: string): string {
  return Buffer.from(hex, "hex").toString("base64");
}

/** Which candidate type, if any, a base64 blob round-trips as. */
function matchXdrType(base64: string): XdrTypeName | null {
  for (const name of CANDIDATE_XDR_TYPES) {
    try {
      if (xdrCodec(name).fromXDR(base64, "base64").toXDR("base64") === base64) {
        matches.push(name);
      }
    } catch {
      // Not this type — keep going.
    }
  }
  return matches;
}

/**
 * Identify which XDR type a base64 blob actually is.
 *
 * XDR is not self-describing, so "it parsed" is a weak signal — plenty of blobs
 * parse as several types, producing garbage for all but one. The round-trip
 * check (decode, re-encode, compare bytes) is what makes this trustworthy: a
 * type that consumed every byte and reproduces the input exactly is a real
 * match, not a prefix that happened to parse.
 */
export function identifyXdr(input: string): XdrTypeName | null {
  return identifyXdrMatches(input)[0] ?? null;
}

/** An input reduced to the base64 the XDR machinery takes, plus how it arrived. */
export interface NormalizedXdrInput {
  base64: string;
  encoding: "base64" | "hex";
}

/**
 * Reduce a pasted blob to base64, converting hex when that's what it is.
 *
 * Base64 is tried first on purpose: plenty of short base64 strings are also
 * even-length hex digits ("AAAA" being the common case), and for those the
 * base64 reading is the one the user pasted. Hex conversion only happens when
 * nothing decodes as base64.
 */
export function normalizeXdrInput(input: string): NormalizedXdrInput | null {
  const stripped = normalizeBase64(input);
  if (!stripped) return null;
  if (matchXdrType(stripped)) return { base64: stripped, encoding: "base64" };

  const hex = hexDigits(stripped);
  if (hex) return { base64: hexToBase64(hex), encoding: "hex" };

  // Not decodable either way; hand the base64 candidate back so callers keep
  // reporting "not valid XDR" rather than a second, different error.
  return { base64: stripped, encoding: "base64" };
}

/**
 * Identify which XDR type a base64 blob actually is.
 *
 * XDR is not self-describing, so "it parsed" is a weak signal — plenty of blobs
 * parse as several types, producing garbage for all but one. The round-trip
 * check (decode, re-encode, compare bytes) is what makes this trustworthy: a
 * type that consumed every byte and reproduces the input exactly is a real
 * match, not a prefix that happened to parse. Hex input is accepted too,
 * converted to base64 and matched the same way.
 */
export function identifyXdr(input: string): XdrTypeName | null {
  const normalized = normalizeXdrInput(input);
  return normalized ? matchXdrType(normalized.base64) : null;
}

function muxedAccountToAddress(account: xdr.MuxedAccount): string {
  try {
    if (account.switch().name === "keyTypeEd25519") {
      return StrKey.encodeEd25519PublicKey(account.ed25519());
    }
    const muxed = account.med25519();
    const base = StrKey.encodeEd25519PublicKey(muxed.ed25519());
    return `${encodeMuxedAccountToAddress(account)} (base ${base}, id ${muxed.id().toString()})`;
  } catch {
    return "(unrepresentable account)";
  }
}

function memoToDisplay(memo: xdr.Memo): string {
  const kind = memo.switch().name.replace(/^memo/, "").toLowerCase();
  try {
    switch (kind) {
      case "none":
        return "none";
      case "text":
        return `text: ${memo.text().toString()}`;
      case "id":
        return `id: ${memo.id().toString()}`;
      case "hash":
        return `hash: ${memo.hash().toString("hex")}`;
      case "return":
        return `return: ${memo.retHash().toString("hex")}`;
      default:
        return kind;
    }
  } catch {
    return kind;
  }
}

/** One line for the preconditions an envelope states. A bound of 0 is open. */
function describePreconditions(p: TransactionPreconditions | null): string {
  if (!p) return "none";
  const bound = (v: string | number) =>
    String(v) === "0" ? "open" : String(v);
  const parts: string[] = [];
  if (p.timeBounds) {
    parts.push(
      `time ${bound(p.timeBounds.minTime)} to ${bound(p.timeBounds.maxTime)}`
    );
  }
  if (p.ledgerBounds) {
    parts.push(
      `ledger ${bound(p.ledgerBounds.minLedger)} to ${bound(p.ledgerBounds.maxLedger)}`
    );
  }
  if (p.minSeqNum) parts.push(`min sequence ${p.minSeqNum}`);
  if (p.minSeqAge) parts.push(`min sequence age ${p.minSeqAge}s`);
  if (p.minSeqLedgerGap)
    parts.push(`min sequence ledger gap ${p.minSeqLedgerGap}`);
  if (p.extraSignerCount) parts.push(`${p.extraSignerCount} extra signer(s)`);
  return parts.join(", ") || "none";
}

function transactionEnvelopeFields(
  envelope: xdr.TransactionEnvelope
): XdrField[] {
  const fields: XdrField[] = [
    { label: "Envelope type", value: envelope.switch().name },
  ];

  // v0 envelopes carry a bare ed25519 key where v1 carries a muxed account,
  // so the common fields have to be read from whichever shape this is.
  const tx = v1Tx(envelope);
  const v0 = tx ? null : envelope.v0().tx();

  if (tx || v0) {
    const source = tx
      ? muxedAccountToAddress(tx.sourceAccount())
      : StrKey.encodeEd25519PublicKey(v0!.sourceAccountEd25519());
    const body = tx ?? v0!;

    fields.push(
      { label: "Source account", value: source },
      { label: "Fee", value: `${body.fee()} stroops` },
      { label: "Sequence", value: body.seqNum().toString() },
      { label: "Memo", value: memoToDisplay(body.memo()) },
      {
        label: "Operations",
        value: body
          .operations()
          .map((op) => op.body().switch().name)
          .join(", "),
      }
    );
  }

  for (const call of decodeInvocations(envelope)) {
    fields.push({
      label: `Contract call (operation ${call.operationIndex})`,
      value: `${call.contractId}.${call.functionName}(${call.args.join(", ")})`,
    });
  }

  if (tx) {
    fields.push({
      label: "Preconditions",
      value: describePreconditions(decodePreconditions(envelope)),
    });
  }

  const signatures = decodeSignatures(envelope);
  if (signatures) {
    fields.push({
      label: "Signatures",
      value: signatures.inner
        ? `${signatures.outer.length} outer, ${signatures.inner.length} inner`
        : String(signatures.outer.length),
    });
  }

  const resources = getResourceUsage(envelope);
  if (resources) {
    fields.push(
      { label: "Instructions", value: resources.instructions.toLocaleString() },
      {
        label: "Read / write bytes",
        value: `${resources.readBytes} / ${resources.writeBytes}`,
      },
      {
        label: "Resource fee",
        value: `${resources.resourceFeeStroops} stroops`,
      }
    );
  }

  return fields;
}

function transactionResultFields(result: xdr.TransactionResult): XdrField[] {
  const body = result.result();
  const kind = body.switch().name;
  const fields: XdrField[] = [
    {
      label: "Fee charged",
      value: `${result.feeCharged().toString()} stroops`,
    },
    { label: "Result", value: kind },
  ];

  // A fee bump nests the wrapped transaction's result one level down.
  let opSource: { results(): xdr.OperationResult[] | null } = body;
  if (kind === "txFeeBumpInnerSuccess" || kind === "txFeeBumpInnerFailed") {
    const inner = body.innerResultPair().result();
    fields.push({ label: "Inner result", value: inner.result().switch().name });
    opSource = inner.result();
  }

  try {
    const opResults = opSource.results();
    if (opResults?.length) {
      fields.push({
        label: "Operation results",
        value: opResults.map((op) => op.switch().name).join(", "),
      });
    }
  } catch {
    // Result codes like txBadSeq carry no per-operation results.
  }

  return fields;
}

/** Summarize a v4 (protocol 23+) meta: return value, events and ledger-entry changes. */
function transactionMetaV4Fields(v4: xdr.TransactionMetaV4): XdrField[] {
  const fields: XdrField[] = [];

  const returnValue = v4.sorobanMeta()?.returnValue();
  if (returnValue) {
    fields.push({ label: "Return value", value: scValToDisplay(returnValue) });
  }

  const operations = v4.operations();
  fields.push({
    label: "Events per operation",
    value: operations.length ? operations.map((op) => op.events().length).join(", ") : "(none)",
  });
  fields.push({ label: "Transaction events", value: String(v4.events().length) });

  const changes = [
    ...v4.txChangesBefore(),
    ...operations.flatMap((op) => op.changes()),
    ...v4.txChangesAfter(),
  ];
  const counts = new Map<string, number>();
  for (const change of changes) {
    const kind = change.switch().name.replace(/^ledgerEntry/, "").toLowerCase();
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  fields.push({
    label: "Ledger entry changes",
    value: counts.size
      ? [...counts].map(([kind, n]) => `${kind} ${n}`).join(", ")
      : "(none)",
  });

  return fields;
}

function transactionMetaFields(meta: xdr.TransactionMeta): XdrField[] {
  const fields: XdrField[] = [
    { label: "Meta version", value: `v${meta.switch()}` },
  ];

  try {
    const soroban = meta.switch() === 3 ? meta.v3().sorobanMeta() : null;
    if (soroban) {
      fields.push({ label: "Events", value: String(soroban.events().length) });
      fields.push({
        label: "Return value",
        value: scValToDisplay(soroban.returnValue()),
      });
    }
  } catch {
    // Non-Soroban transactions carry no Soroban meta.
  }

  if (meta.switch() === 4) {
    try {
      fields.push(...transactionMetaV4Fields(meta.v4()));
    } catch {
      // Leave the version line alone if the v4 body doesn't read cleanly.
    }
  }

  return fields;
}

function accountIdToString(id: xdr.AccountId): string {
  return StrKey.encodeEd25519PublicKey(id.ed25519());
}

function trustlineAssetToString(asset: xdr.TrustLineAsset): string {
  const kind = asset.switch().name;
  if (kind === "assetTypeNative") return "XLM";
  if (kind === "assetTypePoolShare") {
    const poolId = asset.liquidityPoolId() as unknown as Buffer;
    return `pool share ${poolId.toString("hex")}`;
  }
  const alpha =
    kind === "assetTypeCreditAlphanum4"
      ? asset.alphaNum4()
      : asset.alphaNum12();
  const code = alpha.assetCode().toString().replace(/\0+$/, "");
  return `${code}:${accountIdToString(alpha.issuer())}`;
}

/** A 7-decimal ledger amount, given as an integer string of stroops. */
function formatAmount(raw: string): string {
  const value = BigInt(raw);
  const negative = value < BigInt(0);
  const abs = negative ? -value : value;
  const scale = BigInt(10000000);
  const fraction = (abs % scale).toString().padStart(7, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${abs / scale}${fraction ? `.${fraction}` : ""}`;
}

const TRUSTLINE_FLAGS: [number, string][] = [
  [1, "authorized"],
  [2, "authorized to maintain liabilities"],
  [4, "clawback enabled"],
];

function trustlineFlagsToString(flags: number): string {
  const names = TRUSTLINE_FLAGS.filter(([bit]) => (flags & bit) !== 0).map(
    ([, name]) => name
  );
  return names.length ? names.join(", ") : "none";
}

function ledgerKeyFields(key: xdr.LedgerKey): XdrField[] {
  const decoded = decodeLedgerKey(key);
  const fields: XdrField[] = [{ label: "Key type", value: key.switch().name }];
  if (decoded.kind !== "other") {
    fields.push({ label: "Label", value: decoded.label });
  }

  switch (decoded.kind) {
    case "contractData":
      fields.push(
        { label: "Contract", value: decoded.contract },
        { label: "Durability", value: decoded.durability },
        { label: "Storage key", value: decoded.key }
      );
    } else if (kind === "contractCode") {
      fields.push({
        label: "WASM hash",
        value: key.contractCode().hash().toString("hex"),
      });
    } else if (kind === "account") {
      fields.push({
        label: "Account",
        value: StrKey.encodeEd25519PublicKey(
          key.account().accountId().ed25519()
        ),
      });
    } else if (kind === "trustline") {
      const trustline = key.trustLine();
      fields.push(
        { label: "Account", value: accountIdToString(trustline.accountId()) },
        { label: "Asset", value: trustlineAssetToString(trustline.asset()) }
      );
    }
  } catch {
    // Fall through to just the key type.
  }

  return fields;
}

function ledgerEntryFields(entry: xdr.LedgerEntry): XdrField[] {
  const data = entry.data();
  const kind = data.switch().name;
  const fields: XdrField[] = [
    { label: "Entry type", value: kind },
    {
      label: "Last modified ledger",
      value: String(entry.lastModifiedLedgerSeq()),
    },
  ];

  try {
    if (kind === "contractData") {
      const d = data.contractData();
      fields.push(
        {
          label: "Contract",
          value: Address.fromScAddress(d.contract()).toString(),
        },
        { label: "Durability", value: d.durability().name },
        { label: "Storage key", value: scValToDisplay(d.key()) },
        { label: "Value", value: scValToDisplay(d.val()) }
      );
    } else if (kind === "contractCode") {
      fields.push({
        label: "WASM hash",
        value: data.contractCode().hash().toString("hex"),
      });
    } else if (kind === "ttl") {
      const ttl = data.ttl();
      fields.push(
        { label: "Key hash", value: ttl.keyHash().toString("hex") },
        { label: "Live until ledger", value: String(ttl.liveUntilLedgerSeq()) }
      );
    } else if (kind === "account") {
      const account = data.account();
      const t = account.thresholds();
      fields.push(
        { label: "Account", value: accountIdToString(account.accountId()) },
        {
          label: "Balance",
          value: `${formatAmount(account.balance().toString())} XLM`,
        },
        { label: "Sequence", value: account.seqNum().toString() },
        {
          label: "Thresholds",
          value: `master ${t[0]}, low ${t[1]}, medium ${t[2]}, high ${t[3]}`,
        }
      );
    } else if (kind === "trustline") {
      const trustline = data.trustLine();
      fields.push(
        { label: "Account", value: accountIdToString(trustline.accountId()) },
        { label: "Asset", value: trustlineAssetToString(trustline.asset()) },
        {
          label: "Balance",
          value: formatAmount(trustline.balance().toString()),
        },
        { label: "Limit", value: formatAmount(trustline.limit().toString()) },
        { label: "Flags", value: trustlineFlagsToString(trustline.flags()) }
      );
    }
  } catch {
    // Keep the type and ledger lines if the entry body doesn't read cleanly.
  }

  return fields;
}

function specEntryFields(entry: xdr.ScSpecEntry): XdrField[] {
  const kind = entry.switch().name;
  const fields: XdrField[] = [{ label: "Spec entry", value: kind }];
  if (kind === "scSpecEntryFunctionV0") {
    const fn = entry.functionV0();
    fields.push(
      { label: "Function", value: fn.name().toString() },
      {
        label: "Inputs",
        value:
          fn
            .inputs()
            .map(
              (input) =>
                `${input.name().toString()}: ${specTypeToString(input.type())}`
            )
            .join(", ") || "(none)",
      },
      {
        label: "Outputs",
        value: fn.outputs().map(specTypeToString).join(", ") || "(none)",
      }
    );
  } else if (kind === "scSpecEntryUdtStructV0") {
    // The same field rendering parseContractTypes produces for the ABI panel,
    // so a spec entry blob answers "what does this type contain?" on the spot.
    const def = entry.udtStructV0();
    fields.push(
      { label: "Struct", value: def.name().toString() },
      {
        label: "Fields",
        value:
          def
            .fields()
            .map(
              (field) =>
                `${field.name().toString()}: ${specTypeToString(field.type())}`
            )
            .join(", ") || "(none)",
      }
    );
  } else if (kind === "scSpecEntryUdtUnionV0") {
    const def = entry.udtUnionV0();
    const cases = def.cases().map((unionCase) =>
      unionCase.switch().name === "scSpecUdtUnionCaseTupleV0"
        ? {
            name: unionCase.tupleCase().name().toString(),
            types: unionCase.tupleCase().type().map(specTypeToString),
          }
        : { name: unionCase.voidCase().name().toString(), types: [] as string[] }
    );
    fields.push(
      { label: "Union", value: def.name().toString() },
      {
        label: "Cases",
        value:
          cases
            .map((c) =>
              c.types.length ? `${c.name}(${c.types.join(", ")})` : c.name
            )
            .join(", ") || "(none)",
      }
    );
  } else if (kind === "scSpecEntryUdtEnumV0") {
    const def = entry.udtEnumV0();
    fields.push(
      { label: "Enum", value: def.name().toString() },
      {
        label: "Cases",
        value:
          def
            .cases()
            .map((enumCase) => `${enumCase.name().toString()} = ${enumCase.value()}`)
            .join(", ") || "(none)",
      }
    );
  } else if (kind === "scSpecEntryUdtErrorEnumV0") {
    const def = entry.udtErrorEnumV0();
    fields.push(
      { label: "Error enum", value: def.name().toString() },
      {
        label: "Cases",
        value:
          def
            .cases()
            .map(
              (errorCase) => `${errorCase.name().toString()} = ${errorCase.value()}`
            )
            .join(", ") || "(none)",
      }
    );
  } else if (kind === "scSpecEntryEventV0") {
    // Mirrors parseContractEvents: fixed leading topics plus each parameter
    // with its type and where it rides (topic list or data payload).
    const event = entry.eventV0();
    fields.push(
      { label: "Event", value: event.name().toString() },
      {
        label: "Prefix topics",
        value:
          event
            .prefixTopics()
            .map((topic) => topic.toString())
            .join(", ") || "(none)",
      },
      {
        label: "Parameters",
        value:
          event
            .params()
            .map((param) => {
              const location =
                param.location().name === "scSpecEventParamLocationTopicList"
                  ? "topic"
                  : "data";
              return `${param.name().toString()}: ${specTypeToString(param.type())} (${location})`;
            })
            .join(", ") || "(none)",
      },
      {
        label: "Data format",
        value:
          event.dataFormat().name.replace(/^scSpecEventDataFormat/, "") ||
          "(none)",
      }
    );
  }
  return fields;
}

function authorizationEntryFields(
  entry: xdr.SorobanAuthorizationEntry
): XdrField[] {
  const decoded = decodeAuthorizationEntry(entry);
  return [
    { label: "Authorized by", value: describeCredentials(decoded.credentials) },
    { label: "Root invocation", value: decoded.root.label },
    {
      label: "Sub-invocations",
      value: String(decoded.root.subInvocations.length),
    },
  ];
}

function transactionDataFields(data: xdr.SorobanTransactionData): XdrField[] {
  const resources = data.resources();
  const footprint = resources.footprint();
  return [
    { label: "Instructions", value: String(resources.instructions()) },
    {
      label: "Read / write bytes",
      value: `${resources.diskReadBytes()} / ${resources.writeBytes()}`,
    },
    {
      label: "Resource fee",
      value: `${data.resourceFee().toString()} stroops`,
    },
    {
      label: "Footprint",
      value: `${footprint.readOnly().length} read-only, ${footprint.readWrite().length} read-write`,
    },
  ];
}

function contractEventFields(event: xdr.ContractEvent): XdrField[] {
  const contractId = event.contractId() as unknown as Buffer | null;
  const body = event.body().v0();
  return [
    { label: "Event type", value: event.type().name },
    {
      label: "Contract",
      value: contractId ? StrKey.encodeContract(contractId) : "(none)",
    },
    {
      label: "Topics",
      value: body.topics().map(scValToDisplay).join(", ") || "(none)",
    },
    { label: "Data", value: scValToDisplay(body.data()) },
  ];
}

function diagnosticEventFields(event: xdr.DiagnosticEvent): XdrField[] {
  return [
    {
      label: "In successful contract call",
      value: String(event.inSuccessfulContractCall()),
    },
    ...contractEventFields(event.event()),
  ];
}

function scValFields(value: xdr.ScVal): XdrField[] {
  const decoded = decodeScVal(value);
  return [
    { label: "ScVal type", value: value.switch().name },
    {
      label: "Value",
      value:
        decoded === undefined
          ? "(unrepresentable value)"
          : JSON.stringify(decoded, null, 2),
    },
  ];
}

/** Nesting bound for the full-structure JSON, so a hostile blob can't recurse without end. */
const MAX_JSON_DEPTH = 64;

/**
 * Render any piece of a decoded XDR value as JSON-safe data: bigints and
 * bytes become strings, js-xdr unions become `{ armName: value }`, enums
 * become their arm name, and Maps become plain objects. Nothing here throws;
 * a piece that can't be rendered shows up as its String() instead.
 */
function jsonSafeXdr(value: unknown, depth: number): unknown {
  if (depth > MAX_JSON_DEPTH) return "(too deeply nested)";
  if (value === null || value === undefined) return null;
  const kind = typeof value;
  if (kind === "bigint") return value.toString();
  if (kind === "string" || kind === "number" || kind === "boolean") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (Array.isArray(value)) return value.map((v) => jsonSafeXdr(v, depth + 1));
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of value) {
      out[String(jsonSafeXdr(k, depth + 1))] = jsonSafeXdr(v, depth + 1);
    }
    return out;
  }
  if (kind !== "object") return String(value);

  const record = value as Record<string, unknown>;

  // js-xdr enum (a switch value): render its arm name; the numeric
  // discriminant adds nothing a reader of the JSON wants.
  if (
    typeof record.name === "string" &&
    typeof record.value === "number" &&
    typeof record.switch !== "function"
  ) {
    return record.name;
  }

  // js-xdr union: the arm name keys the arm's own value, so an envelope reads
  // as { envelopeTypeTx: { tx: …, signatures: … } } and every arm is visible.
  if (typeof record.switch === "function") {
    let arm = "unknown";
    try {
      const sw = (record.switch as () => unknown)();
      arm =
        sw && typeof sw === "object" && typeof (sw as { name?: unknown }).name === "string"
          ? (sw as { name: string }).name
          : String(sw);
    } catch {
      // Fall through with the neutral arm name.
    }
    let inner: unknown;
    try {
      inner = (record.value as () => unknown)();
    } catch {
      inner = null;
    }
    return { [arm]: jsonSafeXdr(inner, depth + 1) };
  }

  if (typeof record.toJSON === "function") {
    try {
      return jsonSafeXdr(
        (record.toJSON as () => unknown)(),
        depth + 1
      );
    } catch {
      // Fall through to the raw-property walk below.
    }
  }

  // Last resort: strip js-xdr's leading underscores and skip its methods, so
  // internal holders like a Hyper's _value still surface as readable data.
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === "function") continue;
    out[key.replace(/^_/, "")] = jsonSafeXdr(entry, depth + 1);
  }
  return Object.keys(out).length ? out : String(value);
}

/** The whole decoded value as pretty-printed JSON, or undefined when it can't be rendered. */
function xdrToJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(jsonSafeXdr(value, 0), null, 2) ?? undefined;
  } catch {
    return undefined;
  }
}

function summarize(type: XdrTypeName, decoded: unknown): XdrField[] {
  switch (type) {
    case "TransactionEnvelope":
      return transactionEnvelopeFields(decoded as xdr.TransactionEnvelope);
    case "TransactionResult":
      return transactionResultFields(decoded as xdr.TransactionResult);
    case "TransactionMeta":
      return transactionMetaFields(decoded as xdr.TransactionMeta);
    case "LedgerEntry":
      return ledgerEntryFields(decoded as xdr.LedgerEntry);
    case "LedgerKey":
      return ledgerKeyFields(decoded as xdr.LedgerKey);
    case "ScSpecEntry":
      return specEntryFields(decoded as xdr.ScSpecEntry);
    case "SorobanAuthorizationEntry":
      return authorizationEntryFields(
        decoded as xdr.SorobanAuthorizationEntry
      );
    case "SorobanTransactionData":
      return transactionDataFields(decoded as xdr.SorobanTransactionData);
    case "ContractEvent":
      return contractEventFields(decoded as xdr.ContractEvent);
    case "DiagnosticEvent":
      return diagnosticEventFields(decoded as xdr.DiagnosticEvent);
    case "ScVal":
      return scValFields(decoded as xdr.ScVal);
  }
}

/**
 * Decode an arbitrary base64 or hex XDR blob into a labelled, human-readable
 * summary. Returns null when the input isn't valid XDR of any type Prism
 * understands.
 *
 * This is deliberately a summary of the fields that matter when debugging a
 * Soroban transaction, not an exhaustive dump of every XDR field — the full
 * structure rides along separately as JSON, for the fields the summary
 * doesn't hand-pick.
 */
export function decodeAnyXdr(input: string): XdrDecodeResult | null {
  const normalized = normalizeXdrInput(input);
  if (!normalized) return null;

  const type = matchXdrType(normalized.base64);
  if (!type) return null;

  try {
    const decoded = (
      xdr[type] as unknown as {
        fromXDR(data: string, format: "base64"): unknown;
      }
    ).fromXDR(normalized.base64, "base64");
    return {
      type,
      fields: summarize(type, decoded),
      partial: false,
      ...(normalized.encoding === "hex" ? { encoding: "hex" as const } : {}),
      json: xdrToJson(decoded),
    };
  } catch {
    // The type parsed, but a field accessor didn't behave as expected.
    // Report the type we're confident about, flagged so the page can say so.
    return {
      type,
      fields: [],
      partial: true,
      json: undefined,
    };
  }
}
