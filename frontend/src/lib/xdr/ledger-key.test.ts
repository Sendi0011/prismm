import { describe, expect, it } from "vitest";
import { Address, Asset, StrKey, xdr } from "@stellar/stellar-sdk";
import { decodeLedgerKey, describeLedgerKey } from "./ledger-key";
import { getResourceUsage } from "./invocation";
import { decodeSimulationFootprint } from "./simulation";
import { decodeAnyXdr } from "./identify";

const ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const ISSUER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 2));
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 3));
const WASM_HASH = Buffer.alloc(32, 0x07);
const POOL_ID = Buffer.alloc(32, 0xab);

const contractDataKey = xdr.LedgerKey.contractData(
  new xdr.LedgerKeyContractData({
    contract: new Address(CONTRACT).toScAddress(),
    key: xdr.ScVal.scvSymbol("Admin"),
    durability: xdr.ContractDataDurability.persistent(),
  })
);

const contractCodeKey = xdr.LedgerKey.contractCode(
  new xdr.LedgerKeyContractCode({ hash: WASM_HASH })
);

const accountKey = xdr.LedgerKey.account(
  new xdr.LedgerKeyAccount({
    accountId: xdr.PublicKey.publicKeyTypeEd25519(
      StrKey.decodeEd25519PublicKey(ACCOUNT)
    ),
  })
);

const usdcTrustlineKey = xdr.LedgerKey.trustline(
  new xdr.LedgerKeyTrustLine({
    accountId: xdr.PublicKey.publicKeyTypeEd25519(
      StrKey.decodeEd25519PublicKey(ACCOUNT)
    ),
    asset: new Asset("USDC", ISSUER).toTrustLineXDRObject(),
  })
);

const alphaNum12TrustlineKey = xdr.LedgerKey.trustline(
  new xdr.LedgerKeyTrustLine({
    accountId: xdr.PublicKey.publicKeyTypeEd25519(
      StrKey.decodeEd25519PublicKey(ACCOUNT)
    ),
    asset: new Asset("LONGASSET12", ISSUER).toTrustLineXDRObject(),
  })
);

const poolShareTrustlineKey = xdr.LedgerKey.trustline(
  new xdr.LedgerKeyTrustLine({
    accountId: xdr.PublicKey.publicKeyTypeEd25519(
      StrKey.decodeEd25519PublicKey(ACCOUNT)
    ),
    asset: xdr.TrustLineAsset.assetTypePoolShare(POOL_ID),
  })
);

const nativeTrustlineKey = xdr.LedgerKey.trustline(
  new xdr.LedgerKeyTrustLine({
    accountId: xdr.PublicKey.publicKeyTypeEd25519(
      StrKey.decodeEd25519PublicKey(ACCOUNT)
    ),
    asset: xdr.TrustLineAsset.assetTypeNative(),
  })
);

const ttlKey = xdr.LedgerKey.ttl(
  new xdr.LedgerKeyTtl({ keyHash: Buffer.alloc(32, 9) })
);

function envelopeWithFootprint(
  readOnly: xdr.LedgerKey[],
  readWrite: xdr.LedgerKey[]
): xdr.TransactionEnvelope {
  const resources = new xdr.SorobanResources({
    footprint: new xdr.LedgerFootprint({ readOnly, readWrite }),
    instructions: 100,
    diskReadBytes: 50,
    writeBytes: 25,
  });
  const sorobanData = new xdr.SorobanTransactionData({
    ext: new xdr.SorobanTransactionDataExt(0),
    resources,
    resourceFee: xdr.Int64.fromString("1000"),
  });
  const tx = new xdr.Transaction({
    sourceAccount: xdr.MuxedAccount.keyTypeEd25519(
      StrKey.decodeEd25519PublicKey(ACCOUNT)
    ),
    fee: 100,
    seqNum: xdr.Int64.fromString("1"),
    cond: xdr.Preconditions.precondNone(),
    memo: xdr.Memo.memoNone(),
    operations: [],
    ext: new xdr.TransactionExt(1, sorobanData),
  });
  return xdr.TransactionEnvelope.envelopeTypeTx(
    new xdr.TransactionV1Envelope({ tx, signatures: [] })
  );
}

describe("unified ledger-key labeller (#446)", () => {
  it("labels contractData, contractCode, account, and trustline keys", () => {
    expect(describeLedgerKey(contractDataKey)).toBe(`${CONTRACT} — Admin`);
    expect(describeLedgerKey(contractCodeKey)).toBe(`code ${"07".repeat(32)}`);
    expect(describeLedgerKey(accountKey)).toBe(`account ${ACCOUNT}`);
    expect(describeLedgerKey(usdcTrustlineKey)).toBe(
      `trustline ${ACCOUNT} — USDC:${ISSUER}`
    );
    expect(describeLedgerKey(alphaNum12TrustlineKey)).toBe(
      `trustline ${ACCOUNT} — LONGASSET12:${ISSUER}`
    );
    expect(describeLedgerKey(poolShareTrustlineKey)).toBe(
      `trustline ${ACCOUNT} — pool ${"ab".repeat(32)}`
    );
    expect(describeLedgerKey(nativeTrustlineKey)).toBe(
      `trustline ${ACCOUNT} — XLM`
    );
    expect(describeLedgerKey(ttlKey)).toBe("ttl");
    expect(decodeLedgerKey(ttlKey)).toEqual({
      kind: "other",
      type: "ttl",
      label: "ttl",
    });
  });

  it("produces identical footprint labels on the transaction page and in simulation results", () => {
    const readOnly = [contractDataKey, contractCodeKey];
    const readWrite = [accountKey, usdcTrustlineKey];
    const resources = new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({ readOnly, readWrite }),
      instructions: 100,
      diskReadBytes: 50,
      writeBytes: 25,
    });

    const txUsage = getResourceUsage(
      envelopeWithFootprint(readOnly, readWrite)
    );
    const simFootprint = decodeSimulationFootprint(resources);

    expect(
      txUsage!.footprint.filter((e) => e.access === "read").map((e) => e.label)
    ).toEqual(simFootprint.readOnly);

    expect(
      txUsage!.footprint.filter((e) => e.access === "write").map((e) => e.label)
    ).toEqual(simFootprint.readWrite);

    expect(simFootprint.readWrite).toEqual([
      `account ${ACCOUNT}`,
      `trustline ${ACCOUNT} — USDC:${ISSUER}`,
    ]);
  });

  it("summarizes account and trustline ledger keys in the XDR decoder using the same labeller", () => {
    const accountFields = Object.fromEntries(
      (decodeAnyXdr(accountKey.toXDR("base64"))?.fields ?? []).map((f) => [
        f.label,
        f.value,
      ])
    );
    expect(accountFields).toEqual({
      "Key type": "account",
      Label: `account ${ACCOUNT}`,
      Account: ACCOUNT,
    });

    const trustlineFields = Object.fromEntries(
      (decodeAnyXdr(usdcTrustlineKey.toXDR("base64"))?.fields ?? []).map(
        (f) => [f.label, f.value]
      )
    );
    expect(trustlineFields).toEqual({
      "Key type": "trustline",
      Label: `trustline ${ACCOUNT} — USDC:${ISSUER}`,
      Account: ACCOUNT,
      Asset: `USDC:${ISSUER}`,
    });

    const codeFields = Object.fromEntries(
      (decodeAnyXdr(contractCodeKey.toXDR("base64"))?.fields ?? []).map((f) => [
        f.label,
        f.value,
      ])
    );
    expect(codeFields).toEqual({
      "Key type": "contractCode",
      Label: `code ${"07".repeat(32)}`,
      "WASM hash": "07".repeat(32),
    });
  });
});
