import { Address, StrKey, xdr } from "@stellar/stellar-sdk";
import { scValToDisplay } from "./display";

export type DecodedLedgerKey =
  | {
      kind: "contractData";
      contract: string;
      durability: string;
      key: string;
      label: string;
    }
  | { kind: "contractCode"; hash: string; label: string }
  | { kind: "account"; account: string; label: string }
  | { kind: "trustline"; account: string; asset: string; label: string }
  | { kind: "other"; type: string; label: string };

function bytesToHex(bytes: Iterable<number>): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function issuedAssetLabel(
  assetCode: Uint8Array | Buffer,
  issuer: xdr.PublicKey
): string {
  const code = Buffer.from(assetCode).toString("utf8").replace(/\0+$/, "");
  const issuerAccount = StrKey.encodeEd25519PublicKey(issuer.ed25519());
  return `${code}:${issuerAccount}`;
}

function trustLineAssetLabel(asset: xdr.TrustLineAsset): string {
  const kind = asset.switch().name;
  switch (kind) {
    case "assetTypeNative":
      return "XLM";
    case "assetTypeCreditAlphanum4": {
      const a = asset.alphaNum4();
      return issuedAssetLabel(a.assetCode(), a.issuer());
    }
    case "assetTypeCreditAlphanum12": {
      const a = asset.alphaNum12();
      return issuedAssetLabel(a.assetCode(), a.issuer());
    }
    case "assetTypePoolShare":
      return `pool ${bytesToHex(asset.liquidityPoolId())}`;
    default:
      return kind;
  }
}

/**
 * Decode a ledger key into structured fields and a canonical single-line label.
 *
 * Shared by the transaction footprint, simulation footprint, and XDR decoder so
 * all three label contract data, contract code, account, and trustline keys the
 * same way. Unfamiliar or malformed keys fall back to the XDR arm name.
 */
export function decodeLedgerKey(key: xdr.LedgerKey): DecodedLedgerKey {
  const kind = key.switch().name;
  try {
    if (kind === "contractData") {
      const data = key.contractData();
      const contract = Address.fromScAddress(data.contract()).toString();
      const storageKey = scValToDisplay(data.key());
      return {
        kind: "contractData",
        contract,
        durability: data.durability().name,
        key: storageKey,
        label: `${contract} — ${storageKey}`,
      };
    }
    if (kind === "contractCode") {
      const hash = bytesToHex(key.contractCode().hash());
      return {
        kind: "contractCode",
        hash,
        label: `code ${hash}`,
      };
    }
    if (kind === "account") {
      const account = StrKey.encodeEd25519PublicKey(
        key.account().accountId().ed25519()
      );
      return {
        kind: "account",
        account,
        label: `account ${account}`,
      };
    }
    if (kind === "trustline") {
      const tl = key.trustLine();
      const account = StrKey.encodeEd25519PublicKey(tl.accountId().ed25519());
      const asset = trustLineAssetLabel(tl.asset());
      return {
        kind: "trustline",
        account,
        asset,
        label: `trustline ${account} — ${asset}`,
      };
    }
  } catch {
    // A malformed or newer key still gets a label rather than crashing the page.
  }
  return { kind: "other", type: kind, label: kind };
}

/** Canonical single-line label for a ledger key (footprint lists, summaries). */
export function describeLedgerKey(key: xdr.LedgerKey): string {
  return decodeLedgerKey(key).label;
}
