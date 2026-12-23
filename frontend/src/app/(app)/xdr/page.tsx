import type { Metadata } from "next";
import XdrDecoder from "@/components/XdrDecoder";
import { decodeXdrAction } from "@/lib/actions";
import { base64FromQueryParam } from "@/lib/xdr";
import { isXdrTypeName, type XdrTypeName } from "@/lib/xdr-types";

export const metadata: Metadata = {
  title: "XDR Decoder | Prism",
  description:
    "Decode raw Stellar/Soroban XDR — base64 or hex — transaction envelopes, results, meta, ledger entries and keys, contract spec entries, and ScVals. Encode values back to ScVal base64.",
};

interface Props {
  searchParams: Promise<{ input?: string; type?: string }>;
}

export default async function XdrPage({ searchParams }: Props) {
  const { input: rawInput, type: rawType } = await searchParams;
  const input = rawInput ? base64FromQueryParam(rawInput) : undefined;
  const initialType: XdrTypeName | "auto" =
    rawType && isXdrTypeName(rawType) ? rawType : "auto";
  const result = input
    ? await decodeXdrAction(
        input,
        initialType === "auto" ? undefined : initialType
      )
    : null;

  return (
    <div>
      <h1 className="text-2xl font-bold mb-1">XDR Decoder</h1>
      <p className="text-prism-muted text-sm mb-6 max-w-2xl">
        Paste any base64 or hex XDR blob — a transaction envelope from Horizon,
        a result or meta field, a ledger entry or key, a contract spec entry, or
        a bare ScVal. XDR carries no type tag, so Prism identifies the type by
        decoding and re-encoding each candidate and keeping the one that
        reproduces your input exactly; hex is converted to base64 first and
        noted in the result. The encoder below runs the other way, turning a
        spec type and a value into the ScVal&apos;s base64 XDR.
      </p>
      <XdrDecoder
        initialInput={input}
        initialType={initialType}
        initialResult={result}
      />
    </div>
  );
}
