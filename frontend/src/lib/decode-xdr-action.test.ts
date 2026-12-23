import { describe, expect, it, vi } from "vitest";
import { decodeXdrAction } from "./actions";
import { decodeAnyXdr } from "./xdr";

vi.mock("./xdr", () => ({
  decodeAnyXdr: vi.fn().mockReturnValue(null),
  coerceArgInput: vi.fn(),
}));

vi.mock("./soroban", () => ({
  lookupStorageEntry: vi.fn(),
  parseStorageKeyInput: vi.fn(),
  simulateInvocation: vi.fn(),
}));
// Server actions read the caller's headers; there is no request in a unit test.
vi.mock("next/headers", () => ({ headers: () => new Headers() }));

describe("decodeXdrAction (issue #44 — XDR size cap, issue #449 — explicit type)", () => {
  it("rejects empty input", async () => {
    const result = await decodeXdrAction("   ");
    expect(result).toHaveProperty("error");
  });

  it("rejects input larger than 64 KB", async () => {
    const oversized = "A".repeat(64 * 1024 + 1);
    const result = await decodeXdrAction(oversized);
    expect(result).toHaveProperty("error");
    expect((result as { error: string }).error).toMatch(/too large/i);
  });

  it("accepts input exactly at the 64 KB limit without the size error", async () => {
    const atLimit = "A".repeat(64 * 1024);
    const result = await decodeXdrAction(atLimit);
    // decodeAnyXdr is mocked to return null — the "not valid XDR" error is expected,
    // but the "too large" guard must not fire.
    expect((result as { error: string }).error).not.toMatch(/too large/i);
  });

  it("forwards an explicit XDR type to decodeAnyXdr and reports a type-specific error when invalid", async () => {
    vi.mocked(decodeAnyXdr).mockClear();
    const result = await decodeXdrAction("AAAAAQ==", "LedgerKey");
    expect(decodeAnyXdr).toHaveBeenCalledWith("AAAAAQ==", "LedgerKey");
    expect(result).toEqual({ error: "Not valid LedgerKey XDR." });
  });

  it("treats 'auto' as auto-detect", async () => {
    vi.mocked(decodeAnyXdr).mockClear();
    await decodeXdrAction("AAAAAQ==", "auto");
    expect(decodeAnyXdr).toHaveBeenCalledWith("AAAAAQ==");
  });

  it("rejects an unknown XDR type name", async () => {
    vi.mocked(decodeAnyXdr).mockClear();
    const result = await decodeXdrAction(
      "AAAAAQ==",
      "NotARealType" as unknown as "ScVal"
    );
    expect(result).toEqual({ error: 'Unknown XDR type "NotARealType".' });
    expect(decodeAnyXdr).not.toHaveBeenCalled();
  });
});
