import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import InvokeTool from "./InvokeTool";
import type { ContractFunctionSpec } from "@/types";

const putNote: ContractFunctionSpec = {
  name: "put_note",
  doc: "",
  inputs: [{ name: "note", type: "String" }],
  outputs: [],
};

describe("InvokeTool stellar CLI command (#481)", () => {
  it("shows the stellar contract invoke command for the selected function", () => {
    const html = renderToStaticMarkup(
      createElement(InvokeTool, {
        contractId: "CABC123",
        functions: [putNote],
        network: "testnet",
      })
    );
    expect(html).toContain(
      "stellar contract invoke --id CABC123 --network testnet -- put_note"
    );
    expect(html).toContain("Copy CLI command");
  });
});
