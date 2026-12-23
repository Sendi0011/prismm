"use client";

import { type FormEvent, useState, useTransition } from "react";
import { decodeXdrAction } from "@/lib/actions";
import { CANDIDATE_XDR_TYPES, type XdrTypeName } from "@/lib/xdr-types";
import type { XdrDecodeResult } from "@/lib/xdr";

type DecodeState = XdrDecodeResult | { error: string } | null;

interface Props {
  /** Blob from the ?input= query param, so a decode can be linked to. */
  initialInput?: string;
  /** Optional explicit type from the ?type= query param. */
  initialType?: XdrTypeName | "auto";
  initialResult?: DecodeState;
}

/**
 * Blobs beyond this length aren't written to the URL. A transaction envelope
 * is usually a few hundred bytes, but there's no upper bound on XDR, and a URL
 * long enough to be rejected by a proxy is worse than no link at all.
 */
const MAX_LINKABLE_LENGTH = 3000;

export default function XdrDecoder({
  initialInput = "",
  initialType = "auto",
  initialResult = null,
}: Props) {
  const [input, setInput] = useState(initialInput);
  const [selectedType, setSelectedType] = useState<XdrTypeName | "auto">(
    initialType
  );
  const [decodedExplicitly, setDecodedExplicitly] = useState(
    initialType !== "auto"
  );
  const [result, setResult] = useState<DecodeState>(initialResult);
  const [pending, startTransition] = useTransition();

  /**
   * Keep the address bar in step with what's on screen, so a decode can be
   * shared or reloaded. replaceState rather than a router navigation: the
   * result is already rendered, and re-fetching the page to show what's
   * already there would just make the input flicker.
   */
  function syncUrl(value: string, type: XdrTypeName | "auto") {
    const url = new URL(window.location.href);
    if (value && value.length <= MAX_LINKABLE_LENGTH) {
      url.searchParams.set("input", value);
    } else {
      url.searchParams.delete("input");
    }
    if (value && type !== "auto") {
      url.searchParams.set("type", type);
    } else {
      url.searchParams.delete("type");
    }
    window.history.replaceState(null, "", url);
  }

  function decodeWith(value: string, type: XdrTypeName | "auto") {
    startTransition(async () => {
      const next = await decodeXdrAction(
        value,
        type === "auto" ? undefined : type
      );
      setDecodedExplicitly(type !== "auto");
      setResult(next);
      syncUrl(value.trim(), type);
    });
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    decodeWith(input, selectedType);
  }

  function handleSwitchType(type: XdrTypeName) {
    setSelectedType(type);
    decodeWith(input, type);
  }

  function handleClear() {
    setInput("");
    setSelectedType("auto");
    setDecodedExplicitly(false);
    setResult(null);
    syncUrl("", "auto");
  }

  return (
    <div>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label
            htmlFor="xdr-type"
            className="block text-xs font-mono text-prism-muted mb-2"
          >
            XDR Type
          </label>
          <select
            id="xdr-type"
            name="type"
            value={selectedType}
            onChange={(e) =>
              setSelectedType(e.target.value as XdrTypeName | "auto")
            }
            className="bg-prism-surface border border-prism-border rounded-lg px-3 py-2 text-xs font-mono focus-visible:outline focus-visible:outline-2 focus-visible:outline-prism-accent"
          >
            <option value="auto">Auto-detect</option>
            {CANDIDATE_XDR_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="xdr-input"
            className="block text-xs font-mono text-prism-muted mb-2"
          >
            XDR Data
          </label>
          <textarea
            id="xdr-input"
            name="input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            spellCheck={false}
            rows={6}
            placeholder="AAAAAgAAAAA…"
            className="w-full bg-prism-surface border border-prism-border rounded-xl px-3 py-3 text-xs font-mono focus-visible:outline focus-visible:outline-2 focus-visible:outline-prism-accent resize-y break-all"
          />
        </div>

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={pending}
            className="bg-prism-accent text-prism-on-accent px-4 py-2 rounded-lg text-xs font-medium hover:opacity-90 transition disabled:opacity-50"
          >
            {pending ? "Decoding…" : "Decode"}
          </button>
          <button
            type="button"
            onClick={handleClear}
            className="border border-prism-border px-4 py-2 rounded-lg text-xs font-medium text-prism-muted hover:text-prism-strong transition"
          >
            Clear
          </button>
        </div>
      </form>

      {result && (
        <div className="mt-5" aria-live="polite">
          {"error" in result ? (
            <p className="text-prism-red text-sm">{result.error}</p>
          ) : (
            <div className="rounded-xl border border-prism-border bg-prism-surface p-5">
              <div className="flex flex-wrap items-center gap-3 mb-4">
                <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-prism-green/20 text-prism-green">
                  {result.type}
                </span>
                <span className="text-xs text-prism-muted">
                  {decodedExplicitly ? "selected type" : "detected type"}
                </span>
              </div>
              {result.matchingTypes && result.matchingTypes.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 mb-4 pb-3 border-b border-prism-border">
                  <span className="text-xs text-prism-muted">
                    Matching types:
                  </span>
                  {result.matchingTypes.map((candidate) => {
                    const active = candidate === result.type;
                    return (
                      <button
                        key={candidate}
                        type="button"
                        aria-pressed={active}
                        disabled={pending || active}
                        onClick={() => handleSwitchType(candidate)}
                        className={`font-mono text-xs px-2 py-0.5 rounded border transition ${
                          active
                            ? "border-prism-accent bg-prism-accent/15 text-prism-strong"
                            : "border-prism-border text-prism-muted hover:text-prism-strong hover:border-prism-accent"
                        }`}
                      >
                        {candidate}
                      </button>
                    );
                  })}
                </div>
              )}
              {result.partial ? (
                <p className="text-xs text-prism-red">
                  Partially decoded: Prism recognized this as {result.type}, but
                  couldn&apos;t read its fields, so none are shown.
                </p>
              ) : (
                <dl className="space-y-3">
                  {result.fields.map((field) => (
                    <div
                      key={field.label}
                      className="grid grid-cols-[10rem_1fr] gap-3 items-start"
                    >
                      <dt className="text-xs text-prism-muted">
                        {field.label}
                      </dt>
                      <dd className="text-xs font-mono break-all whitespace-pre-wrap">
                        {field.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
