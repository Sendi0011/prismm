import Link from "next/link";
import type { IndexedWasmSibling } from "@/lib/indexed-db";

interface Props {
  contracts: IndexedWasmSibling[];
  total: number;
}

/** Other contracts deployed from the same uploaded WASM, as indexed since launch. */
export default function ContractsSharingWasm({ contracts, total }: Props) {
  if (total === 0) return null;
  return (
    <section>
      <h2 className="text-lg font-semibold mb-3">
        {total} other {total === 1 ? "contract uses" : "contracts use"} this WASM
      </h2>
      <ul className="rounded-xl border border-prism-border divide-y divide-prism-border">
        {contracts.map((c) => (
          <li key={c.contractId} className="px-4 py-3 text-sm">
            <Link href={`/contract/${c.contractId}`} className="font-mono break-all text-prism-accent hover:underline">
              {c.contractId}
            </Link>
          </li>
        ))}
      </ul>
      {total > contracts.length && (
        <p className="text-xs text-prism-muted mt-2">Showing the {contracts.length} most recent.</p>
      )}
    </section>
  );
}
