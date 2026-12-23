export interface LedgerRecord {
  sequence: number;
  hash: string;
  closedAt: string;
  transactionCount: number;
  operationCount: number;
  baseFee: number;
  successfulTransactionCount: number;
  failedTransactionCount: number;
  protocolVersion: number;
  maxTxSetSize: number;
  txSetOperationCount: number;
}

export interface TransactionRecord {
  hash: string;
  ledger: number;
  createdAt: string;
  sourceAccount: string;
  fee: number;
  operationCount: number;
  successful: boolean;
  memo?: string;
  /** Horizon's memo_type: text, id, hash, return or none. */
  memoType?: string;
  /** On a fee bump transaction, the account that paid the outer (bump) fee. */
  feeAccount?: string;
  /** The M… form of the source account, when the transaction used a muxed account. */
  sourceAccountMuxed?: string;
  /** The M… form of the fee account, when the fee bump used a muxed account. */
  feeAccountMuxed?: string;
  /** On a fee bump transaction, the outer envelope and its hash. */
  feeBumpTransaction?: { hash: string };
  /** On a fee bump transaction, the wrapped transaction and its own fee. */
  innerTransaction?: {
    hash: string;
    sourceAccount?: string;
    feeCharged?: number;
  };
  envelopeXdr: string;
  resultXdr: string;
  pagingToken?: string;
}

/** The preconditions a transaction states, decoded from its envelope. */
export interface TransactionPreconditions {
  /** Unix times in seconds, as decimal strings. A bound of "0" is open. */
  timeBounds?: { minTime: string; maxTime: string };
  /** A maxLedger of 0 means no upper bound. */
  ledgerBounds?: { minLedger: number; maxLedger: number };
  minSeqNum?: string;
  minSeqAge?: string;
  minSeqLedgerGap?: number;
  extraSignerCount: number;
}

/** The four-byte hints of an envelope's signatures, in hex. */
export interface TransactionSignatures {
  outer: string[];
  /** Fee bumps only: the signatures on the wrapped transaction. */
  inner?: string[];
}

/** One labelled field of a decoded operation. */
export interface OperationField {
  label: string;
  value: string;
  mono?: boolean;
  /** Set when the value names a record, so it can link to it. */
  href?: string;
}

/**
 * A Horizon operation reduced to the fields worth showing. Types Prism knows
 * get their key fields pulled out; everything else is dumped generically and
 * flagged with `raw`.
 */
/** One classic asset movement an invoke_host_function call caused, as Horizon reports it. */
export interface AssetBalanceChange {
  /** transfer, mint, burn or clawback. */
  type: string;
  /** Absent for a mint, which has no sender. */
  from?: string;
  /** Absent for a burn, which has no recipient. */
  to?: string;
  asset: string;
  amount: string;
}

export interface OperationRecord {
  id: string;
  type: string;
  sourceAccount?: string;
  fields: OperationField[];
  /** Asset movements an invoke_host_function operation caused. */
  balanceChanges?: AssetBalanceChange[];
  raw: boolean;
}

export interface AccountBalance {
  assetType: string;
  assetCode?: string;
  assetIssuer?: string;
  /** Set only for liquidity pool shares, which have no asset code. */
  liquidityPoolId?: string;
  balance: string;
  limit?: string;
  isAuthorized?: boolean;
  liabilities?: {
    buying?: string;
    selling?: string;
  };
}

export interface Signer {
  key: string;
  weight: number;
  /** Horizon's signer type: `ed25519_public_key`, `preauth_tx` or `sha256_hash`. */
  type?: string;
}

export interface AccountDataEntry {
  name: string;
  value: string;
  /** `text` when the bytes are printable UTF-8, otherwise `hex`. */
  encoding: "text" | "hex";
}

export interface AccountRecord {
  id: string;
  sequence: string;
  subentryCount: number;
  lastModifiedLedger: number;
  thresholds: { low: number; med: number; high: number };
  flags: {
    authRequired: boolean;
    authRevocable: boolean;
    authImmutable: boolean;
    authClawbackEnabled: boolean;
  };
  balances: AccountBalance[];
  /** `manage_data` entries, decoded for display. */
  dataEntries?: AccountDataEntry[];
  signerCount: number;
  signers?: Signer[];
  homeDomain?: string;
  sponsor?: string;
  numSponsoring?: number;
  numSponsored?: number;
}

export interface ContractEvent {
  id: string;
  contractId: string;
  type: string;
  topic: string[];
  value: string;
  /** ScVal type of each topic and of the value, when the source kept them. */
  topicTypes?: string[];
  valueType?: string;
  txHash: string;
  ledger: number;
  timestamp: string;
}

/** Derived by comparing an entry's TTL with the latest ledger. */
export type StorageEntryState = "live" | "expired" | "archived";

export interface StorageEntry {
  key: string;
  value: string;
  durability: "persistent" | "temporary" | "instance";
  /** ScVal type of the value, when the source kept it. */
  valueType?: string;
  /** Ledger at which this entry's TTL expires, when known. */
  liveUntilLedgerSeq?: number;
  state?: StorageEntryState;
}

export interface ContractInfo {
  executable: "wasm" | "stellar_asset";
  wasmHash?: string;
  liveUntilLedgerSeq?: number;
  lastModifiedLedgerSeq?: number;
  instanceStorage: StorageEntry[];
  assetDetails?: {
    name?: string;
    symbol?: string;
    decimals?: number;
  };
  creator?: string;
  deploymentLedger?: number;
  /** The WASM code entry's TTL, when the contract is WASM-backed and RPC returned it. */
  codeLiveUntilLedgerSeq?: number;
  /** Live or archived for the instance and code entries, against the latest ledger. */
  instanceState?: StorageEntryState;
  codeState?: StorageEntryState;
}

export interface ContractFunctionSpec {
  name: string;
  inputs: { name: string; type: string }[];
  outputs: string[];
  doc?: string;
}

export interface ContractEventSpec {
  name: string;
  prefixTopics: string[];
  params: { name: string; type: string; location: "topic" | "data" }[];
  dataFormat: "map" | "vec" | "single-value";
  doc?: string;
}

export type ContractTypeDef =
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

export interface ContractBuildMeta {
  meta: { key: string; value: string }[];
  env?: { protocol: number; preRelease: number; interfaceVersion: string };
}

export interface ContractWasmInfo {
  size: number;
  functions: ContractFunctionSpec[];
  events: ContractEventSpec[];
  types: ContractTypeDef[];
  build?: ContractBuildMeta;
}

export interface SorobanInvocation {
  contractId: string;
  functionName: string;
  args: string[];
}

/** A contract call taken from one operation of a transaction. */
export interface OperationInvocation extends SorobanInvocation {
  operationIndex: number;
}

/** Who signed an authorization entry: the transaction's source account, or a Soroban address. */
export type AuthorizationCredentials =
  | { kind: "sourceAccount" }
  | {
      kind: "address";
      address: string;
      nonce: string;
      expirationLedger: number;
      /** Set for AddressV2 or delegated address credentials. */
      variant?: "v2" | "delegated";
      /** Delegate addresses, when authorized via AddressWithDelegates. */
      delegates?: string[];
    }
  | { kind: "other"; type: string };

/** A call in an authorization tree, with the contract-to-contract calls it made. */
export interface AuthorizedInvocationNode {
  label: string;
  subInvocations: AuthorizedInvocationNode[];
}

/** One SorobanAuthorizationEntry: who authorized which call tree. */
export interface AuthorizationEntry {
  credentials: AuthorizationCredentials;
  root: AuthorizedInvocationNode;
}

/** One InvokeHostFunction operation's authorization entries. */
export interface OperationAuthorizations {
  operationIndex: number;
  entries: AuthorizationEntry[];
}

/** A contract creation or WASM upload from one operation. */
export interface ContractDeployment {
  operationIndex: number;
  kind: "createContract" | "createContractV2" | "uploadWasm";
  /**
   * Hex hash of the WASM the new contract runs (creates), or of the uploaded
   * code (uploads). Null for a Stellar asset contract, which has no WASM.
   */
  wasmHash: string | null;
  /** Byte length of an uploaded WASM. */
  wasmSize?: number;
  /** Constructor arguments; only CreateContractV2 carries them. */
  constructorArgs: string[];
}

/** One ledger entry touched by a Soroban transaction. */
export interface FootprintEntry {
  access: "read" | "write";
  /** e.g. `CABC… — counter` for storage, or `code a1b2…` for a WASM hash. */
  label: string;
  /** Set when the transaction restored this entry from the archive (protocol 23+). */
  restored?: boolean;
}

export interface ResourceUsage {
  instructions: number;
  readBytes: number;
  writeBytes: number;
  /** Declared maximum resource fee from the envelope (sorobanData.resourceFee). */
  resourceFeeStroops: string;
  footprint: FootprintEntry[];
  /** Charged resource fee from tx meta (non-refundable + refundable). */
  resourceFeeChargedStroops?: string;
  /** Declared maximum minus charged resource fee, when meta is available. */
  resourceFeeRefundStroops?: string;
  /** Set only when the caller supplies Horizon's total fee charged. */
  inclusionFeeStroops?: string;
}

/** Storage access and I/O figures reported by a read-only simulation. */
export interface SimulationFootprint {
  /** Human-readable descriptions of the read-only ledger keys. */
  readOnly: string[];
  /** Human-readable descriptions of the read-write ledger keys. */
  readWrite: string[];
  readBytes: number;
  writeBytes: number;
}

export interface InvocationHistoryItem {
  txHash: string;
  ledger: number;
  timestamp: string;
  functionName?: string;
  args?: string[];
  successful: boolean;
  /** The source account that submitted the call. Only the indexer stores it. */
  caller?: string;
}

