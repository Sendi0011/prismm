// XDR / ScVal decoding utilities for Prism, built on @stellar/stellar-sdk.
// The implementation is split by responsibility across the sibling modules;
// import from here and the split stays an internal detail.
export { coerceArgInput, encodeScVal } from "./coerce";
export type { EncodedScValResult } from "./coerce";
export { decodeScVal, scValToDisplay, scValTypeLabel } from "./display";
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
  getSorobanResourceFeeCharges,
  decodePreconditions,
  decodeSignatures,
} from "./invocation";
export type { SorobanResourceFeeCharges } from "./invocation";
export {
  decodeSimulationAuthorizations,
  decodeSimulationEvents,
  decodeSimulationFootprint,
} from "./simulation";
export {
  identifyXdr,
  base64FromQueryParam,
  decodeAnyXdr,
  normalizeXdrInput,
} from "./identify";
export type {
  XdrTypeName,
  XdrField,
  XdrDecodeResult,
  NormalizedXdrInput,
} from "./identify";
export { decodeTransactionFailure } from "./failure";
export type { TransactionFailure, TransactionFailureResult } from "./failure";
