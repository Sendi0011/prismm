import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import XdrDecoder from "./XdrDecoder";
import { decodeAnyXdr, identifyXdrMatches } from "@/lib/xdr";
import { CANDIDATE_XDR_TYPES } from "@/lib/xdr-types";

// 8 zero bytes round-trips identically as both TransactionMeta (v0, 0 ops) and ScVal (scvBool(false)).
const AMBIGUOUS_BLOB = Buffer.alloc(8, 0).toString("base64");

describe("XDR type selection (#449)", () => {
  it("lists every candidate type that round-trips when a blob matches more than one", () => {
    const matches = identifyXdrMatches(AMBIGUOUS_BLOB);
    expect(matches).toEqual(["TransactionMeta", "ScVal"]);

    const autoResult = decodeAnyXdr(AMBIGUOUS_BLOB);
    expect(autoResult?.type).toBe("TransactionMeta");
    expect(autoResult?.matchingTypes).toEqual(["TransactionMeta", "ScVal"]);
  });

  it("decodes an ambiguous blob as either matching type when chosen explicitly", () => {
    const asMeta = decodeAnyXdr(AMBIGUOUS_BLOB, "TransactionMeta");
    expect(asMeta?.type).toBe("TransactionMeta");
    expect(asMeta?.fields).toEqual([{ label: "Meta version", value: "v0" }]);
    expect(asMeta?.matchingTypes).toEqual(["TransactionMeta", "ScVal"]);

    const asScVal = decodeAnyXdr(AMBIGUOUS_BLOB, "ScVal");
    expect(asScVal?.type).toBe("ScVal");
    expect(asScVal?.fields).toEqual([
      { label: "ScVal type", value: "scvBool" },
      { label: "Value", value: "false" },
    ]);
    expect(asScVal?.matchingTypes).toEqual(["TransactionMeta", "ScVal"]);
  });

  it("returns null when the blob cannot parse as the explicitly chosen type", () => {
    expect(decodeAnyXdr(AMBIGUOUS_BLOB, "TransactionEnvelope")).toBeNull();
  });

  it("decodes a non-canonical blob when the type is selected explicitly", () => {
    // Valid ScVal (scvVoid = AAAAAQ==) without base64 padding fails strict
    // round-trip auto-detection, yet parses cleanly when ScVal is chosen.
    const unpaddedVoid = "AAAAAQ";
    expect(identifyXdrMatches(unpaddedVoid)).toEqual([]);
    expect(decodeAnyXdr(unpaddedVoid)).toBeNull();

    const explicit = decodeAnyXdr(unpaddedVoid, "ScVal");
    expect(explicit?.type).toBe("ScVal");
    expect(explicit?.fields).toEqual([
      { label: "ScVal type", value: "scvVoid" },
      { label: "Value", value: "null" },
    ]);
  });

  it("renders a type selector defaulting to Auto-detect and lists all matching candidate types", () => {
    const initialResult = decodeAnyXdr(AMBIGUOUS_BLOB);
    const html = renderToStaticMarkup(
      createElement(XdrDecoder, {
        initialInput: AMBIGUOUS_BLOB,
        initialResult,
      })
    );

    expect(html).toContain('id="xdr-type"');
    expect(html).toContain("Auto-detect");
    for (const type of CANDIDATE_XDR_TYPES) {
      expect(html).toContain(`<option value="${type}">${type}</option>`);
    }
    expect(html).toContain("Matching types:");
    expect(html).toContain(">TransactionMeta</button>");
    expect(html).toContain(">ScVal</button>");
  });
});
