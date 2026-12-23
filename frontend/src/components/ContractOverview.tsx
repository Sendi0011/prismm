import Link from "next/link";
import type { ContractInfo, ContractWasmInfo } from "@/types";
import type { IndexedWasmUpgrade } from "@/lib/indexed-db";
import { formatNumber, formatXlmAmount } from "@/lib/format";
import { storageStateLabel } from "@/lib/storage-state";
import DetailRow from "@/components/DetailRow";
import ErrorState from "@/components/ErrorState";

interface Props {
  info: ContractInfo | null;
  wasm: ContractWasmInfo | null;
  lookupUnavailable?: boolean;
  contractId?: string;
  wasmUpgrades?: IndexedWasmUpgrade[];
  /** XLM the contract holds, in stroops; null when it holds none. Omitted = not shown. */
  xlmBalance?: bigint | null;
}

export default function ContractOverview({
  info,
  wasm,
  lookupUnavailable = false,
  contractId,
  wasmUpgrades = [],
  xlmBalance,
}: Props) {
  if (!info) {
    return (
      <ErrorState>
        {lookupUnavailable
          ? "Couldn't load this contract — the RPC endpoint may be unreachable. Try again later."
          : "Contract not found — double-check the contract ID."}
      </ErrorState>
    );
  }

  // A SAC's name is "CODE:ISSUER" for issued assets, and just "native" for XLM.
  const assetName = info.assetDetails?.name;
  const assetIssuer = assetName?.includes(":")
    ? assetName.slice(assetName.indexOf(":") + 1)
    : undefined;

  return (
    <div className="rounded-xl border border-prism-border bg-prism-surface p-6 space-y-4">
      <DetailRow
        label="Executable"
        value={
          info.executable === "wasm"
            ? "WASM contract"
            : "Stellar Asset Contract"
        }
      />
      {info.assetDetails && (
        <>
          {info.assetDetails.name && (
            <DetailRow label="Name" value={info.assetDetails.name} />
          )}
          {info.assetDetails.symbol && (
            <DetailRow label="Symbol" value={info.assetDetails.symbol} />
          )}
          {info.assetDetails.decimals !== undefined && (
            <DetailRow
              label="Decimals"
              value={String(info.assetDetails.decimals)}
            />
          )}
          {assetIssuer && (
            <DetailRow
              label="Issuer"
              value={assetIssuer}
              mono
              link={`/account/${assetIssuer}`}
            />
          )}
        </>
      )}
      {xlmBalance !== undefined && (
        <DetailRow
          label="XLM Balance"
          value={xlmBalance === null ? "None" : formatXlmAmount(xlmBalance)}
        />
      )}
      {info.wasmHash && (
        <DetailRow label="WASM Hash" value={info.wasmHash} mono />
      )}
      {wasm && (
        <DetailRow
          label="WASM Size"
          value={`${formatNumber(wasm.size)} bytes`}
        />
      )}
      {contractId && info.executable === "wasm" && (
        <div className="flex justify-between border-b border-prism-border pb-3 last:border-0 last:pb-0 gap-4">
          <span className="text-prism-muted text-sm shrink-0">WASM Binary</span>
          <a
            href={`/api/contract/${contractId}/wasm?format=wasm`}
            download
            className="text-sm text-right text-prism-accent hover:underline"
          >
            Download .wasm
          </a>
        </div>
      )}
      {info.liveUntilLedgerSeq !== undefined && (
        <DetailRow
          label="Instance Live Until Ledger"
          value={`#${formatNumber(info.liveUntilLedgerSeq)}${
            info.instanceState
              ? ` · ${storageStateLabel(info.instanceState)}`
              : ""
          }`}
        />
      )}
      {info.codeLiveUntilLedgerSeq !== undefined && (
        <DetailRow
          label="Code Live Until Ledger"
          value={`#${formatNumber(info.codeLiveUntilLedgerSeq)}${
            info.codeState ? ` · ${storageStateLabel(info.codeState)}` : ""
          }`}
        />
      )}
      {info.lastModifiedLedgerSeq !== undefined && (
        <DetailRow
          label="Last Modified Ledger"
          value={`#${formatNumber(info.lastModifiedLedgerSeq)}`}
        />
      )}
      {info.creator && (
        <DetailRow
          label="Creator"
          value={info.creator}
          mono
          link={`/account/${info.creator}`}
        />
      )}
      {info.deploymentLedger !== undefined && (
        <DetailRow
          label="Deployment Ledger"
          value={`#${formatNumber(info.deploymentLedger)}`}
          link={`/ledger/${info.deploymentLedger}`}
        />
      )}

      {wasmUpgrades.length > 0 && (
        <div className="pt-2">
          <p className="text-prism-muted text-sm mb-2">
            WASM history ({wasmUpgrades.length})
          </p>
          <div className="rounded-lg border border-prism-border overflow-x-auto">
            <table className="w-full text-xs">
              <tbody>
                {wasmUpgrades.map((u, i) => (
                  <tr
                    key={`${u.ledger}-${u.txHash}`}
                    className="border-b border-prism-border last:border-0"
                  >
                    <td className="px-3 py-2 text-prism-muted whitespace-nowrap align-top">
                      {i === 0 ? "Deployed" : "Upgraded"}
                    </td>
                    <td className="px-3 py-2 font-mono text-prism-muted break-all">
                      {u.wasmHash}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <Link
                        href={`/ledger/${u.ledger}`}
                        className="text-prism-accent hover:underline"
                      >
                        #{formatNumber(u.ledger)}
                      </Link>
                    </td>
                    <td className="px-3 py-2 font-mono">
                      <Link
                        href={`/tx/${u.txHash}`}
                        className="text-prism-accent hover:underline"
                      >
                        {u.txHash.slice(0, 10)}…
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {wasm && wasm.functions.length > 0 && (
        <div className="mt-4 pt-4 border-t border-prism-border">
          <p className="text-prism-muted text-sm mb-2">
            Functions ({wasm.functions.length})
          </p>
          <div className="rounded-lg border border-prism-border overflow-x-auto">
            <table className="w-full text-xs">
              <tbody>
                {wasm.functions.map((fn) => (
                  <tr
                    key={fn.name}
                    className="border-b border-prism-border last:border-0"
                  >
                    <td className="px-3 py-2 font-mono text-prism-accent whitespace-nowrap align-top">
                      {fn.name}
                    </td>
                    <td className="px-3 py-2 font-mono text-prism-muted">
                      ({fn.inputs.map((i) => `${i.name}: ${i.type}`).join(", ")}
                      )
                      {fn.outputs.length > 0 && (
                        <> &rarr; {fn.outputs.join(", ")}</>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {wasm && wasm.events.length > 0 && (
        <div className="mt-4 pt-4 border-t border-prism-border">
          <p className="text-prism-muted text-sm mb-2">
            Events ({wasm.events.length})
          </p>
          <div className="rounded-lg border border-prism-border overflow-x-auto">
            <table className="w-full text-xs">
              <tbody>
                {wasm.events.map((event) => {
                  const topics = [
                    ...event.prefixTopics.map((t) => `"${t}"`),
                    ...event.params
                      .filter((p) => p.location === "topic")
                      .map((p) => `${p.name}: ${p.type}`),
                  ];
                  const data = event.params
                    .filter((p) => p.location === "data")
                    .map((p) => `${p.name}: ${p.type}`);

                  return (
                    <tr
                      key={event.name}
                      className="border-b border-prism-border last:border-0"
                    >
                      <td
                        className="px-3 py-2 font-mono text-prism-green whitespace-nowrap align-top"
                        title={event.doc}
                      >
                        {event.name}
                      </td>
                      <td className="px-3 py-2 font-mono text-prism-muted">
                        <span className="text-prism-strong">topics</span> [
                        {topics.join(", ")}]
                        {data.length > 0 && (
                          <>
                            {" "}
                            <span className="text-prism-strong">data</span>
                            <span className="opacity-60">
                              {" "}
                              ({event.dataFormat})
                            </span>{" "}
                            [{data.join(", ")}]
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {wasm && wasm.types.length > 0 && (
        <div className="mt-4 pt-4 border-t border-prism-border">
          <p className="text-prism-muted text-sm mb-2">
            Types ({wasm.types.length})
          </p>
          <div className="rounded-lg border border-prism-border overflow-x-auto">
            <table className="w-full text-xs">
              <tbody>
                {wasm.types.map((def) => (
                  <tr
                    key={def.name}
                    className="border-b border-prism-border last:border-0"
                  >
                    <td
                      className="px-3 py-2 font-mono text-prism-accent whitespace-nowrap align-top"
                      title={def.doc}
                    >
                      {def.name}
                      <span className="text-prism-muted opacity-60">
                        {" "}
                        {def.kind}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono text-prism-muted">
                      {def.kind === "struct"
                        ? `{ ${def.fields.map((f) => `${f.name}: ${f.type}`).join(", ")} }`
                        : def.kind === "union"
                          ? def.cases
                              .map((c) =>
                                c.types.length
                                  ? `${c.name}(${c.types.join(", ")})`
                                  : c.name
                              )
                              .join(" | ")
                          : def.cases
                              .map((c) => `${c.name} = ${c.value}`)
                              .join(", ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {wasm && wasm.functions.length === 0 && (
        <p className="text-prism-muted text-xs mt-4 pt-4 border-t border-prism-border">
          No embedded ABI found for this contract — not every contract includes
          one.
        </p>
      )}
    </div>
  );
}
