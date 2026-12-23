/**
 * The OpenAPI 3.0 document served at /api/openapi. It lives here, not in the
 * route file, because a Next route module may only export route handlers.
 * `src/lib/openapi.test.ts` fails when a route under `src/app/api` is missing
 * from it.
 */

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const errorBody = (description: string) => ({
  description,
  content: { "application/json": { schema: ref("Error") } },
});
const json = (description: string, schema: object) => ({
  description,
  content: { "application/json": { schema } },
});
const tooMany = { $ref: "#/components/responses/TooManyRequests" };

const idParam = (name: string, description: string, pattern: string) => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string", pattern },
});
const CONTRACT_ID = idParam(
  "id",
  "Contract address (C…, 56 characters).",
  "^C[A-Z2-7]{55}$"
);
const pagingParams = [
  {
    name: "cursor",
    in: "query",
    required: false,
    description: "Opaque cursor from the previous page's `nextCursor`.",
    schema: { type: "string" },
  },
  {
    name: "limit",
    in: "query",
    required: false,
    description: "Items per page.",
    schema: { type: "integer", minimum: 1, default: 25 },
  },
];

const nullableString = { type: "string", nullable: true };

export const openApiDocument = {
  openapi: "3.0.3",
  info: {
    title: "Prism API",
    version: "1.0.0",
    description:
      "Read-only Soroban explorer API. Rate-limited routes can answer 429.",
  },
  paths: {
    "/api/health": {
      get: {
        summary: "Liveness, or dependency health with `deep=1`",
        parameters: [
          {
            name: "deep",
            in: "query",
            required: false,
            description: "Set to `1` to check Horizon, Soroban RPC and the indexer database.",
            schema: { type: "string", enum: ["1"] },
          },
        ],
        responses: {
          "200": json("Healthy", ref("Health")),
          "503": json("A dependency check failed (deep only)", ref("Health")),
        },
      },
    },
    "/api/openapi": {
      get: {
        summary: "This document",
        responses: {
          "200": json("The OpenAPI document", { type: "object" }),
        },
      },
    },
    "/api/ledger/{seq}": {
      get: {
        summary: "A ledger",
        parameters: [
          {
            name: "seq",
            in: "path",
            required: true,
            description: "Ledger sequence number (uint32).",
            schema: { type: "integer", minimum: 0, maximum: 4294967295 },
          },
        ],
        responses: {
          "200": json("Ledger", ref("Ledger")),
          "400": errorBody("Invalid ledger sequence"),
          "404": errorBody("Ledger not found"),
          "429": tooMany,
          "502": errorBody("Ledger lookup unavailable"),
        },
      },
    },
    "/api/tx/{hash}": {
      get: {
        summary: "A transaction, with its decoded Soroban invocation",
        parameters: [
          idParam("hash", "Transaction hash (64 hex characters).", "^[0-9a-fA-F]{64}$"),
        ],
        responses: {
          "200": json("Transaction", ref("TransactionDetail")),
          "400": errorBody("Invalid transaction hash"),
          "404": errorBody("Transaction not found"),
          "429": tooMany,
          "502": errorBody("Transaction lookup unavailable"),
        },
      },
    },
    "/api/account/{id}": {
      get: {
        summary: "An account",
        parameters: [
          idParam("id", "Account address (G…, 56 characters).", "^G[A-Z2-7]{55}$"),
        ],
        responses: {
          "200": json("Account", ref("Account")),
          "400": errorBody("Invalid account ID"),
          "404": errorBody("Account not found"),
          "429": tooMany,
          "502": errorBody("Horizon request failed"),
        },
      },
    },
    "/api/contract/{id}": {
      get: {
        summary: "Contract details",
        parameters: [CONTRACT_ID],
        responses: {
          "200": json("Contract details", ref("ContractInfo")),
          "400": errorBody("Invalid contract ID"),
          "404": errorBody("Contract not found"),
          "429": tooMany,
          "502": errorBody("Contract lookup unavailable"),
        },
      },
    },
    "/api/contract/{id}/wasm": {
      get: {
        summary: "Parsed WASM ABI",
        parameters: [CONTRACT_ID],
        responses: {
          "200": json("Parsed WASM ABI", ref("ContractWasmInfo")),
          "400": errorBody("Invalid contract ID, or not a WASM contract"),
          "404": errorBody("Contract not found"),
          "429": tooMany,
          "502": errorBody("Contract or WASM unavailable"),
        },
      },
    },
    "/api/contract/{id}/events": {
      get: {
        summary: "Paged contract events",
        parameters: [CONTRACT_ID, ...pagingParams],
        responses: {
          "200": json("Paged events", ref("EventsPage")),
          "400": errorBody("Invalid contract ID or cursor"),
          "429": tooMany,
          "502": json("RPC unavailable", ref("EventsPage")),
        },
      },
    },
    "/api/contract/{id}/invocations": {
      get: {
        summary: "Paged invocation history",
        parameters: [CONTRACT_ID, ...pagingParams],
        responses: {
          "200": json("Paged invocations", ref("InvocationsPage")),
          "400": errorBody("Invalid contract ID or cursor"),
          "429": tooMany,
          "502": json("RPC unavailable", ref("InvocationsPage")),
        },
      },
    },
    "/api/contract/{id}/storage": {
      get: {
        summary: "One storage entry",
        parameters: [
          CONTRACT_ID,
          {
            name: "key",
            in: "query",
            required: true,
            description: "The storage key, written for the given `kind`.",
            schema: { type: "string" },
          },
          {
            name: "kind",
            in: "query",
            required: true,
            description: "Soroban spec type of the key, such as `symbol` or `u32`.",
            schema: { type: "string" },
          },
          {
            name: "durability",
            in: "query",
            required: false,
            description: "Defaults to persistent.",
            schema: { type: "string", enum: ["persistent", "temporary"] },
          },
        ],
        responses: {
          "200": json("Storage entry", ref("StorageEntry")),
          "400": errorBody("Invalid contract ID, key, kind or durability"),
          "404": errorBody("No entry found for that key"),
          "429": tooMany,
        },
      },
    },
    "/api/contract/{id}/storage/full": {
      get: {
        summary: "All indexed storage entries",
        parameters: [CONTRACT_ID],
        responses: {
          "200": json("Indexed storage", {
            type: "object",
            required: ["entries"],
            properties: {
              entries: { type: "array", items: ref("StorageEntry") },
            },
          }),
          "400": errorBody("Invalid contract ID"),
          "429": tooMany,
          "501": errorBody("Indexer required"),
        },
      },
    },
    "/api/contract/{id}/simulate": {
      post: {
        summary: "Simulate a contract call (same-origin only, not CORS-enabled)",
        parameters: [CONTRACT_ID],
        requestBody: {
          required: true,
          content: { "application/json": { schema: ref("SimulateRequest") } },
        },
        responses: {
          "200": json("Simulation result", ref("SimulationResult")),
          "400": json("Invalid request", ref("SimulationResult")),
          "413": errorBody("Request body too large"),
          "429": tooMany,
        },
      },
    },
  },
  components: {
    responses: {
      TooManyRequests: {
        description: "Rate limit exceeded. Retry after the number of seconds in `Retry-After`.",
        headers: {
          "Retry-After": {
            description: "Seconds until the rate limit window resets.",
            schema: { type: "integer", minimum: 0 },
          },
        },
        content: { "application/json": { schema: ref("Error") } },
      },
    },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string" } },
      },
      Health: {
        type: "object",
        required: ["status"],
        properties: {
          status: { type: "string", enum: ["ok", "error"] },
          failed: { type: "array", items: { type: "string" } },
          dependencies: {
            type: "object",
            additionalProperties: { type: "string" },
          },
        },
      },
      Ledger: {
        type: "object",
        required: ["sequence", "hash", "closedAt"],
        properties: {
          sequence: { type: "integer" },
          hash: { type: "string" },
          closedAt: { type: "string", format: "date-time" },
          transactionCount: { type: "integer" },
          operationCount: { type: "integer" },
          baseFee: { type: "integer" },
          successfulTransactionCount: { type: "integer" },
          failedTransactionCount: { type: "integer" },
          protocolVersion: { type: "integer" },
          maxTxSetSize: { type: "integer" },
          txSetOperationCount: { type: "integer" },
        },
      },
      Transaction: {
        type: "object",
        required: ["hash", "ledger", "createdAt", "sourceAccount", "successful"],
        properties: {
          hash: { type: "string" },
          ledger: { type: "integer" },
          createdAt: { type: "string", format: "date-time" },
          sourceAccount: { type: "string" },
          fee: { type: "integer", description: "Fee charged, in stroops." },
          operationCount: { type: "integer" },
          successful: { type: "boolean" },
          memo: { type: "string" },
          memoType: { type: "string" },
          feeAccount: { type: "string" },
          feeBumpTransaction: {
            type: "object",
            properties: { hash: { type: "string" } },
          },
          innerTransaction: {
            type: "object",
            properties: {
              hash: { type: "string" },
              sourceAccount: { type: "string" },
              feeCharged: { type: "integer" },
            },
          },
          envelopeXdr: { type: "string" },
          resultXdr: { type: "string" },
          pagingToken: { type: "string" },
        },
      },
      TransactionDetail: {
        description:
          "A transaction plus fields decoded from its envelope. They are null when the envelope can't be decoded or the transaction has no invocation.",
        allOf: [
          ref("Transaction"),
          {
            type: "object",
            properties: {
              invocation: { type: "object", nullable: true },
              resources: { type: "object", nullable: true },
              returnValue: nullableString,
            },
          },
        ],
      },
      Balance: {
        type: "object",
        required: ["assetType", "balance"],
        properties: {
          assetType: { type: "string" },
          assetCode: { type: "string" },
          assetIssuer: { type: "string" },
          liquidityPoolId: { type: "string" },
          balance: { type: "string" },
          limit: { type: "string" },
          isAuthorized: { type: "boolean" },
          liabilities: {
            type: "object",
            properties: {
              buying: { type: "string" },
              selling: { type: "string" },
            },
          },
        },
      },
      Signer: {
        type: "object",
        required: ["key", "weight"],
        properties: {
          key: { type: "string" },
          weight: { type: "integer" },
          type: {
            type: "string",
            description: "`ed25519_public_key`, `preauth_tx` or `sha256_hash`.",
          },
        },
      },
      Account: {
        type: "object",
        required: ["id", "sequence", "balances"],
        properties: {
          id: { type: "string" },
          sequence: { type: "string" },
          subentryCount: { type: "integer" },
          lastModifiedLedger: { type: "integer" },
          thresholds: {
            type: "object",
            properties: {
              low: { type: "integer" },
              med: { type: "integer" },
              high: { type: "integer" },
            },
          },
          flags: {
            type: "object",
            properties: {
              authRequired: { type: "boolean" },
              authRevocable: { type: "boolean" },
              authImmutable: { type: "boolean" },
              authClawbackEnabled: { type: "boolean" },
            },
          },
          balances: { type: "array", items: ref("Balance") },
          signerCount: { type: "integer" },
          signers: { type: "array", items: ref("Signer") },
          homeDomain: { type: "string" },
          sponsor: { type: "string" },
          numSponsoring: { type: "integer" },
          numSponsored: { type: "integer" },
        },
      },
      StorageEntry: {
        type: "object",
        required: ["key", "value", "durability"],
        properties: {
          key: { type: "string" },
          value: { type: "string" },
          durability: {
            type: "string",
            enum: ["persistent", "temporary", "instance"],
          },
          valueType: { type: "string" },
          liveUntilLedgerSeq: { type: "integer" },
          state: { type: "string", enum: ["live", "expired", "archived"] },
        },
      },
      ContractInfo: {
        type: "object",
        required: ["executable", "instanceStorage"],
        properties: {
          executable: { type: "string", enum: ["wasm", "stellar_asset"] },
          wasmHash: { type: "string" },
          liveUntilLedgerSeq: { type: "integer" },
          lastModifiedLedgerSeq: { type: "integer" },
          instanceStorage: { type: "array", items: ref("StorageEntry") },
          assetDetails: {
            type: "object",
            properties: {
              name: { type: "string" },
              symbol: { type: "string" },
              decimals: { type: "integer" },
            },
          },
          creator: { type: "string" },
          deploymentLedger: { type: "integer" },
          historyGaps: {
            type: "array",
            description: "Ledger ranges the indexer skipped.",
            items: {
              type: "object",
              properties: {
                fromLedger: { type: "integer" },
                toLedger: { type: "integer" },
                reason: { type: "string" },
                createdAt: { type: "string", format: "date-time" },
              },
            },
          },
        },
      },
      ContractWasmInfo: {
        type: "object",
        required: ["size", "functions", "events", "types"],
        properties: {
          size: { type: "integer", description: "WASM size in bytes." },
          functions: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "inputs", "outputs"],
              properties: {
                name: { type: "string" },
                inputs: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string" },
                      type: { type: "string" },
                    },
                  },
                },
                outputs: { type: "array", items: { type: "string" } },
                doc: { type: "string" },
              },
            },
          },
          events: { type: "array", items: { type: "object" } },
          types: { type: "array", items: { type: "object" } },
        },
      },
      ContractEvent: {
        type: "object",
        required: ["id", "contractId", "type", "topic", "value", "txHash", "ledger", "timestamp"],
        properties: {
          id: { type: "string" },
          contractId: { type: "string" },
          type: { type: "string" },
          topic: { type: "array", items: { type: "string" } },
          value: { type: "string" },
          topicTypes: { type: "array", items: { type: "string" } },
          valueType: { type: "string" },
          txHash: { type: "string" },
          ledger: { type: "integer" },
          timestamp: { type: "string", format: "date-time" },
        },
      },
      EventsPage: {
        type: "object",
        required: ["events", "nextCursor", "error"],
        properties: {
          events: { type: "array", items: ref("ContractEvent") },
          nextCursor: nullableString,
          error: nullableString,
        },
      },
      InvocationHistoryItem: {
        type: "object",
        required: ["txHash", "ledger", "timestamp", "successful"],
        properties: {
          txHash: { type: "string" },
          ledger: { type: "integer" },
          timestamp: { type: "string", format: "date-time" },
          functionName: { type: "string" },
          args: { type: "array", items: { type: "string" } },
          successful: { type: "boolean" },
        },
      },
      InvocationsPage: {
        type: "object",
        required: ["invocations", "nextCursor", "error"],
        properties: {
          invocations: { type: "array", items: ref("InvocationHistoryItem") },
          nextCursor: nullableString,
          error: nullableString,
        },
      },
      SimulateRequest: {
        type: "object",
        required: ["functionName"],
        properties: {
          functionName: { type: "string" },
          args: {
            type: "array",
            items: {
              type: "object",
              required: ["value"],
              properties: {
                value: { type: "string" },
                type: {
                  type: "string",
                  description: "Optional; taken from the contract's spec when left out.",
                },
              },
            },
          },
          types: {
            type: "array",
            description: "Optional contract type definitions for structured arguments.",
            items: { type: "object" },
          },
        },
      },
      AuthorizedInvocationNode: {
        type: "object",
        required: ["label", "subInvocations"],
        properties: {
          label: { type: "string" },
          subInvocations: {
            type: "array",
            items: ref("AuthorizedInvocationNode"),
          },
        },
      },
      AuthorizationEntry: {
        type: "object",
        required: ["credentials", "root"],
        properties: {
          credentials: { type: "object" },
          root: ref("AuthorizedInvocationNode"),
        },
      },
      SimulationResult: {
        type: "object",
        required: ["success"],
        properties: {
          success: { type: "boolean" },
          returnValue: { type: "string" },
          error: { type: "string" },
          resourceFeeStroops: { type: "string" },
          instructions: { type: "integer" },
          auth: { type: "array", items: ref("AuthorizationEntry") },
          events: { type: "array", items: ref("ContractEvent") },
          footprint: {
            type: "object",
            properties: {
              readOnly: { type: "array", items: { type: "string" } },
              readWrite: { type: "array", items: { type: "string" } },
              readBytes: { type: "integer" },
              writeBytes: { type: "integer" },
            },
          },
          needsRestore: {
            type: "object",
            properties: { minResourceFeeStroops: { type: "string" } },
          },
        },
      },
    },
  },
} as const;
