import { describe, expect, it } from "vitest";
import {
  MAX_SHARED_ARG_LENGTH,
  buildShareQuery,
  buildStellarInvokeCommand,
  parseShareQuery,
  shellQuote,
} from "./invoke-share";

describe("invoke share link (#480)", () => {
  it("round-trips the function and argument values", () => {
    const { query } = buildShareQuery("put_note", { note: "hi there", n: "3" });
    expect(parseShareQuery("?" + query)).toEqual({
      fn: "put_note",
      values: { note: "hi there", n: "3" },
    });
  });

  it("leaves out values too long for a URL and reports them", () => {
    const long = "x".repeat(MAX_SHARED_ARG_LENGTH + 1);
    const { query, omitted } = buildShareQuery("put_note", {
      note: long,
      id: "7",
    });
    expect(omitted).toEqual(["note"]);
    expect(parseShareQuery("?" + query).values).toEqual({ id: "7" });
  });

  it("ignores unrelated query parameters", () => {
    expect(parseShareQuery("?utm=x")).toEqual({ fn: undefined, values: {} });
  });
});

describe("stellar CLI command (#481)", () => {
  it("builds the put_note showcase command as shown", () => {
    expect(
      buildStellarInvokeCommand({
        contractId: "CABC123",
        network: "testnet",
        fn: "put_note",
        args: [{ name: "note", value: "hello world" }],
      })
    ).toBe(
      "stellar contract invoke --id CABC123 --network testnet -- put_note --note 'hello world'"
    );
  });

  it("quotes single quotes safely and omits empty arguments", () => {
    expect(
      buildStellarInvokeCommand({
        contractId: "CABC123",
        network: "testnet",
        fn: "put_note",
        args: [
          { name: "note", value: "it's" },
          { name: "tag", value: "" },
        ],
      })
    ).toBe(
      "stellar contract invoke --id CABC123 --network testnet -- put_note --note 'it'\\''s'"
    );
  });

  it("leaves plain words bare and quotes JSON values", () => {
    expect(shellQuote("GABC_1.2")).toBe("GABC_1.2");
    expect(shellQuote('["a",1]')).toBe(`'["a",1]'`);
  });
});
