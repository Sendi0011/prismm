"use client";

import { useEffect, useState } from "react";
import EventLog from "./EventLog";
import SectionHeader from "./SectionHeader";
import { appendUnique, mergeVisible } from "@/lib/list-pagination";
import { startVisibilityPolling } from "@/lib/visibility-poll";
import { createPollBackoff, pollJson } from "@/lib/poll-backoff";
import type { ContractEvent, ContractEventSpec } from "@/types";
import { matchEventSpec } from "@/lib/event-spec";

interface Props {
  contractId: string;
  initialEvents: ContractEvent[];
  initialNextCursor: string | null;
  /** Set when the initial server-side lookup failed; distinct from an empty result. */
  initialError?: string | null;
  /** Page size the list is fetched with, used to tell when the RPC fallback is capped. */
  limit: number;
  /** True when no indexer is configured, so the events come from the RPC node. */
  rpcFallback: boolean;
  /** Event declarations from the contract spec, used to name and label events. */
  specs?: ContractEventSpec[];
  title: string;
  intervalMs?: number;
}

export default function LiveEventLog({
  contractId,
  initialEvents,
  initialNextCursor,
  initialError = null,
  limit,
  rpcFallback,
  specs = [],
  title,
  intervalMs = 15_000,
}: Props) {
  // Polling replaces only the newest page. Older pages fetched with "Load
  // older" are kept separately, so a poll never drops them. Events that shift
  // from an older page into the first page are shown once, by event id.
  const [firstPage, setFirstPage] = useState(initialEvents);
  const [olderEvents, setOlderEvents] = useState<ContractEvent[]>([]);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [error, setError] = useState<string | null>(initialError);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);

  // Filter state: event name (matched against spec names) and topic substring.
  const [eventNameFilter, setEventNameFilter] = useState("");
  const [topicFilter, setTopicFilter] = useState("");

  const allEvents = mergeVisible(firstPage, olderEvents, (event) => event.id);

  // Client-side filtering: match spec name when available, otherwise topic strings.
  const events = allEvents.filter((e) => {
    if (eventNameFilter) {
      const spec = matchEventSpec(e.topic, specs);
      const name = spec?.name ?? e.topic[0] ?? "";
      if (!name.toLowerCase().includes(eventNameFilter.toLowerCase()))
        return false;
    }
    if (topicFilter) {
      if (
        !e.topic.some((t) =>
          t.toLowerCase().includes(topicFilter.toLowerCase())
        )
      )
        return false;
    }
    return true;
  });

  useEffect(() => {
    const backoff = createPollBackoff(intervalMs);
    return startVisibilityPolling({
      intervalMs,
      refresh: async () => {
        const result = await pollJson<{
          events: ContractEvent[];
          nextCursor?: string | null;
        }>(`/api/contract/${contractId}/events`, backoff);
        if (!result.ok) {
          setError(
            result.body?.error ??
              (result.status === null
                ? "The events API could not be reached."
                : "The RPC node rejected the request.")
          );
          return result.pauseMs;
        }
        setFirstPage(result.data.events);
        setNextCursor(result.data.nextCursor ?? null);
        setError(null);
      },
    });
  }, [contractId, intervalMs]);

  async function loadOlder() {
    if (!nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const res = await fetch(
        `/api/contract/${contractId}/events?cursor=${encodeURIComponent(nextCursor)}`
      );
      if (!res.ok) throw new Error("The events API could not be reached.");
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setOlderEvents((prev) =>
        appendUnique(prev, data.events as ContractEvent[], (event) => event.id)
      );
      setNextCursor(data.nextCursor ?? null);
    } catch (err) {
      setOlderError(
        err instanceof Error ? err.message : "Could not load older events."
      );
    } finally {
      setLoadingOlder(false);
    }
  }

  // Collect unique event names from specs for the datalist.
  const specNames = specs.map((s) => s.name);

  return (
    <>
      <SectionHeader
        title={title}
        count={allEvents.length}
        cap={nextCursor !== null || rpcFallback ? limit : undefined}
        live
      />

      {/* Filter controls */}
      {(specs.length > 0 || allEvents.length > 0) && (
        <div className="flex flex-wrap gap-2 mb-3">
          <div className="relative">
            <input
              type="text"
              list="event-name-options"
              value={eventNameFilter}
              onChange={(e) => setEventNameFilter(e.target.value)}
              placeholder="Filter by event name…"
              className="text-xs border border-prism-border rounded-lg px-3 py-1.5 bg-prism-surface text-prism-strong placeholder:text-prism-muted focus:outline-none focus:ring-1 focus:ring-prism-accent w-48"
            />
            {specNames.length > 0 && (
              <datalist id="event-name-options">
                {specNames.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}
          </div>
          <input
            type="text"
            value={topicFilter}
            onChange={(e) => setTopicFilter(e.target.value)}
            placeholder="Filter by topic value…"
            className="text-xs border border-prism-border rounded-lg px-3 py-1.5 bg-prism-surface text-prism-strong placeholder:text-prism-muted focus:outline-none focus:ring-1 focus:ring-prism-accent w-48"
          />
          {(eventNameFilter || topicFilter) && (
            <button
              type="button"
              onClick={() => {
                setEventNameFilter("");
                setTopicFilter("");
              }}
              className="text-xs text-prism-muted hover:text-prism-strong transition px-2"
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      <EventLog
        events={events}
        specs={specs}
        error={error}
        emptyMessage={
          eventNameFilter || topicFilter
            ? "No events match the current filters."
            : undefined
        }
      />
      {nextCursor && (
        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={loadOlder}
            disabled={loadingOlder}
            className="border border-prism-border px-4 py-2 rounded-lg text-xs font-medium text-prism-muted hover:text-prism-strong transition disabled:opacity-50"
          >
            {loadingOlder ? "Loading older…" : "Load older"}
          </button>
          {olderError && (
            <span className="text-xs text-prism-red">{olderError}</span>
          )}
        </div>
      )}
    </>
  );
}
