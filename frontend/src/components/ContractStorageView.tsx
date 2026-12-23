import EmptyState from "./EmptyState";
import ExpandableValue from "./ExpandableValue";
import FullStorageTable from "./FullStorageTable";
import SectionHeader from "./SectionHeader";
import StorageLookup from "./StorageLookup";
import type { ContractTypeDef, StorageEntry } from "@/types";

export const STORAGE_DURABILITIES = ["persistent", "temporary", "instance"];

export interface StorageFilter {
  /** Durabilities to keep; empty keeps all. */
  durability?: string[];
  /** Case-insensitive substring of the key; empty keeps all. */
  query?: string;
}

export function filterStorageEntries(
  entries: StorageEntry[],
  { durability = [], query = "" }: StorageFilter
): StorageEntry[] {
  const wanted = durability.filter((d) => STORAGE_DURABILITIES.includes(d));
  const needle = query.trim().toLowerCase();
  return entries.filter(
    (e) =>
      (wanted.length === 0 || wanted.includes(e.durability)) &&
      (needle === "" || e.key.toLowerCase().includes(needle))
  );
}

interface Props extends StorageFilter {
  contractId: string;
  instanceStorage: StorageEntry[];
  /** The first page of full indexed storage, present when an indexer is configured. */
  fullStorage?: { entries: StorageEntry[]; nextCursor: string | null };
  types?: ContractTypeDef[];
}

export default function ContractStorageView({
  contractId,
  instanceStorage,
  fullStorage,
  types,
  durability = [],
  query = "",
}: Props) {
  const hasFullStorage = fullStorage !== undefined && fullStorage.length > 0;
  const filtering = durability.length > 0 || query.trim() !== "";
  const visible = hasFullStorage
    ? filterStorageEntries(fullStorage!, { durability, query })
    : [];

  return (
    <div>
      {hasFullStorage ? (
        <div>
          <p className="text-xs text-prism-muted mb-2">
            Full storage indexed since the indexer started —{" "}
            {fullStorage!.length} keys observed (persistent/temporary/instance).
            Not full chain history, just everything touched since launch. State
            compares each key&apos;s TTL with the latest ledger: an expired
            temporary key is deleted, while an archived persistent key can still
            be restored.
          </p>
          {/* A plain GET form, so the filter lives in the URL and works without JS. */}
          <form
            method="get"
            className="flex flex-wrap items-center gap-3 mb-3 text-xs font-mono"
          >
            {STORAGE_DURABILITIES.map((d) => (
              <label key={d} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  name="durability"
                  value={d}
                  defaultChecked={durability.includes(d)}
                />
                {d}
              </label>
            ))}
            <input
              type="search"
              name="key"
              defaultValue={query}
              placeholder="Filter by key…"
              spellCheck={false}
              className="bg-prism-bg border border-prism-border rounded-lg px-3 py-1.5 outline-none focus:border-prism-accent"
            />
            <button
              type="submit"
              className="bg-prism-accent text-prism-on-accent px-3 py-1.5 rounded-lg font-medium hover:opacity-90 transition"
            >
              Apply
            </button>
            {filtering && (
              <a href="?" className="text-prism-accent hover:underline">
                Clear
              </a>
            )}
          </form>
          {filtering && (
            <p className="text-xs text-prism-muted mb-2">
              Showing {visible.length} of {fullStorage!.length}
            </p>
          )}
          <div className="rounded-xl border border-prism-border overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-prism-surface border-b border-prism-border">
                <tr>
                  <th className="text-left px-4 py-3 text-prism-muted font-medium">
                    Durability
                  </th>
                  <th className="text-left px-4 py-3 text-prism-muted font-medium">
                    Key
                  </th>
                  <th className="text-left px-4 py-3 text-prism-muted font-medium">
                    State
                  </th>
                  <th className="text-left px-4 py-3 text-prism-muted font-medium">
                    Value
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((e, i) => (
                  <tr
                    key={i}
                    className="border-b border-prism-border last:border-0"
                  >
                    <td className="px-4 py-3 font-mono text-xs text-prism-accent">
                      {e.durability}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{e.key}</td>
                    <td
                      className={`px-4 py-3 font-mono text-xs ${
                        e.state === "expired"
                          ? "text-prism-red"
                          : e.state === "archived"
                            ? "text-prism-accent"
                            : "text-prism-muted"
                      }`}
                    >
                      {storageStateLabel(e.state ?? "live")}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-prism-muted">
                      <ExpandableValue value={e.value} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : instanceStorage.length === 0 ? (
        <EmptyState>
          No instance storage entries found for this contract.
        </EmptyState>
      ) : (
        <>
          <SectionHeader title="Storage" count={instanceStorage.length} />
          {instanceStorage.length === 0 ? (
            <EmptyState>
              No instance storage entries found for this contract.
            </EmptyState>
          ) : (
            <div className="rounded-xl border border-prism-border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-prism-surface border-b border-prism-border">
                  <tr>
                    <th className="text-left px-4 py-3 text-prism-muted font-medium">
                      Key
                    </th>
                    <th className="text-left px-4 py-3 text-prism-muted font-medium">
                      Value
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {instanceStorage.map((e, i) => (
                    <tr key={i} className="border-b border-prism-border last:border-0">
                      <td className="px-4 py-3 font-mono text-xs">{e.key}</td>
                      <td className="px-4 py-3 font-mono text-xs text-prism-muted">
                        <ExpandableValue value={e.value} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <StorageLookup contractId={contractId} types={types} />
    </div>
  );
}
