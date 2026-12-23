import { afterEach, describe, expect, it, vi } from "vitest";
import { nativeToScVal, rpc, StrKey } from "@stellar/stellar-sdk";

vi.mock("./indexed-db", () => ({
  isIndexerConfigured: vi.fn(),
  getIndexedEvents: vi.fn(),
  getIndexedContract: vi.fn().mockResolvedValue(null),
  getIndexedInvocationReturnValue: vi.fn().mockResolvedValue(null),
  getIndexedInvocations: vi.fn(),
  getIndexedStorageEntries: vi.fn(),
  getIndexedStorageEntriesPage: vi.fn(),
}));

import {
  _clearRpcHealthCacheForTesting,
  getContractEventsPage,
  getContractInfo,
  getFullStorageEntriesPage,
  getInvocationReturnValue,
  lookupStorageEntry,
  simulateInvocation,
} from "./soroban";
import {
  getIndexedContract,
  getIndexedEvents,
  getIndexedInvocationReturnValue,
  getIndexedInvocations,
  getIndexedStorageEntries,
  getIndexedStorageEntriesPage,
  isIndexerConfigured,
} from "./indexed-db";

afterEach(() => {
  _clearRpcHealthCacheForTesting();
  vi.restoreAllMocks();
  vi.mocked(isIndexerConfigured).mockReset();
  vi.mocked(getIndexedEvents).mockReset();
  vi.mocked(getIndexedInvocations).mockReset();
  vi.mocked(getIndexedStorageEntries).mockReset();
  vi.mocked(getIndexedStorageEntriesPage).mockReset();
  vi.clearAllMocks();
});

function rpcEvent(txHash = "tx-1") {
  return {
    id: `event-${txHash}`,
    type: "contract",
    topic: [nativeToScVal("updated", { type: "symbol" })],
    value: nativeToScVal("hello", { type: "string" }),
    txHash,
    ledger: 100,
    ledgerClosedAt: "2026-01-01T00:00:00Z",
  };
}

function mockRpcHealth(oldestLedger: number) {
  return vi.spyOn(rpc.Server.prototype, "getHealth").mockResolvedValue({
    latestLedger: oldestLedger + 100,
    ledgerRetentionWindow: 100,
    oldestLedger,
    status: "healthy",
  } as never);
}

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 1));

describe("getContractInfo", () => {
  function instanceEntry() {
    return {
      val: {
        contractData: () => ({
          val: () => ({
            instance: () => ({
              executable: () => ({
                switch: () => ({ name: "contractExecutableWasm" }),
                wasmHash: () => Buffer.alloc(32, 1),
              }),
              storage: () => [],
            }),
          }),
        }),
      },
      liveUntilLedgerSeq: 200,
      lastModifiedLedgerSeq: 90,
    };
  }

  it("reads and formats contract instance data through RPC", async () => {
    const getLedgerEntries = vi
      .spyOn(rpc.Server.prototype, "getLedgerEntries")
      .mockResolvedValue({
        entries: [instanceEntry()],
        latestLedger: 100,
      } as never);

    const result = await getContractInfo(CONTRACT_ID);
    expect(result).toMatchObject({
      status: "found",
      info: {
        executable: "wasm",
        wasmHash: "01".repeat(32),
        liveUntilLedgerSeq: 200,
        lastModifiedLedgerSeq: 90,
        instanceStorage: [],
      },
    });
    expect(getLedgerEntries).toHaveBeenCalledOnce();
  });

  it("reports missing separately from an RPC failure", async () => {
    vi.spyOn(rpc.Server.prototype, "getLedgerEntries").mockResolvedValue({
      entries: [],
      latestLedger: 100,
    } as never);
    await expect(getContractInfo(CONTRACT_ID)).resolves.toEqual({
      status: "missing",
    });

    vi.mocked(rpc.Server.prototype.getLedgerEntries).mockRejectedValue(
      new Error("RPC down")
    );
    await expect(getContractInfo(CONTRACT_ID)).resolves.toEqual({
      status: "unavailable",
    });
  });

  it("includes indexed deployment information", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(true);
    vi.mocked(getIndexedContract).mockResolvedValue({
      creator: "GCREATOR",
      deploymentLedger: 88,
    });
    vi.spyOn(rpc.Server.prototype, "getLedgerEntries").mockResolvedValue({
      entries: [instanceEntry()],
      latestLedger: 100,
    } as never);

    await expect(getContractInfo(CONTRACT_ID)).resolves.toMatchObject({
      status: "found",
      info: {
        creator: "GCREATOR",
        deploymentLedger: 88,
      },
    });
  });
});

describe("storage TTL state", () => {
  const indexedEntry = (
    overrides: Partial<{
      keyDisplay: string;
      valueDisplay: string;
      durability: string;
      ledger: number;
      liveUntilLedger: number | null;
    }> = {}
  ) => ({
    keyDisplay: "session",
    valueDisplay: "7",
    durability: "temporary",
    ledger: 80,
    liveUntilLedger: 90,
    ...overrides,
  });

  it("labels indexed entries by TTL against the latest ledger", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(true);
    vi.mocked(getIndexedStorageEntriesPage).mockResolvedValue({ nextCursor: null, entries: [
      indexedEntry(),
      indexedEntry({
        keyDisplay: "counter",
        durability: "persistent",
        valueDisplay: "3",
        liveUntilLedger: 200,
      }),
    ] });
    vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({
      sequence: 100,
    } as never);

    await expect(getFullStorageEntriesPage("contract-id", { limit: 50 })).resolves.toMatchObject({ entries: [
      {
        key: "session",
        value: "7",
        durability: "temporary",
        liveUntilLedgerSeq: 90,
        state: "expired",
      },
      {
        key: "counter",
        value: "3",
        durability: "persistent",
        liveUntilLedgerSeq: 200,
        state: "live",
      },
    ] });
  });

  it("labels an archived persistent entry as restorable", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(true);
    vi.mocked(getIndexedStorageEntriesPage).mockResolvedValue({ nextCursor: null, entries: [
      indexedEntry({ durability: "persistent", liveUntilLedger: 50 }),
    ] });
    vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({
      sequence: 100,
    } as never);

    await expect(getFullStorageEntriesPage("contract-id", { limit: 50 })).resolves.toMatchObject({ entries: [
      {
        key: "session",
        value: "7",
        durability: "persistent",
        liveUntilLedgerSeq: 50,
        state: "archived",
      },
    ] });
  });

  it("labels a live RPC lookup with its TTL", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(false);
    vi.spyOn(rpc.Server.prototype, "getContractData").mockResolvedValue({
      val: {
        contractData: () => ({ val: () => nativeToScVal(7, { type: "u32" }) }),
      },
      liveUntilLedgerSeq: 200,
    } as never);
    vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({
      sequence: 100,
    } as never);

    await expect(
      lookupStorageEntry(
        "contract-id",
        nativeToScVal("session", { type: "symbol" }),
        "temporary"
      )
    ).resolves.toMatchObject({
      key: "session",
      liveUntilLedgerSeq: 200,
      state: "live",
    });
  });

  it("reports an evicted temporary key as expired instead of missing", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(true);
    vi.spyOn(rpc.Server.prototype, "getContractData").mockRejectedValue(
      new Error("not found")
    );
    vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({
      sequence: 100,
    } as never);
    vi.mocked(getIndexedStorageEntries).mockResolvedValue([indexedEntry()]);

    await expect(
      lookupStorageEntry(
        "contract-id",
        nativeToScVal("session", { type: "symbol" }),
        "temporary"
      )
    ).resolves.toMatchObject({
      key: "session",
      liveUntilLedgerSeq: 90,
      state: "expired",
    });
  });
});

describe("getInvocationReturnValue", () => {
  it("uses the persisted return value without querying pruned RPC history", async () => {
    vi.mocked(getIndexedInvocationReturnValue).mockResolvedValue(
      "stored result"
    );
    const getTransaction = vi.spyOn(rpc.Server.prototype, "getTransaction");

    await expect(getInvocationReturnValue("tx-hash")).resolves.toBe(
      "stored result"
    );
    expect(getTransaction).not.toHaveBeenCalled();
  });
});

describe("simulateInvocation", () => {
  it("reports an RPC failure as an unsuccessful simulation", async () => {
    const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockRejectedValue(
      new Error("RPC unavailable")
    );

    await expect(simulateInvocation(contractId, "hello", [])).resolves.toEqual({
      success: false,
      error: "RPC unavailable",
    });
    expect(rpc.Server.prototype.simulateTransaction).toHaveBeenCalledOnce();
  });
});
