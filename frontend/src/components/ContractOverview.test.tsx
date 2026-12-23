import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ContractOverview from "./ContractOverview";
import type { ContractInfo } from "@/types";

describe("ContractOverview", () => {
  it("labels an archived WASM code entry as archived", () => {
    const info: ContractInfo = {
      executable: "wasm",
      wasmHash: "ab".repeat(32),
      liveUntilLedgerSeq: 5000,
      instanceState: "live",
      codeLiveUntilLedgerSeq: 900,
      codeState: "archived",
      instanceStorage: [],
    };
    const html = renderToStaticMarkup(
      createElement(ContractOverview, { info, wasm: null })
    );

    expect(html).toContain("Code Live Until Ledger");
    expect(html).toContain("archived (persistent — restorable)");
    expect(html).toContain("Instance Live Until Ledger");
  });
});

describe("ContractOverview XLM balance (#476)", () => {
  const info: ContractInfo = {
    executable: "stellar_asset",
    instanceStorage: [],
  };

  it("shows the XLM the contract holds", () => {
    const html = renderToStaticMarkup(
      createElement(ContractOverview, {
        info,
        wasm: null,
        xlmBalance: BigInt(12_500_000),
      })
    );
    expect(html).toContain("XLM Balance");
    expect(html).toContain("1.25 XLM");
  });

  it("shows none when the contract holds no XLM", () => {
    const html = renderToStaticMarkup(
      createElement(ContractOverview, { info, wasm: null, xlmBalance: null })
    );
    expect(html).toContain("XLM Balance");
    expect(html).toContain("None");
  });
});
