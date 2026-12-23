import { NextResponse } from "next/server";
import { getFullStorageEntriesPage } from "@/lib/soroban";
import { isIndexerConfigured } from "@/lib/indexed-db";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isContractId } from "@/lib/strkey-validation";
import { decodeStorageCursor } from "@/lib/storage-cursor";
import { STORAGE_PAGE_SIZE } from "@/lib/contract-lists";
import { MAX_PAGE_SIZE } from "@/lib/history-cursor";

export const dynamic = "force-dynamic";

interface Params {
  params: { id: string };
}

export async function GET(req: Request, { params }: Params) {
  const limited = await rateLimitRequest(req, { scope: "contract-storage-full" });
  if (limited) return limited;
  if (!isContractId(params.id))
    return NextResponse.json({ error: "Invalid contract ID" }, { status: 400 });

  if (!isIndexerConfigured()) {
    return NextResponse.json(
      {
        error:
          "No indexer configured for this deployment — full storage enumeration isn't available.",
      },
      { status: 501 }
    );
  }

  const url = new URL(req.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? STORAGE_PAGE_SIZE);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(rawLimit)))
    : STORAGE_PAGE_SIZE;

  const rawCursor = url.searchParams.get("cursor");
  const cursor =
    rawCursor === null ? undefined : (decodeStorageCursor(rawCursor) ?? undefined);
  if (rawCursor !== null && !cursor) {
    return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
  }

  const { entries, nextCursor } = await getFullStorageEntriesPage(params.id, {
    limit,
    cursor,
  });
  return NextResponse.json({ entries, nextCursor });
}
