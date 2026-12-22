import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  getContractInfo,
  getContractWasmInfo,
  getContractEventsPage,
  getInvocationHistoryPage,
  getFullStorageEntries,
  getContractXlmBalance,
} from "@/lib/soroban";
import {
  getIndexedGaps,
  getIndexedWasmUpgrades,
  getIndexerCursor,
  isIndexerConfigured,
} from "@/lib/indexed-db";
import ContractOverview from "@/components/ContractOverview";
import ContractStorageView from "@/components/ContractStorageView";
import LiveInvocationHistory from "@/components/LiveInvocationHistory";
import InvokeTool from "@/components/InvokeTool";
import LiveEventLog from "@/components/LiveEventLog";
import CopyButton from "@/components/CopyButton";
import SectionHeader from "@/components/SectionHeader";
import IndexerStatus from "@/components/IndexerStatus";
import IndexerGapsNotice from "@/components/IndexerGapsNotice";
import { EVENT_PAGE_SIZE, INVOCATION_PAGE_SIZE } from "@/lib/contract-lists";
import { config } from "@/lib/config";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const result = await getContractInfo(id);
  const info = result.status === "found" ? result.info : null;
  const title = `Contract ${id}`;
  const description = info
    ? `Contract ${id} on Stellar Soroban — executable: ${info.executable}.`
    : `Contract ${id} on Stellar Soroban.`;
  return {
    title,
    description,
    openGraph: { title, description },
    twitter: { title, description },
  };
}

export default async function ContractPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const durability = [query.durability]
    .flat()
    .filter((d): d is string => typeof d === "string");
  const keyFilter = typeof query.key === "string" ? query.key : "";
  const contractId = id;
  const contractResult = await getContractInfo(contractId);
  if (contractResult.status === "missing") notFound();
  const info = contractResult.status === "found" ? contractResult.info : null;
  const lookupUnavailable = contractResult.status === "unavailable";
  const [
    wasm,
    eventsPage,
    invocationsPage,
    fullStorage,
    historyGaps,
    indexerCursor,
    wasmUpgrades,
    xlmBalance,
  ] = await Promise.all([
    info?.executable === "wasm"
      ? getContractWasmInfo(contractId, info)
      : Promise.resolve(null),
    getContractEventsPage(contractId, { limit: EVENT_PAGE_SIZE }),
    getInvocationHistoryPage(contractId, { limit: INVOCATION_PAGE_SIZE }),
    getFullStorageEntries(contractId),
    getIndexedGaps(),
    getIndexerCursor(),
    getIndexedWasmUpgrades(contractId),
    getContractXlmBalance(contractId),
  ]);

  const rpcFallback = !isIndexerConfigured();
  const storageCount =
    fullStorage.length > 0
      ? fullStorage.length
      : (info?.instanceStorage ?? []).length;

  return (
    <div>
      <h1 className="text-2xl font-bold mb-1">Contract</h1>
      <div className="flex items-start gap-2 mb-8">
        <p className="text-prism-muted font-mono text-sm break-all">
          {contractId}
        </p>
        <CopyButton value={contractId} what="contract ID" />
      </div>

      <div className="grid grid-cols-1 gap-8">
        <section>
          <h2 className="text-lg font-semibold mb-3">Overview</h2>
          <ContractOverview
            info={info}
            wasm={wasm}
            lookupUnavailable={lookupUnavailable}
            contractId={contractId}
            wasmUpgrades={wasmUpgrades}
            xlmBalance={xlmBalance}
          />
        </section>

        {wasm && wasm.functions.length > 0 && (
          <section>
            <h2 className="text-lg font-semibold mb-3">Invoke (simulate)</h2>
            <InvokeTool
              contractId={contractId}
              functions={wasm.functions}
              types={wasm.types}
              eventSpecs={wasm.events}
              network={config.network}
            />
          </section>
        )}

        <IndexerStatus cursor={indexerCursor} />

        <section>
          <SectionHeader title="Storage" count={storageCount} />
          <ContractStorageView
            contractId={contractId}
            instanceStorage={info?.instanceStorage ?? []}
            fullStorage={fullStorage}
            types={wasm?.types}
            durability={durability}
            query={keyFilter}
          />
        </section>

        <IndexerGapsNotice gaps={historyGaps} />

        <section>
          <LiveInvocationHistory
            contractId={contractId}
            initialItems={invocationsPage.items}
            initialNextCursor={invocationsPage.nextCursor}
            initialError={invocationsPage.error}
            limit={INVOCATION_PAGE_SIZE}
            derivedFromEvents={rpcFallback}
            title="Recent Invocations"
          />
        </section>

        <section>
          <LiveEventLog
            contractId={contractId}
            initialEvents={eventsPage.items}
            initialNextCursor={eventsPage.nextCursor}
            initialError={eventsPage.error}
            limit={EVENT_PAGE_SIZE}
            rpcFallback={rpcFallback}
            specs={wasm?.events}
            title="Events"
          />
        </section>
      </div>
    </div>
  );
}
