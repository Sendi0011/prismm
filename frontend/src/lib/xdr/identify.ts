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
   * Every candidate type that round-tripped identically, populated when more
   * than one candidate matched so the UI can let the user switch between them.
   */
  matchingTypes?: XdrTypeName[];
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
 * Return every candidate XDR type that round-trips `input` identically
 * (decode, re-encode, compare base64 bytes), in candidate priority order.
 */
export function identifyXdrMatches(input: string): XdrTypeName[] {
  const base64 = normalizeBase64(input);
  if (!base64) return [];

  const matches: XdrTypeName[] = [];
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

function summarize(type: XdrTypeName, base64: string): XdrField[] {
  switch (type) {
    case "TransactionEnvelope":
      return transactionEnvelopeFields(
        xdr.TransactionEnvelope.fromXDR(base64, "base64")
      );
    case "TransactionResult":
      return transactionResultFields(
        xdr.TransactionResult.fromXDR(base64, "base64")
      );
    case "TransactionMeta":
      return transactionMetaFields(
        xdr.TransactionMeta.fromXDR(base64, "base64")
      );
    case "LedgerEntry":
      return ledgerEntryFields(xdr.LedgerEntry.fromXDR(base64, "base64"));
    case "LedgerKey":
      return ledgerKeyFields(xdr.LedgerKey.fromXDR(base64, "base64"));
    case "ScSpecEntry":
      return specEntryFields(xdr.ScSpecEntry.fromXDR(base64, "base64"));
    case "SorobanAuthorizationEntry":
      return authorizationEntryFields(
        xdr.SorobanAuthorizationEntry.fromXDR(base64, "base64")
      );
    case "SorobanTransactionData":
      return transactionDataFields(
        xdr.SorobanTransactionData.fromXDR(base64, "base64")
      );
    case "ContractEvent":
      return contractEventFields(xdr.ContractEvent.fromXDR(base64, "base64"));
    case "DiagnosticEvent":
      return diagnosticEventFields(
        xdr.DiagnosticEvent.fromXDR(base64, "base64")
      );
    case "ScVal":
      return scValFields(xdr.ScVal.fromXDR(base64, "base64"));
  }
}

/**
 * Decode an arbitrary base64 XDR blob into a labelled, human-readable summary.
 *
 * When `chosenType` is omitted, Prism tries every candidate type and picks the
 * first that round-trips byte-for-byte. When `chosenType` is given, Prism
 * decodes explicitly as that type (even if another candidate would have won
 * auto-detection, or if the blob doesn't round-trip cleanly). Returns null
 * when the input cannot be parsed as the chosen or any recognized type.
 *
 * This is deliberately a summary of the fields that matter when debugging a
 * Soroban transaction, not an exhaustive dump of every XDR field.
 */
export function decodeAnyXdr(
  input: string,
  chosenType?: XdrTypeName
): XdrDecodeResult | null {
  const base64 = normalizeBase64(input);
  if (!base64) return null;

  const matches = identifyXdrMatches(base64);
  const type = chosenType ?? matches[0] ?? null;
  if (!type) return null;

  if (chosenType) {
    try {
      xdrCodec(chosenType).fromXDR(base64, "base64");
    } catch {
      return null;
    }
  }

  const matchingTypes = matches.length > 1 ? { matchingTypes: matches } : {};
  try {
    return {
      type,
      fields: summarize(type, base64),
      partial: false,
      ...matchingTypes,
    };
  } catch {
    // The type parsed, but a field accessor didn't behave as expected.
    // Report the type we're confident about, flagged so the page can say so.
    return { type, fields: [], partial: true, ...matchingTypes };
  }
}
