// XDR / ScVal decoding utilities for Prism, built on @stellar/stellar-sdk.
// The implementation is split by responsibility across the sibling modules;
// import from here and the split stays an internal detail.
export { coerceArgInput } from "./coerce";
export {
  decodeScVal,
  scValToDisplay,
  decodeXdr,
  decodeScValXdr,
  scValTypeLabel,
} from "./display";
export {
  parseContractSpec,
  parseContractTypes,
  parseContractEvents,
  parseContractWasmSpec,
  parseContractBuildMeta,
  _setSpecSectionReaderForTesting,
} from "./spec";
export type {
  ParsedFunctionSpec,
  EventParamSpec,
  ParsedEventSpec,
  ParsedTypeDef,
  ContractBuildMeta,
  ParsedContractSpec,
} from "./spec";
export {
  decodeInvocations,
  decodeInvocation,
  decodeAuthorizations,
  decodeAuthorizationEntry,
  decodeDeployments,
  describeCredentials,
  getResourceUsage,
  decodePreconditions,
  decodeSignatures,
} from "./invocation";
export {
  decodeSimulationAuthorizations,
  decodeSimulationEvents,
  decodeSimulationFootprint,
} from "./simulation";
export { decodeLedgerKey, describeLedgerKey } from "./ledger-key";
export type { DecodedLedgerKey } from "./ledger-key";
export {
  CANDIDATE_XDR_TYPES,
  isXdrTypeName,
  identifyXdr,
  identifyXdrMatches,
  base64FromQueryParam,
  decodeAnyXdr,
} from "./identify";
export type { XdrTypeName, XdrField, XdrDecodeResult } from "./identify";
export { decodeTransactionFailure } from "./failure";
export type { TransactionFailure, TransactionFailureResult } from "./failure";
