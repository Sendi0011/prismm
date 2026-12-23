"use client";

import { useState, useTransition } from "react";
import {
  decodeXdrAction,
  encodeScValAction,
} from "@/lib/actions";
import type { EncodedScValResult, XdrDecodeResult } from "@/lib/xdr";

type DecodeState = XdrDecodeResult | { error: string } | null;
type EncodeState = EncodedScValResult | { error: string } | null;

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

/**
 * Both modes keep a copy button, so the decoded JSON or the encoded base64 can
 * leave the page as text. Clipboard failures are swallowed — the value stays
 * selectable either way — and the label flips back after a moment.
 */
function useCopyButton() {
  const [copied, setCopied] = useState<string | null>(null);
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // A blocked clipboard still leaves the text selectable by hand.
    }
  }
  return { copied, copy };
}

function CopyButton({
  text,
  label,
  copied,
  onCopy,
}: {
  text: string;
  label: string;
  copied: string | null;
  onCopy: (text: string, label: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onCopy(text, label)}
      className="ml-2 shrink-0 border border-prism-border px-2 py-1 rounded-lg text-xs font-medium text-prism-muted hover:text-prism-strong transition"
    >
      {copied === label ? "Copied" : "Copy"}
    </button>
  );
}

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

  const [encodeType, setEncodeType] = useState("U32");
  const [encodeValue, setEncodeValue] = useState("");
  const [encodeContractId, setEncodeContractId] = useState("");
  const [encodeDurability, setEncodeDurability] = useState<
    "persistent" | "temporary"
  >("persistent");
  const [encodeResult, setEncodeResult] = useState<EncodeState>(null);
  const [encodePending, startEncodeTransition] = useTransition();

  const { copied, copy } = useCopyButton();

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

  function handleEncode(e: React.FormEvent) {
    e.preventDefault();
    startEncodeTransition(async () => {
      setEncodeResult(
        await encodeScValAction(encodeValue, encodeType, {
          contractId: encodeContractId.trim() || undefined,
          durability: encodeDurability,
        })
      );
    });
  }

  return (
    <div className="space-y-10">
      <form onSubmit={handleSubmit}>
        <label
          htmlFor="xdr-input"
          className="block text-xs font-mono text-prism-muted mb-2"
        >
          XDR Data
        </label>
        <textarea
          id="xdr-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          spellCheck={false}
          rows={6}
          placeholder="AAAAAgAAAAA… (base64 or hex)"
          className="w-full bg-prism-surface border border-prism-border rounded-xl px-3 py-3 text-xs font-mono outline-none focus:border-prism-accent resize-y break-all"
        />
        <div className="flex gap-2 mt-3">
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
        <div aria-live="polite">
          {"error" in result ? (
            <p className="text-prism-red text-sm">{result.error}</p>
          ) : (
            <div className="rounded-xl border border-prism-border bg-prism-surface p-5">
              <div className="flex flex-wrap items-center gap-3 mb-4">
                <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-prism-green/20 text-prism-green">
                  {result.type}
                </span>
                <span className="text-xs text-prism-muted">detected type</span>
                {result.encoding === "hex" && (
                  <span className="text-xs text-prism-muted">
                    hex input — converted to base64 before decoding
                  </span>
                )}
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
                <>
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
                  {result.json && (
                    <details className="mt-5">
                      <summary className="text-xs font-medium text-prism-muted cursor-pointer select-none">
                        Full structure (JSON)
                      </summary>
                      <div className="mt-2 flex items-start gap-2">
                        <pre className="flex-1 max-h-96 overflow-auto rounded-lg border border-prism-border bg-black/20 p-3 text-xs font-mono whitespace-pre-wrap break-all">
                          {result.json}
                        </pre>
                        <CopyButton
                          text={result.json}
                          label="json"
                          copied={copied}
                          onCopy={copy}
                        />
                      </div>
                    </details>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleEncode} aria-label="Encode an ScVal">
        <h2 className="text-sm font-bold mb-1">Encode an ScVal</h2>
        <p className="text-prism-muted text-xs mb-4 max-w-2xl">
          The inverse of the decoder: give a spec type and a value the invoke
          tool would accept — like <code>Vec&lt;U32&gt;</code> and{" "}
          <code>[1,2]</code> — and Prism returns the ScVal&apos;s base64 XDR,
          ready to paste into getLedgerEntries or another tool. A contract ID
          additionally produces the contract-data LedgerKey for that key.
        </p>
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr]">
          <div>
            <label
              htmlFor="xdr-encode-type"
              className="block text-xs font-mono text-prism-muted mb-2"
            >
              Spec type
            </label>
            <input
              id="xdr-encode-type"
              value={encodeType}
              onChange={(e) => setEncodeType(e.target.value)}
              spellCheck={false}
              placeholder="Vec<U32>"
              className="w-full bg-prism-surface border border-prism-border rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-prism-accent"
            />
          </div>
          <div>
            <label
              htmlFor="xdr-encode-value"
              className="block text-xs font-mono text-prism-muted mb-2"
            >
              Value
            </label>
            <input
              id="xdr-encode-value"
              value={encodeValue}
              onChange={(e) => setEncodeValue(e.target.value)}
              spellCheck={false}
              placeholder="[1,2]"
              className="w-full bg-prism-surface border border-prism-border rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-prism-accent"
            />
          </div>
          <div>
            <label
              htmlFor="xdr-encode-contract"
              className="block text-xs font-mono text-prism-muted mb-2"
            >
              Contract ID (optional)
            </label>
            <input
              id="xdr-encode-contract"
              value={encodeContractId}
              onChange={(e) => setEncodeContractId(e.target.value)}
              spellCheck={false}
              placeholder="C…"
              className="w-full bg-prism-surface border border-prism-border rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-prism-accent"
            />
          </div>
          <div>
            <label
              htmlFor="xdr-encode-durability"
              className="block text-xs font-mono text-prism-muted mb-2"
            >
              Durability (with a contract ID)
            </label>
            <select
              id="xdr-encode-durability"
              value={encodeDurability}
              onChange={(e) =>
                setEncodeDurability(
                  e.target.value === "temporary" ? "temporary" : "persistent"
                )
              }
              className="w-full bg-prism-surface border border-prism-border rounded-xl px-3 py-2 text-xs font-mono outline-none focus:border-prism-accent"
            >
              <option value="persistent">persistent</option>
              <option value="temporary">temporary</option>
            </select>
          </div>
        </div>
        <button
          type="submit"
          disabled={encodePending}
          className="mt-3 bg-prism-accent text-prism-on-accent px-4 py-2 rounded-lg text-xs font-medium hover:opacity-90 transition disabled:opacity-50"
        >
          {encodePending ? "Encoding…" : "Encode"}
        </button>

        {encodeResult && (
          <div className="mt-4 rounded-xl border border-prism-border bg-prism-surface p-4" aria-live="polite">
            {"error" in encodeResult ? (
              <p className="text-prism-red text-xs">{encodeResult.error}</p>
            ) : (
              <dl className="space-y-3">
                <div className="grid grid-cols-[10rem_1fr] gap-3 items-start">
                  <dt className="text-xs text-prism-muted">ScVal XDR</dt>
                  <dd className="text-xs font-mono break-all">
                    {encodeResult.scValXdr}
                    <CopyButton
                      text={encodeResult.scValXdr}
                      label="scval"
                      copied={copied}
                      onCopy={copy}
                    />
                  </dd>
                </div>
                {encodeResult.ledgerKeyXdr && (
                  <div className="grid grid-cols-[10rem_1fr] gap-3 items-start">
                    <dt className="text-xs text-prism-muted">
                      Contract-data LedgerKey
                    </dt>
                    <dd className="text-xs font-mono break-all">
                      {encodeResult.ledgerKeyXdr}
                      <CopyButton
                        text={encodeResult.ledgerKeyXdr}
                        label="ledgerkey"
                        copied={copied}
                        onCopy={copy}
                      />
                    </dd>
                  </div>
                )}
              </dl>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
