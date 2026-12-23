/**
 * Tests for GET /api/contract/[id]/storage/full — pages through a contract's
 * full storage with a keyset cursor, so a listing larger than one page is
 * reachable page by page.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/soroban", () => ({
  getFullStorageEntriesPage: vi.fn(),
}));
vi.mock("@/lib/indexed-db", () => ({
  isIndexerConfigured: vi.fn(() => true),
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimitRequest: vi.fn(() => null),
}));

import { GET } from "./route";
import { getFullStorageEntriesPage } from "@/lib/soroban";
import { isIndexerConfigured } from "@/lib/indexed-db";
import { decodeStorageCursor, encodeStorageCursor, type StorageCursor } from "@/lib/storage-cursor";
import type { StorageEntry } from "@/types";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const params = { params: { id: CONTRACT_ID } };

// Five keys across two durabilities, in the (durability, key) order the indexer returns them.
const ALL_ENTRIES: StorageEntry[] = [
  { key: "admin", value: "GA", durability: "instance" },
  { key: "balance:a", value: "1", durability: "persistent" },
  { key: "balance:b", value: "2", durability: "persistent" },
  { key: "balance:c", value: "3", durability: "persistent" },
  { key: "session", value: "7", durability: "temporary" },
];

/** Stands in for the indexer's keyset query: entries strictly after the cursor, one page at a time. */
function fakeKeysetPage(
  _contractId: string,
  { limit, cursor }: { limit: number; cursor?: StorageCursor }
) {
  const after = cursor
    ? ALL_ENTRIES.findIndex((e) => e.durability === cursor.durability && e.key === cursor.keyDisplay) + 1
    : 0;
  const rest = ALL_ENTRIES.slice(after);
  const entries = rest.slice(0, limit);
  const last = entries[entries.length - 1];
  return Promise.resolve({
    entries,
    nextCursor:
      rest.length > limit && last ? encodeStorageCursor({ durability: last.durability!, keyDisplay: last.key }) : null,
  });
}

function makeRequest(query = ""): Request {
  return new Request(`http://localhost/api/contract/${CONTRACT_ID}/storage/full${query ? `?${query}` : ""}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isIndexerConfigured).mockReturnValue(true);
  vi.mocked(getFullStorageEntriesPage).mockImplementation(fakeKeysetPage);
});

describe("GET /api/contract/[id]/storage/full", () => {
  it("pages through more entries than one page holds, following nextCursor until it is null", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let requests = 0;

    do {
      const query = `limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await GET(makeRequest(query), params);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { entries: StorageEntry[]; nextCursor: string | null };
      expect(body.entries.length).toBeLessThanOrEqual(2);
      seen.push(...body.entries.map((e) => `${e.durability}:${e.key}`));
      cursor = body.nextCursor;
      requests++;
    } while (cursor !== null && requests < 10);

    expect(requests).toBe(3);
    expect(seen).toEqual(ALL_ENTRIES.map((e) => `${e.durability}:${e.key}`));
    expect(new Set(seen).size).toBe(ALL_ENTRIES.length);
  });

  it("returns nextCursor as null when everything fits on the first page", async () => {
    const res = await GET(makeRequest("limit=100"), params);
    expect(await res.json()).toMatchObject({ nextCursor: null });
  });

  it("passes a decoded cursor and the clamped limit through to the data layer", async () => {
    const cursor = encodeStorageCursor({ durability: "persistent", keyDisplay: "balance:a" });
    await GET(makeRequest(`limit=100000&cursor=${encodeURIComponent(cursor)}`), params);
    expect(getFullStorageEntriesPage).toHaveBeenCalledWith(CONTRACT_ID, {
      limit: 100,
      cursor: { durability: "persistent", keyDisplay: "balance:a" },
    });
  });

  it("rejects a cursor it did not produce", async () => {
    const res = await GET(makeRequest("cursor=not-a-cursor"), params);
    expect(res.status).toBe(400);
    expect(getFullStorageEntriesPage).not.toHaveBeenCalled();
  });

  it("reports 501 when no indexer is configured", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(false);
    const res = await GET(makeRequest(), params);
    expect(res.status).toBe(501);
    expect(getFullStorageEntriesPage).not.toHaveBeenCalled();
  });

  it("round-trips a cursor through encode and decode", () => {
    const cursor = { durability: "temporary", keyDisplay: 'Note, "x"' };
    expect(decodeStorageCursor(encodeStorageCursor(cursor))).toEqual(cursor);
  });
});
