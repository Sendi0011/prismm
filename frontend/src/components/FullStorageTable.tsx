"use client";

import { useState } from "react";
import ExpandableValue from "./ExpandableValue";
import SectionHeader from "./SectionHeader";
import { appendUnique } from "@/lib/list-pagination";
import { STORAGE_PAGE_SIZE } from "@/lib/contract-lists";
import { storageStateLabel } from "@/lib/storage-state";
import type { StorageEntry } from "@/types";

interface Props {
  contractId: string;
  initialEntries: StorageEntry[];
  initialNextCursor: string | null;
}

/** Full indexed storage, loaded a page at a time with "Load more". */
export default function FullStorageTable({ contractId, initialEntries, initialNextCursor }: Props) {
  const [entries, setEntries] = useState(initialEntries);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/contract/${contractId}/storage/full?cursor=${encodeURIComponent(nextCursor)}`
      );
      if (!res.ok) throw new Error("The storage API could not be reached.");
      const data = await res.json();
      setEntries((prev) =>
        appendUnique(prev, data.entries as StorageEntry[], (e) => `${e.durability}\u0000${e.key}`)
      );
      setNextCursor(data.nextCursor ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load more storage.");
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div>
      <SectionHeader
        title="Storage"
        count={entries.length}
        cap={nextCursor !== null ? STORAGE_PAGE_SIZE : undefined}
      />
      <p className="text-xs text-prism-muted mb-2">
        Full storage indexed since the indexer started, listed by durability and key. Not full chain history,
        just everything touched since launch. State compares each key&apos;s TTL with the latest ledger: an
        expired temporary key is deleted, while an archived persistent key can still be restored.
      </p>
      <div className="rounded-xl border border-prism-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-prism-surface border-b border-prism-border">
            <tr>
              <th className="text-left px-4 py-3 text-prism-muted font-medium">Durability</th>
              <th className="text-left px-4 py-3 text-prism-muted font-medium">Key</th>
              <th className="text-left px-4 py-3 text-prism-muted font-medium">State</th>
              <th className="text-left px-4 py-3 text-prism-muted font-medium">Value</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={`${e.durability}\u0000${e.key}`} className="border-b border-prism-border last:border-0">
                <td className="px-4 py-3 font-mono text-xs text-prism-accent">{e.durability}</td>
                <td className="px-4 py-3 font-mono text-xs">{e.key}</td>
                <td className={`px-4 py-3 font-mono text-xs ${
                  e.state === "expired"
                    ? "text-prism-red"
                    : e.state === "archived"
                    ? "text-prism-accent"
                    : "text-prism-muted"
                }`}>
                  {storageStateLabel(e.state ?? "live")}
                </td>
                <td className="px-4 py-3 font-mono text-xs text-prism-muted"><ExpandableValue value={e.value} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {nextCursor && (
        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="border border-prism-border px-4 py-2 rounded-lg text-xs font-medium text-prism-muted hover:text-prism-strong transition disabled:opacity-50"
          >
            {loadingMore ? "Loading more…" : "Load more"}
          </button>
          {error && <span className="text-xs text-prism-red">{error}</span>}
        </div>
      )}
    </div>
  );
}
