import { NextResponse } from "next/server";
import { getContractEventsPage } from "@/lib/soroban";
import { parsePageRequest } from "@/lib/history-cursor";
import { EVENT_PAGE_SIZE } from "@/lib/contract-lists";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isContractId } from "@/lib/strkey-validation";

export const dynamic = "force-dynamic";

interface Params {
  params: { id: string };
}

export async function GET(req: Request, { params }: Params) {
  const limited = await rateLimitRequest(req, { scope: "contract-events" });
  if (limited) return limited;
  if (!isContractId(params.id))
    return NextResponse.json({ error: "Invalid contract ID" }, { status: 400 });

  const url = new URL(req.url);
  const request = parsePageRequest(url, EVENT_PAGE_SIZE);
  if (!request)
    return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });

  // Optional client-side filters: event name (matches spec name from topic
  // prefix) and a topic value substring. These are applied after fetching
  // because the RPC fallback doesn't support server-side filtering, and the
  // indexer path doesn't yet expose per-topic queries.
  const eventName = url.searchParams.get("eventName")?.trim() || null;
  const topicFilter = url.searchParams.get("topic")?.trim() || null;

  const { items, nextCursor, error } = await getContractEventsPage(
    params.id,
    request
  );
  if (error) {
    return NextResponse.json(
      { events: [], nextCursor: null, error },
      { status: 502 }
    );
  }

  const filtered =
    eventName || topicFilter
      ? items.filter((e) => {
          if (
            eventName &&
            !e.topic.some((t) =>
              t.toLowerCase().includes(eventName.toLowerCase())
            )
          )
            return false;
          if (
            topicFilter &&
            !e.topic.some((t) =>
              t.toLowerCase().includes(topicFilter.toLowerCase())
            )
          )
            return false;
          return true;
        })
      : items;

  return NextResponse.json({ events: filtered, nextCursor, error: null });
}
