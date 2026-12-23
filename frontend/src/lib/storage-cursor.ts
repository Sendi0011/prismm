/**
 * Keyset cursor for a contract's full storage listing. It names the last key a
 * page returned, by durability and display key, so the next page starts strictly
 * after it and rows are neither repeated nor skipped.
 */
export interface StorageCursor {
  durability: string;
  keyDisplay: string;
}

export function encodeStorageCursor(cursor: StorageCursor): string {
  return Buffer.from(JSON.stringify([cursor.durability, cursor.keyDisplay])).toString("base64url");
}

/** Returns null for anything that isn't a cursor encodeStorageCursor produced. */
export function decodeStorageCursor(raw: string): StorageCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
      return { durability: parsed[0], keyDisplay: parsed[1] };
    }
  } catch {
    // Not base64url JSON: reported as a malformed cursor by the caller.
  }
  return null;
}
