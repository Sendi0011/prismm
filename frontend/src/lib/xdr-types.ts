/**
 * XDR types the decoder understands, in the order auto-detection tries them.
 *
 * ScVal sits last on purpose: it is by far the most permissive type, so
 * anything that also parses as a richer type should be reported as that type
 * instead. Kept free of `@stellar/stellar-sdk` imports so client components
 * can render the type selector without bundling the SDK.
 */
export const CANDIDATE_XDR_TYPES = [
  "TransactionEnvelope",
  "TransactionResult",
  "TransactionMeta",
  "LedgerEntry",
  "LedgerKey",
  "ScSpecEntry",
  "SorobanAuthorizationEntry",
  "SorobanTransactionData",
  "ContractEvent",
  "DiagnosticEvent",
  "ScVal",
] as const;

export type XdrTypeName = (typeof CANDIDATE_XDR_TYPES)[number];

export function isXdrTypeName(value: string): value is XdrTypeName {
  return (CANDIDATE_XDR_TYPES as readonly string[]).includes(value);
}
