import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ContractStorageView, {
  filterStorageEntries,
} from "./ContractStorageView";
import type { StorageEntry } from "@/types";

const mixed: StorageEntry[] = [
  { key: "Balance(GAAA)", value: "1", durability: "temporary" },
  { key: "Balance(GBBB)", value: "2", durability: "persistent" },
  { key: "nonce", value: "3", durability: "temporary" },
  { key: "admin", value: "GCCC", durability: "instance" },
];

describe("contract storage filters (#477)", () => {
  it("filters a mixed table to temporary entries matching a search string", () => {
    const html = renderToStaticMarkup(
      createElement(ContractStorageView, {
        contractId: "C123",
        instanceStorage: [],
        fullStorage: mixed,
        durability: ["temporary"],
        query: "balance",
      })
    );
    expect(html).toContain("Balance(GAAA)");
    expect(html).not.toContain("Balance(GBBB)");
    expect(html).not.toContain("nonce");
    expect(html).not.toContain("admin");
    expect(html).toContain("Showing 1 of 4");
  });

  it("keeps every entry when no filter is set", () => {
    const html = renderToStaticMarkup(
      createElement(ContractStorageView, {
        contractId: "C123",
        instanceStorage: [],
        fullStorage: mixed,
      })
    );
    for (const e of mixed) expect(html).toContain(e.key);
    expect(html).not.toContain("Showing");
  });

  it("matches keys case-insensitively and ignores unknown durabilities", () => {
    expect(
      filterStorageEntries(mixed, { query: "  NONCE " }).map((e) => e.key)
    ).toEqual(["nonce"]);
    expect(filterStorageEntries(mixed, { durability: ["bogus"] })).toHaveLength(
      mixed.length
    );
  });
});
