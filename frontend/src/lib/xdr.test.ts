import { describe, expect, it } from "vitest";
import {
  xdr,
  Account,
  Address,
  Keypair,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  encodeMuxedAccount,
  encodeMuxedAccountToAddress,
} from "@stellar/stellar-sdk";
import {
  decodeScVal,
  scValToDisplay,
  scValTypeLabel,
  coerceArgInput,
  parseContractSpec,
  parseContractWasmSpec,
  identifyXdr,
  decodeAnyXdr,
  getResourceUsage,
  parseContractEvents,
  parseContractTypes,
  _setSpecSectionReaderForTesting,
  decodeTransactionFailure,
  base64FromQueryParam,
  type ParsedTypeDef,
  type ParsedEventSpec,
  type TransactionFailure,
} from "./xdr";
import { labelEventData, labelEventTopics, matchEventSpec } from "./event-spec";

describe("decodeScVal / scValToDisplay", () => {
  it("decodes a u32", () => {
    expect(decodeScVal(xdr.ScVal.scvU32(42))).toBe(42);
  });

  it("decodes a symbol to a string", () => {
    expect(decodeScVal(xdr.ScVal.scvSymbol("hello"))).toBe("hello");
  });

  it("decodes a u128 to a string (bigints aren't JSON-safe)", () => {
    const decoded = decodeScVal(
      xdr.ScVal.scvU128(
        new xdr.UInt128Parts({
          hi: xdr.Uint64.fromString("0"),
          lo: xdr.Uint64.fromString("1000"),
        })
      )
    );
    expect(decoded).toBe("1000");
  });

  it("renders void as the literal string 'void'", () => {
    expect(scValToDisplay(xdr.ScVal.scvVoid())).toBe("void");
  });

  it("renders a scalar as a plain string, not JSON-quoted", () => {
    expect(scValToDisplay(xdr.ScVal.scvSymbol("admin"))).toBe("admin");
  });

  it("renders a vec as JSON", () => {
    const vec = xdr.ScVal.scvVec([xdr.ScVal.scvU32(1), xdr.ScVal.scvU32(2)]);
    expect(scValToDisplay(vec)).toBe("[1,2]");
  });
});

describe("map key display", () => {
  const entry = (key: xdr.ScVal, val: number) =>
    new xdr.ScMapEntry({ key, val: xdr.ScVal.scvU32(val) });
  const vecAB = () => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("a"), xdr.ScVal.scvSymbol("b")]);

  it("keeps a vec key and a string key that look alike as separate entries", () => {
    const map = xdr.ScVal.scvMap([entry(vecAB(), 1), entry(xdr.ScVal.scvString("a,b"), 2)]);
    expect(JSON.parse(scValToDisplay(map))).toEqual({ '["a","b"]': 1, "a,b": 2 });
  });

  it("renders colliding keys as [key, value] pairs instead of dropping one", () => {
    const map = xdr.ScVal.scvMap([entry(vecAB(), 1), entry(xdr.ScVal.scvString('["a","b"]'), 2)]);
    expect(JSON.parse(scValToDisplay(map))).toEqual([
      [["a", "b"], 1],
      ['["a","b"]', 2],
    ]);
  });
});

describe("coerceArgInput", () => {
  it("coerces scalar types to the matching ScVal variant", () => {
    expect(coerceArgInput("42", "U32").switch().name).toBe("scvU32");
    expect(coerceArgInput("42", "I64").switch().name).toBe("scvI64");
    expect(coerceArgInput("hello", "Symbol").switch().name).toBe("scvSymbol");
    expect(coerceArgInput("true", "Bool").switch().name).toBe("scvBool");
    expect(coerceArgInput("true", "Bool").b()).toBe(true);
  });

  it("accepts true and false for Bool, ignoring case and surrounding space", () => {
    expect(coerceArgInput("true", "Bool").b()).toBe(true);
    expect(coerceArgInput("false", "Bool").b()).toBe(false);
    expect(coerceArgInput("  TRUE ", "Bool").b()).toBe(true);
    expect(coerceArgInput("False", "Bool").b()).toBe(false);
  });

  it("rejects any other Bool input rather than quietly making it false", () => {
    for (const bad of ["yes", "1", "0", "", "tru", "truee"]) {
      expect(() => coerceArgInput(bad, "Bool")).toThrow(
        "is not a valid Bool. Bool takes true or false."
      );
    }
  });

  it("coerces a valid account address", () => {
    const address = Keypair.random().publicKey();
    const scval = coerceArgInput(address, "Address");
    expect(scval.switch().name).toBe("scvAddress");
    expect(Address.fromScAddress(scval.address()).toString()).toBe(address);
  });

  it("accepts a contract address", () => {
    const contract = StrKey.encodeContract(Buffer.alloc(32, 1));
    expect(
      Address.fromScAddress(
        coerceArgInput(contract, "Address").address()
      ).toString()
    ).toBe(contract);
  });

  it("rejects a mistyped address with a message that names the problem", () => {
    const valid = Keypair.random().publicKey();
    const typo = valid.slice(0, -1) + (valid.endsWith("A") ? "B" : "A");
    expect(() => coerceArgInput(typo, "Address")).toThrow(
      `"${typo}" is not a valid account or contract address.`
    );
    expect(() => coerceArgInput("hello", "Address")).toThrow(
      "is not a valid account or contract address"
    );
  });

  it("falls back to best-effort JSON parsing for unknown/compound types", () => {
    const scval = coerceArgInput('{"a":1}', "SomeUdtType");
    expect(scval.switch().name).toBe("scvMap");
  });

  it("says what shape a malformed Vec should take instead of a bare SyntaxError", () => {
    expect(() => coerceArgInput("[a, b", "Vec<Symbol>")).toThrow(
      'Vec<Symbol> expects a JSON array, e.g. ["a", "b"].'
    );
  });

  it("says what shape a malformed Map should take instead of a bare SyntaxError", () => {
    expect(() => coerceArgInput("{key: 1", "Map<Symbol, U32>")).toThrow(
      'Map<Symbol, U32> expects a JSON object, e.g. {"key": 1}.'
    );
  });

  it("converts hex bytes with or without a 0x prefix", () => {
    expect(coerceArgInput("0xabcd", "Bytes").bytes().toString("hex")).toBe(
      "abcd"
    );
    expect(coerceArgInput("ABCD", "Bytes").bytes().toString("hex")).toBe(
      "abcd"
    );
  });

  it("rejects bytes that are not whole hex pairs instead of silently truncating them", () => {
    expect(() => coerceArgInput("zz", "Bytes")).toThrow(
      '"zz" is not valid hex.'
    );
    expect(() => coerceArgInput("ab_cd", "Bytes")).toThrow(
      '"ab_cd" is not valid hex.'
    );
    expect(() => coerceArgInput("abc", "Bytes")).toThrow(
      '"abc" is not valid hex.'
    );
  });

  it("coerces a BytesN argument to bytes of exactly its declared length", () => {
    const hex = "ab".repeat(32);
    const scval = coerceArgInput(`0x${hex}`, "BytesN<32>");
    expect(scval.switch().name).toBe("scvBytes");
    expect(scval.bytes()).toHaveLength(32);
    expect(scval.bytes().toString("hex")).toBe(hex);
  });

  it("rejects a BytesN argument whose length differs from the declared one", () => {
    expect(() => coerceArgInput("ab".repeat(31), "BytesN<32>")).toThrow(
      "BytesN<32> takes exactly 32 bytes, got 31."
    );
    expect(() => coerceArgInput("ab".repeat(33), "BytesN<32>")).toThrow(
      "BytesN<32> takes exactly 32 bytes, got 33."
    );
  });

  it("rejects non-hex input for a BytesN argument", () => {
    expect(() => coerceArgInput("zz".repeat(32), "BytesN<32>")).toThrow(
      "is not valid hex."
    );
  });

  it("validates Symbol arguments: length and allowed characters", () => {
    expect(coerceArgInput("ok_symbol_1", "Symbol").sym().toString()).toBe(
      "ok_symbol_1"
    );
    expect(() => coerceArgInput("", "Symbol")).toThrow(/not a valid Symbol/);
    expect(() => coerceArgInput("a".repeat(33), "Symbol")).toThrow(
      /not a valid Symbol/
    );
    expect(() => coerceArgInput("has space", "Symbol")).toThrow(
      /not a valid Symbol/
    );
    expect(() => coerceArgInput("bad-dash", "Symbol")).toThrow(
      /not a valid Symbol/
    );
  });
});

describe("coerceArgInput integer ranges", () => {
  const integerTypes = [
    { type: "U32", min: "0", max: "4294967295", scvName: "scvU32" },
    { type: "I32", min: "-2147483648", max: "2147483647", scvName: "scvI32" },
    { type: "U64", min: "0", max: "18446744073709551615", scvName: "scvU64" },
    {
      type: "I64",
      min: "-9223372036854775808",
      max: "9223372036854775807",
      scvName: "scvI64",
    },
    {
      type: "U128",
      min: "0",
      max: "340282366920938463463374607431768211455",
      scvName: "scvU128",
    },
    {
      type: "I128",
      min: "-170141183460469231731687303715884105728",
      max: "170141183460469231731687303715884105727",
      scvName: "scvI128",
    },
    {
      type: "U256",
      min: "0",
      max: "115792089237316195423570985008687907853269984665640564039457584007913129639935",
      scvName: "scvU256",
    },
    {
      type: "I256",
      min: "-57896044618658097711785492504343953926634992332820282019728792003956564819968",
      max: "57896044618658097711785492504343953926634992332820282019728792003956564819967",
      scvName: "scvI256",
    },
  ];

  it.each(integerTypes)(
    "accepts the bounds of $type",
    ({ type, min, max, scvName }) => {
      expect(coerceArgInput(min, type).switch().name).toBe(scvName);
      expect(coerceArgInput(max, type).switch().name).toBe(scvName);
    }
  );

  it.each(integerTypes)(
    "rejects values outside $type's range and names its bounds",
    ({ type, min, max }) => {
      const tooBig = (BigInt(max) + BigInt(1)).toString();
      const tooSmall = (BigInt(min) - BigInt(1)).toString();
      const message = `is not a valid ${type}. ${type} takes a whole number from ${min} to ${max}.`;
      expect(() => coerceArgInput(tooBig, type)).toThrow(
        `"${tooBig}" ${message}`
      );
      expect(() => coerceArgInput(tooSmall, type)).toThrow(
        `"${tooSmall}" ${message}`
      );
    }
  );

  it.each(integerTypes)(
    "rejects decimal and non-numeric input for $type",
    ({ type }) => {
      for (const bad of ["1.5", "1e3", "abc", ""]) {
        expect(() => coerceArgInput(bad, type)).toThrow(
          `is not a valid ${type}.`
        );
      }
    }
  );
});

describe("coerceArgInput Timepoint and Duration", () => {
  it.each([
    ["Timepoint", "scvTimepoint"],
    ["Duration", "scvDuration"],
  ])("encodes %s as its unsigned 64-bit ScVal", (type, scvName) => {
    expect(coerceArgInput("0", type).switch().name).toBe(scvName);
    expect(coerceArgInput("18446744073709551615", type).switch().name).toBe(
      scvName
    );
  });

  it.each(["Timepoint", "Duration"])(
    "rejects invalid %s input",
    (type) => {
      for (const bad of ["", "-1", "1.5", "18446744073709551616", "abc"]) {
        expect(() => coerceArgInput(bad, type)).toThrow(
          `is not a valid ${type}.`
        );
      }
    }
  );
});

describe("parseContractSpec", () => {
  function functionEntry(doc = "", inputType = xdr.ScSpecTypeDef.scSpecTypeU32()) {
    return xdr.ScSpecEntry.scSpecEntryFunctionV0(
      new xdr.ScSpecFunctionV0({
        doc,
        name: "annotate",
        inputs: [
          new xdr.ScSpecFunctionInputV0({ doc: "", name: "value", type: inputType }),
        ],
        outputs: [inputType],
      })
    );
  }

  it("renders tuple elements in signatures instead of the bare word Tuple", () => {
    const tuple = xdr.ScSpecTypeDef.scSpecTypeTuple(
      new xdr.ScSpecTypeTuple({
        valueTypes: [xdr.ScSpecTypeDef.scSpecTypeU32(), xdr.ScSpecTypeDef.scSpecTypeSymbol()],
      })
    );

    const [spec] = parseContractSpec(wasmWithSpec([functionEntry("", tuple)]));
    expect(spec.inputs).toEqual([{ name: "value", type: "(U32, Symbol)" }]);
    expect(spec.outputs).toEqual(["(U32, Symbol)"]);
  });

  it("keeps the length of a BytesN type in signatures", () => {
    const bytesN = xdr.ScSpecTypeDef.scSpecTypeBytesN(
      new xdr.ScSpecTypeBytesN({ n: 32 })
    );

    const [spec] = parseContractSpec(wasmWithSpec([functionEntry("", bytesN)]));
    expect(spec.inputs).toEqual([{ name: "value", type: "BytesN<32>" }]);
    expect(spec.outputs).toEqual(["BytesN<32>"]);
  });

  it("shows the error type in a Result signature, not just the ok type", () => {
    const result = xdr.ScSpecTypeDef.scSpecTypeResult(
      new xdr.ScSpecTypeResult({
        okType: xdr.ScSpecTypeDef.scSpecTypeUdt(new xdr.ScSpecTypeUdt({ name: "Note" })),
        errorType: xdr.ScSpecTypeDef.scSpecTypeUdt(new xdr.ScSpecTypeUdt({ name: "Error" })),
      })
    );

    const [spec] = parseContractSpec(wasmWithSpec([functionEntry("", result)]));
    expect(spec.outputs).toEqual(["Result<Note, Error>"]);
  });

  it("keeps a function's doc comment", () => {
    const [spec] = parseContractSpec(
      wasmWithSpec([functionEntry("Advances the note's revision.")])
    );
    expect(spec.doc).toBe("Advances the note's revision.");
  });

  it("omits an absent function doc comment rather than reporting an empty string", () => {
    const [spec] = parseContractSpec(wasmWithSpec([functionEntry()]));
    expect(spec.doc).toBeUndefined();
  });

  it("returns an empty array for a WASM binary with no contract spec section", () => {
    // Smallest valid WASM module: magic number + version, no sections.
    const emptyModule = Buffer.from([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    expect(parseContractSpec(emptyModule)).toEqual([]);
  });

  it("returns an empty array (not a throw) for invalid input", () => {
    expect(parseContractSpec(Buffer.from("not wasm"))).toEqual([]);
  });
});

function buildEnvelope(source: Keypair) {
  return new TransactionBuilder(new Account(source.publicKey(), "42"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.bumpSequence({ bumpTo: "100" }))
    .addMemo(Memo.text("prism"))
    .setTimeout(30)
    .build();
}

/**
 * A v0 transaction envelope — the pre-Protocol-13 shape, still all over the
 * chain's history. It carries a bare ed25519 key rather than a muxed account,
 * which is the part that used to make the decoder throw.
 */
function buildV0Envelope(source: Keypair) {
  const tx = new xdr.TransactionV0({
    sourceAccountEd25519: StrKey.decodeEd25519PublicKey(source.publicKey()),
    fee: 100,
    // SequenceNumber is a typedef of Int64; only the latter is in the .d.ts.
    seqNum: xdr.Int64.fromString("43"),
    timeBounds: null,
    memo: xdr.Memo.memoText(Buffer.from("prism")),
    operations: [Operation.bumpSequence({ bumpTo: "100" })],
    ext: new xdr.TransactionV0Ext(0),
  });
  return xdr.TransactionEnvelope.envelopeTypeTxV0(
    new xdr.TransactionV0Envelope({ tx, signatures: [] })
  );
}

describe("identifyXdr", () => {
  it("identifies a transaction envelope", () => {
    const envelope = buildEnvelope(Keypair.random()).toXDR();
    expect(identifyXdr(envelope)).toBe("TransactionEnvelope");
  });

  it("identifies a bare ScVal", () => {
    expect(identifyXdr(xdr.ScVal.scvSymbol("counter").toXDR("base64"))).toBe(
      "ScVal"
    );
  });

  it("identifies a ledger key", () => {
    const key = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 7) })
    );
    expect(identifyXdr(key.toXDR("base64"))).toBe("LedgerKey");
  });

  it("tolerates whitespace and newlines from a copy-paste", () => {
    const base64 = xdr.ScVal.scvU32(7).toXDR("base64");
    expect(identifyXdr(` ${base64.slice(0, 4)}\n${base64.slice(4)} `)).toBe(
      "ScVal"
    );
  });

  it("returns null for input that isn't XDR at all", () => {
    expect(identifyXdr("not valid xdr")).toBeNull();
    expect(identifyXdr("")).toBeNull();
  });

  it("rejects a truncated blob rather than matching a prefix", () => {
    const envelope = buildEnvelope(Keypair.random()).toXDR();
    const truncated = Buffer.from(envelope, "base64")
      .subarray(0, 20)
      .toString("base64");
    expect(identifyXdr(truncated)).not.toBe("TransactionEnvelope");
  });
});

describe("decodeAnyXdr", () => {
  it("summarizes a transaction envelope", () => {
    const source = Keypair.random();
    const result = decodeAnyXdr(buildEnvelope(source).toXDR());

    expect(result?.type).toBe("TransactionEnvelope");
    const fields = Object.fromEntries(
      result!.fields.map((f) => [f.label, f.value])
    );
    expect(fields["Source account"]).toBe(source.publicKey());
    expect(fields["Fee"]).toBe("100 stroops");
    expect(fields["Sequence"]).toBe("43");
    expect(fields["Memo"]).toBe("text: prism");
    expect(fields["Operations"]).toBe("bumpSequence");
  });

  it("summarizes an ScVal", () => {
    const result = decodeAnyXdr(xdr.ScVal.scvU32(99).toXDR("base64"));

    expect(result?.type).toBe("ScVal");
    const fields = Object.fromEntries(
      result!.fields.map((f) => [f.label, f.value])
    );
    expect(fields["ScVal type"]).toBe("scvU32");
    expect(fields["Value"]).toBe("99");
  });

  it("summarizes a contract data ledger key", () => {
    const contract = "CDPUJYCTPGPEGS6MBXYLEWTYSGCPVKUHCURLF2ORT3RAVL5TF5JKIAI5";
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(contract).toScAddress(),
        key: xdr.ScVal.scvSymbol("Admin"),
        durability: xdr.ContractDataDurability.persistent(),
      })
    );

    const result = decodeAnyXdr(key.toXDR("base64"));
    expect(result?.type).toBe("LedgerKey");
    const fields = Object.fromEntries(
      result!.fields.map((f) => [f.label, f.value])
    );
    expect(fields["Contract"]).toBe(contract);
    expect(fields["Storage key"]).toBe("Admin");
    expect(fields["Durability"]).toBe("persistent");
  });

  it("summarizes a v0 envelope, which carries a bare key instead of a muxed account", () => {
    const source = Keypair.random();
    const result = decodeAnyXdr(buildV0Envelope(source).toXDR("base64"));

    expect(result?.type).toBe("TransactionEnvelope");
    const fields = Object.fromEntries(
      result!.fields.map((f) => [f.label, f.value])
    );
    expect(fields["Envelope type"]).toBe("envelopeTypeTxV0");
    expect(fields["Source account"]).toBe(source.publicKey());
    expect(fields["Fee"]).toBe("100 stroops");
    expect(fields["Sequence"]).toBe("43");
    expect(fields["Memo"]).toBe("text: prism");
    expect(fields["Operations"]).toBe("bumpSequence");
  });

  it("returns null for input that isn't XDR", () => {
    expect(decodeAnyXdr("not valid xdr")).toBeNull();
  });
});

describe("decodeAnyXdr (muxed source)", () => {
  it("shows a muxed envelope source as its M address, with the base key and ID alongside", () => {
    const source = Keypair.random();
    const muxed = encodeMuxedAccount(source.publicKey(), "1234");
    const mAddress = encodeMuxedAccountToAddress(muxed);
    const envelope = xdr.TransactionEnvelope.fromXDR(
      buildEnvelope(source).toXDR(),
      "base64"
    );
    envelope.v1().tx().sourceAccount(muxed);

    const fields = Object.fromEntries(
      (decodeAnyXdr(envelope.toXDR("base64"))?.fields ?? []).map((f) => [
        f.label,
        f.value,
      ])
    );
    expect(mAddress.startsWith("M")).toBe(true);
    expect(fields["Source account"]).toBe(
      `${mAddress} (base ${source.publicKey()}, id 1234)`
    );
  });
});

describe("decodeAnyXdr (contract calls, preconditions and signatures)", () => {
  const contract = "CDPUJYCTPGPEGS6MBXYLEWTYSGCPVKUHCURLF2ORT3RAVL5TF5JKIAI5";
  const call = (fn: string) =>
    Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args: [xdr.ScVal.scvU32(7)],
        })
      ),
      auth: [],
    });

  it("lists every contract call by operation index, with the time bounds and signature count", () => {
    const source = Keypair.random();
    const tx = new TransactionBuilder(new Account(source.publicKey(), "42"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(call("deposit"))
      .addOperation(call("withdraw"))
      .setTimebounds(1700000000, 1700003600)
      .build();
    tx.sign(source);

    const fields = Object.fromEntries(
      (decodeAnyXdr(tx.toXDR())?.fields ?? []).map((f) => [f.label, f.value])
    );
    expect(fields["Contract call (operation 0)"]).toBe(
      `${contract}.deposit(7)`
    );
    expect(fields["Contract call (operation 1)"]).toBe(
      `${contract}.withdraw(7)`
    );
    expect(fields["Preconditions"]).toBe("time 1700000000 to 1700003600");
    expect(fields["Signatures"]).toBe("1");
  });
});

describe("decodeAnyXdr (fee bump result)", () => {
  it("shows the inner transaction's result code and operation results", () => {
    const inner = new xdr.InnerTransactionResult({
      feeCharged: xdr.Int64.fromString("100"),
      result: xdr.InnerTransactionResultResult.txFailed([
        xdr.OperationResult.opBadAuth(),
      ]),
      ext: new xdr.InnerTransactionResultExt(0),
    });
    const result = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString("300"),
      result: xdr.TransactionResultResult.txFeeBumpInnerFailed(
        new xdr.InnerTransactionResultPair({
          transactionHash: Buffer.alloc(32, 1),
          result: inner,
        })
      ),
      ext: new xdr.TransactionResultExt(0),
    });

    const fields = Object.fromEntries(
      (decodeAnyXdr(result.toXDR("base64"))?.fields ?? []).map((f) => [
        f.label,
        f.value,
      ])
    );
    expect(fields["Result"]).toBe("txFeeBumpInnerFailed");
    expect(fields["Inner result"]).toBe("txFailed");
    expect(fields["Operation results"]).toBe("opBadAuth");
  });
});

describe("decodeAnyXdr (account and trustline entries)", () => {
  const holder = Keypair.random();
  const issuer = Keypair.random();
  const holderId = xdr.PublicKey.publicKeyTypeEd25519(
    StrKey.decodeEd25519PublicKey(holder.publicKey())
  );
  const issuerId = xdr.PublicKey.publicKeyTypeEd25519(
    StrKey.decodeEd25519PublicKey(issuer.publicKey())
  );
  const entry = (data: xdr.LedgerEntryData) =>
    new xdr.LedgerEntry({
      lastModifiedLedgerSeq: 9,
      data,
      ext: new xdr.LedgerEntryExt(0),
    });
  const fieldMap = (e: xdr.LedgerEntry) =>
    Object.fromEntries(
      (decodeAnyXdr(e.toXDR("base64"))?.fields ?? []).map((f) => [
        f.label,
        f.value,
      ])
    );
  const usdc = xdr.TrustLineAsset.assetTypeCreditAlphanum4(
    new xdr.AlphaNum4({ assetCode: Buffer.from("USDC"), issuer: issuerId })
  );

  it("shows account ID, balance, sequence and thresholds for an account entry", () => {
    const e = entry(
      xdr.LedgerEntryData.account(
        new xdr.AccountEntry({
          accountId: holderId,
          balance: xdr.Int64.fromString("12345678901"),
          seqNum: xdr.Int64.fromString("42"),
          numSubEntries: 0,
          inflationDest: null,
          flags: 0,
          homeDomain: "",
          thresholds: Buffer.from([1, 2, 3, 4]),
          signers: [],
          ext: new xdr.AccountEntryExt(0),
        })
      )
    );
    expect(fieldMap(e)).toEqual({
      "Entry type": "account",
      "Last modified ledger": "9",
      Account: holder.publicKey(),
      Balance: "1234.5678901 XLM",
      Sequence: "42",
      Thresholds: "master 1, low 2, medium 3, high 4",
    });
  });

  it("shows account, asset, balance, limit and flags for a trustline entry", () => {
    const e = entry(
      xdr.LedgerEntryData.trustline(
        new xdr.TrustLineEntry({
          accountId: holderId,
          asset: usdc,
          balance: xdr.Int64.fromString("5000000"),
          limit: xdr.Int64.fromString("922337203685477580"),
          flags: 1,
          ext: new xdr.TrustLineEntryExt(0),
        })
      )
    );
    expect(fieldMap(e)).toEqual({
      "Entry type": "trustline",
      "Last modified ledger": "9",
      Account: holder.publicKey(),
      Asset: `USDC:${issuer.publicKey()}`,
      Balance: "0.5",
      Limit: "92233720368.547758",
      Flags: "authorized",
    });
  });

  it("shows the account and asset for a trustline key", () => {
    const key = xdr.LedgerKey.trustline(
      new xdr.LedgerKeyTrustLine({ accountId: holderId, asset: usdc })
    );
    const fields = Object.fromEntries(
      (decodeAnyXdr(key.toXDR("base64"))?.fields ?? []).map((f) => [
        f.label,
        f.value,
      ])
    );
    expect(fields).toEqual({
      "Key type": "trustline",
      Account: holder.publicKey(),
      Asset: `USDC:${issuer.publicKey()}`,
    });
  });
});

describe("getResourceUsage (restored entries)", () => {
  it("marks the read-write entries the transaction restored from the archive", () => {
    const source = Keypair.random();
    const code = (byte: number) =>
      xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, byte) })
      );
    const data = new xdr.SorobanTransactionData({
      ext: new xdr.SorobanTransactionDataExt(
        1,
        new xdr.SorobanResourcesExtV0({ archivedSorobanEntries: [1] })
      ),
      resources: new xdr.SorobanResources({
        footprint: new xdr.LedgerFootprint({
          readOnly: [code(1)],
          readWrite: [code(2), code(3)],
        }),
        instructions: 1000,
        diskReadBytes: 100,
        writeBytes: 50,
      }),
      resourceFee: xdr.Int64.fromString("500"),
    });
    const envelope = new TransactionBuilder(
      new Account(source.publicKey(), "42"),
      { fee: "100", networkPassphrase: Networks.TESTNET }
    )
      .addOperation(Operation.bumpSequence({ bumpTo: "100" }))
      .setSorobanData(data)
      .setTimeout(30)
      .build()
      .toEnvelope();

    expect(getResourceUsage(envelope)?.footprint).toEqual([
      { access: "read", label: `code ${"01".repeat(32)}` },
      { access: "write", label: `code ${"02".repeat(32)}` },
      { access: "write", label: `code ${"03".repeat(32)}`, restored: true },
    ]);
  });
});

describe("decodeAnyXdr (ledger entries)", () => {
  const contract = "CDPUJYCTPGPEGS6MBXYLEWTYSGCPVKUHCURLF2ORT3RAVL5TF5JKIAI5";
  const entry = (data: xdr.LedgerEntryData) =>
    new xdr.LedgerEntry({
      lastModifiedLedgerSeq: 5,
      data,
      ext: new xdr.LedgerEntryExt(0),
    });
  const fieldMap = (e: xdr.LedgerEntry) =>
    Object.fromEntries(
      (decodeAnyXdr(e.toXDR("base64"))?.fields ?? []).map((f) => [
        f.label,
        f.value,
      ])
    );

  it("shows contract, durability, key and value for a contractData entry", () => {
    const e = entry(
      xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: new xdr.ExtensionPoint(0),
          contract: new Address(contract).toScAddress(),
          key: xdr.ScVal.scvSymbol("Admin"),
          durability: xdr.ContractDataDurability.persistent(),
          val: xdr.ScVal.scvU32(7),
        })
      )
    );
    expect(fieldMap(e)).toEqual({
      "Entry type": "contractData",
      "Last modified ledger": "5",
      Contract: contract,
      Durability: "persistent",
      "Storage key": "Admin",
      Value: "7",
    });
  });

  it("shows the hash for a contractCode entry", () => {
    const e = entry(
      xdr.LedgerEntryData.contractCode(
        new xdr.ContractCodeEntry({
          ext: new xdr.ContractCodeEntryExt(0),
          hash: Buffer.alloc(32, 0xab),
          code: Buffer.alloc(0),
        })
      )
    );
    expect(fieldMap(e)).toEqual({
      "Entry type": "contractCode",
      "Last modified ledger": "5",
      "WASM hash": "ab".repeat(32),
    });
  });

  it("shows the key hash and live-until ledger for a ttl entry", () => {
    const e = entry(
      xdr.LedgerEntryData.ttl(
        new xdr.TtlEntry({
          keyHash: Buffer.alloc(32, 7),
          liveUntilLedgerSeq: 100,
        })
      )
    );
    expect(fieldMap(e)).toEqual({
      "Entry type": "ttl",
      "Last modified ledger": "5",
      "Key hash": "07".repeat(32),
      "Live until ledger": "100",
    });
  });
});

/** Unsigned LEB128, the length encoding WASM section headers use. */
function leb128(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining !== 0);
  return Buffer.from(bytes);
}

/**
 * Build a minimal WASM module carrying the given spec entries in a
 * "contractspecv0" custom section — the same shape soroban-sdk emits, without
 * needing a Rust toolchain to produce one.
 */
function wasmWithSpec(entries: xdr.ScSpecEntry[]): Buffer {
  const name = Buffer.from("contractspecv0");
  const body = Buffer.concat([
    leb128(name.length),
    name,
    ...entries.map((e) => Buffer.from(e.toXDR())),
  ]);
  return Buffer.concat([
    Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), // magic + version
    Buffer.from([0x00]), // custom section id
    leb128(body.length),
    body,
  ]);
}

function eventParam(
  name: string,
  type: xdr.ScSpecTypeDef,
  location: "topic" | "data"
): xdr.ScSpecEventParamV0 {
  return new xdr.ScSpecEventParamV0({
    doc: "",
    name,
    type,
    location:
      location === "topic"
        ? xdr.ScSpecEventParamLocationV0.scSpecEventParamLocationTopicList()
        : xdr.ScSpecEventParamLocationV0.scSpecEventParamLocationData(),
  });
}

/** Mirrors the showcase contract's NoteWritten event. */
function noteWrittenEntry(): xdr.ScSpecEntry {
  return xdr.ScSpecEntry.scSpecEntryEventV0(
    new xdr.ScSpecEventV0({
      doc: "Two indexed topics plus data.",
      lib: "",
      name: "NoteWritten",
      prefixTopics: ["note_written"],
      params: [
        eventParam("name", xdr.ScSpecTypeDef.scSpecTypeSymbol(), "topic"),
        eventParam("author", xdr.ScSpecTypeDef.scSpecTypeAddress(), "topic"),
        eventParam("revision", xdr.ScSpecTypeDef.scSpecTypeU32(), "data"),
      ],
      dataFormat: xdr.ScSpecEventDataFormat.scSpecEventDataFormatMap(),
    })
  );
}

/**
 * Modelled on the showcase contract's Bumped event — no indexed fields — but
 * declared single-value rather than the default map, to cover that mapping.
 */
function bumpedEntry(): xdr.ScSpecEntry {
  return xdr.ScSpecEntry.scSpecEntryEventV0(
    new xdr.ScSpecEventV0({
      doc: "",
      lib: "",
      name: "Bumped",
      prefixTopics: ["bumped"],
      params: [
        eventParam("counter", xdr.ScSpecTypeDef.scSpecTypeU32(), "data"),
      ],
      dataFormat: xdr.ScSpecEventDataFormat.scSpecEventDataFormatSingleValue(),
    })
  );
}

describe("parseContractEvents", () => {
  it("parses a declared event's name, topics, params and data format", () => {
    const [event] = parseContractEvents(wasmWithSpec([noteWrittenEntry()]));

    expect(event.name).toBe("NoteWritten");
    expect(event.prefixTopics).toEqual(["note_written"]);
    expect(event.dataFormat).toBe("map");
    expect(event.doc).toBe("Two indexed topics plus data.");
    expect(event.params).toEqual([
      { name: "name", type: "Symbol", location: "topic" },
      { name: "author", type: "Address", location: "topic" },
      { name: "revision", type: "U32", location: "data" },
    ]);
  });

  it("distinguishes the data formats", () => {
    const [event] = parseContractEvents(wasmWithSpec([bumpedEntry()]));
    expect(event.dataFormat).toBe("single-value");
    expect(event.params.every((p) => p.location === "data")).toBe(true);
  });

  it("omits an absent doc comment rather than reporting an empty string", () => {
    const [event] = parseContractEvents(wasmWithSpec([bumpedEntry()]));
    expect(event.doc).toBeUndefined();
  });

  it("reads events and functions from the same spec section", () => {
    const wasm = wasmWithSpec([noteWrittenEntry(), bumpedEntry()]);
    expect(parseContractEvents(wasm).map((e) => e.name)).toEqual([
      "NoteWritten",
      "Bumped",
    ]);
    // Function parsing must ignore the event entries, not choke on them.
    expect(parseContractSpec(wasm)).toEqual([]);
  });

  it("returns an empty array for a contract with no spec section", () => {
    const emptyModule = Buffer.from([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    expect(parseContractEvents(emptyModule)).toEqual([]);
    expect(parseContractEvents(Buffer.from("not wasm"))).toEqual([]);
  });
});

describe("matchEventSpec / labelEventTopics", () => {
  const specs: ParsedEventSpec[] = [
    {
      name: "NoteWritten",
      prefixTopics: ["note_written"],
      params: [
        { name: "name", type: "Symbol", location: "topic" },
        { name: "author", type: "Address", location: "topic" },
        { name: "revision", type: "U32", location: "data" },
      ],
      dataFormat: "map",
    },
    {
      name: "Bumped",
      prefixTopics: ["bumped"],
      params: [{ name: "counter", type: "U32", location: "data" }],
      dataFormat: "single-value",
    },
  ];

  it("matches an emitted event to its declaration by prefix topic", () => {
    const match = matchEventSpec(["note_written", "hello", "GABC"], specs);
    expect(match?.name).toBe("NoteWritten");
  });

  it("matches an event that carries only its name topic", () => {
    expect(matchEventSpec(["bumped"], specs)?.name).toBe("Bumped");
  });

  it("returns undefined for an event the contract never declared", () => {
    expect(matchEventSpec(["transfer", "GABC"], specs)).toBeUndefined();
    expect(matchEventSpec([], specs)).toBeUndefined();
  });

  it("rejects a topic count that doesn't match the declaration", () => {
    // Right prefix, wrong arity — a different event, not this one.
    expect(matchEventSpec(["note_written", "hello"], specs)).toBeUndefined();
    expect(
      matchEventSpec(["note_written", "hello", "GABC", "extra"], specs)
    ).toBeUndefined();
  });

  it("labels the topics that vary, dropping the event's name topic", () => {
    expect(
      labelEventTopics(["note_written", "hello", "GABC"], specs[0])
    ).toEqual([
      { name: "name", type: "Symbol", value: "hello" },
      { name: "author", type: "Address", value: "GABC" },
    ]);
  });

  it("labels nothing for an event with no indexed fields", () => {
    expect(labelEventTopics(["bumped"], specs[1])).toEqual([]);
  });
});

describe("base64FromQueryParam", () => {
  it("restores pluses that a query string decoded as spaces", () => {
    expect(base64FromQueryParam("AAAAAgAAAAALEDS eRmphqUKYJ")).toBe(
      "AAAAAgAAAAALEDS+eRmphqUKYJ"
    );
  });

  it("leaves a correctly percent-encoded blob untouched", () => {
    const blob = "AAAAAgAAAAALEDS+eRmphqUKYJ/w==";
    expect(base64FromQueryParam(blob)).toBe(blob);
  });

  it("leaves the other base64 characters alone", () => {
    expect(base64FromQueryParam("a/b+c=")).toBe("a/b+c=");
  });
});

describe("labelEventData", () => {
  const mapSpec: ParsedEventSpec = {
    name: "NoteWritten",
    prefixTopics: ["note_written"],
    params: [
      { name: "name", type: "Symbol", location: "topic" },
      { name: "revision", type: "U32", location: "data" },
      { name: "author", type: "Address", location: "data" },
    ],
    dataFormat: "map",
  };

  const vecSpec: ParsedEventSpec = { ...mapSpec, dataFormat: "vec" };

  const singleSpec: ParsedEventSpec = {
    name: "Bumped",
    prefixTopics: ["bumped"],
    params: [{ name: "counter", type: "U32", location: "data" }],
    dataFormat: "single-value",
  };

  it("labels a map payload by field name", () => {
    expect(labelEventData('{"revision":2,"author":"GABC"}', mapSpec)).toEqual([
      { name: "revision", type: "U32", value: "2" },
      { name: "author", type: "Address", value: "GABC" },
    ]);
  });

  it("labels a vec payload positionally, which is the only way to read one", () => {
    expect(labelEventData('[2,"GABC"]', vecSpec)).toEqual([
      { name: "revision", type: "U32", value: "2" },
      { name: "author", type: "Address", value: "GABC" },
    ]);
  });

  it("labels a single-value payload from the display string as-is", () => {
    // scValToDisplay renders scalars bare, not JSON-quoted.
    expect(labelEventData("7", singleSpec)).toEqual([
      { name: "counter", type: "U32", value: "7" },
    ]);
  });

  it("refuses a vec whose length disagrees with the declaration", () => {
    expect(labelEventData("[2]", vecSpec)).toBeNull();
    expect(labelEventData('[2,"GABC",99]', vecSpec)).toBeNull();
  });

  it("refuses a map missing a declared field rather than labelling a gap", () => {
    expect(labelEventData('{"revision":2}', mapSpec)).toBeNull();
  });

  it("refuses a payload of the wrong shape for its format", () => {
    expect(labelEventData('[2,"GABC"]', mapSpec)).toBeNull();
    expect(
      labelEventData('{"revision":2,"author":"GABC"}', vecSpec)
    ).toBeNull();
  });

  it("returns null for an unparsable payload", () => {
    expect(labelEventData("not json", mapSpec)).toBeNull();
  });

  it("returns null when the event declares no data fields", () => {
    const topicsOnly: ParsedEventSpec = {
      ...mapSpec,
      params: [{ name: "name", type: "Symbol", location: "topic" }],
    };
    expect(labelEventData("{}", topicsOnly)).toBeNull();
  });

  it("renders a nested value as JSON rather than [object Object]", () => {
    const nested: ParsedEventSpec = {
      ...singleSpec,
      dataFormat: "map",
      params: [{ name: "detail", type: "Map<Symbol, U32>", location: "data" }],
    };
    expect(labelEventData('{"detail":{"a":1}}', nested)).toEqual([
      { name: "detail", type: "Map<Symbol, U32>", value: '{"a":1}' },
    ]);
  });
});

describe("coerceArgInput with compound types", () => {
  it("coerces Vec elements to the declared element type", () => {
    const vec = coerceArgInput('["a","b"]', "Vec<Symbol>");
    expect(vec.switch().name).toBe("scvVec");
    // Inferring from JSON alone yields scvString here, which the contract rejects.
    expect(vec.vec()!.map((v) => v.switch().name)).toEqual([
      "scvSymbol",
      "scvSymbol",
    ]);
    expect(vec.vec()!.map((v) => v.sym().toString())).toEqual(["a", "b"]);
  });

  it("coerces a Vec of the widest integer type without falling back to u64", () => {
    const vec = coerceArgInput("[1,2]", "Vec<I128>");
    expect(vec.vec()!.map((v) => v.switch().name)).toEqual([
      "scvI128",
      "scvI128",
    ]);
  });

  it("handles a nested Vec", () => {
    const vec = coerceArgInput('[["a"],["b"]]', "Vec<Vec<Symbol>>");
    const inner = vec.vec()![0];
    expect(inner.switch().name).toBe("scvVec");
    expect(inner.vec()![0].switch().name).toBe("scvSymbol");
  });

  it("coerces an empty Vec", () => {
    expect(coerceArgInput("[]", "Vec<Symbol>").vec()).toEqual([]);
  });

  it("coerces Map keys and values to their declared types, in canonical order", () => {
    const map = coerceArgInput('{"b":2,"a":1}', "Map<Symbol, U32>");
    expect(map.switch().name).toBe("scvMap");
    const entries = map.map()!;
    expect(entries.map((e) => e.key().sym().toString())).toEqual(["a", "b"]);
    expect(entries.map((e) => e.val().switch().name)).toEqual([
      "scvU32",
      "scvU32",
    ]);
  });

  it("treats an empty Option as void and a filled one as its inner type", () => {
    expect(coerceArgInput("", "Option<U32>").switch().name).toBe("scvVoid");
    expect(coerceArgInput("null", "Option<U32>").switch().name).toBe("scvVoid");
    expect(coerceArgInput("5", "Option<U32>").switch().name).toBe("scvU32");
  });

  it("reports what it wanted when the input isn't the right shape", () => {
    expect(() => coerceArgInput('"a"', "Vec<Symbol>")).toThrow(
      /expects a JSON array/
    );
    expect(() => coerceArgInput("[1]", "Map<Symbol, U32>")).toThrow(
      /expects a JSON object/
    );
  });

  it("coerces tuple elements against their declared types", () => {
    const tuple = coerceArgInput('[1, "a"]', "(U32, Symbol)");
    expect(tuple.switch().name).toBe("scvVec");
    // JSON inference alone would give scvU64 and scvString here.
    expect(tuple.vec()!.map((v) => v.switch().name)).toEqual(["scvU32", "scvSymbol"]);
    expect(tuple.vec()![1].sym().toString()).toBe("a");
  });

  it("rejects a tuple whose length disagrees with the spec", () => {
    expect(() => coerceArgInput("[1]", "(U32, Symbol)")).toThrow(
      "(U32, Symbol) expects a JSON array of 2 value(s)."
    );
    expect(() => coerceArgInput('[1, "a", 2]', "(U32, Symbol)")).toThrow(
      /expects a JSON array of 2 value\(s\)/
    );
    expect(() => coerceArgInput('{"0":1}', "(U32, Symbol)")).toThrow(
      /expects a JSON array of 2 value\(s\)/
    );
  });

  it("still falls back to JSON inference for a contract's own types", () => {
    expect(coerceArgInput('{"a":1}', "SomeUdtType").switch().name).toBe(
      "scvMap"
    );
  });
});

describe("parseContractWasmSpec / build metadata", () => {
  function metaEntry(key: string, value: string) {
    return xdr.ScMetaEntry.scMetaV0(new xdr.ScMetaV0({ key, val: value }));
  }
  function envEntry(protocol: number, preRelease = 0) {
    return xdr.ScEnvMetaEntry.scEnvMetaKindInterfaceVersion(
      new xdr.ScEnvMetaEntryInterfaceVersion({
        protocol,
        preRelease,
      })
    );
  }
  function wasmWithSections(
    sections: Array<{ name: string; entries: unknown[] }>
  ): Buffer {
    const leb128 = (value: number): Buffer => {
      const bytes: number[] = [];
      let remaining = value;
      do {
        let byte = remaining & 0x7f;
        remaining >>>= 7;
        if (remaining !== 0) byte |= 0x80;
        bytes.push(byte);
      } while (remaining !== 0);
      return Buffer.from(bytes);
    };
    const parts: Buffer[] = [
      Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    ];
    for (const section of sections) {
      const name = Buffer.from(section.name);
      const body = Buffer.concat([
        leb128(name.length),
        name,
        ...section.entries.map((entry: any) => Buffer.from(entry.toXDR())),
      ]);
      parts.push(Buffer.from([0x00]));
      parts.push(leb128(body.length));
      parts.push(body);
    }
    return Buffer.concat(parts);
  }

  it("parses contractmetav0 and contractenvmetav0 metadata", () => {
    const wasm = wasmWithSections([
      {
        name: "contractmetav0",
        entries: [metaEntry("rsver", "1.80.0"), metaEntry("rssdkver", "21.2.0#abcd")],
      },
      { name: "contractenvmetav0", entries: [envEntry(21, 0)] },
      { name: "contractspecv0", entries: [] },
    ]);

    const parsed = parseContractWasmSpec(wasm);
    expect(parsed.build.meta).toEqual([
      { key: "rsver", value: "1.80.0" },
      { key: "rssdkver", value: "21.2.0#abcd" },
    ]);
    expect(parsed.build.env).toMatchObject({
      protocol: 21,
      preRelease: 0,
      interfaceVersion: "21",
    });
  });

  it("reads the spec section only once per WASM parse", () => {
    let reads = 0;
    _setSpecSectionReaderForTesting((wasm: Buffer) => {
      reads++;
      // minimal real behavior: no spec sections
      return [];
    });
    try {
      const parsed = parseContractWasmSpec(Buffer.from("not-wasm"));
      expect(parsed.functions).toEqual([]);
      expect(reads).toBe(1);
    } finally {
      _setSpecSectionReaderForTesting(null);
    }
  });
});

describe("parseContractTypes", () => {
  function structEntry() {
    return xdr.ScSpecEntry.scSpecEntryUdtStructV0(
      new xdr.ScSpecUdtStructV0({
        doc: "A stored note.",
        lib: "",
        name: "Note",
        fields: [
          new xdr.ScSpecUdtStructFieldV0({
            doc: "The note owner.",
            name: "author",
            type: xdr.ScSpecTypeDef.scSpecTypeAddress(),
          }),
          new xdr.ScSpecUdtStructFieldV0({
            doc: "",
            name: "revision",
            type: xdr.ScSpecTypeDef.scSpecTypeU32(),
          }),
        ],
      })
    );
  }

  function unionEntry() {
    return xdr.ScSpecEntry.scSpecEntryUdtUnionV0(
      new xdr.ScSpecUdtUnionV0({
        doc: "",
        lib: "",
        name: "DataKey",
        cases: [
          xdr.ScSpecUdtUnionCaseV0.scSpecUdtUnionCaseVoidV0(
            new xdr.ScSpecUdtUnionCaseVoidV0({ doc: "The administrator key.", name: "Admin" })
          ),
          xdr.ScSpecUdtUnionCaseV0.scSpecUdtUnionCaseTupleV0(
            new xdr.ScSpecUdtUnionCaseTupleV0({
              doc: "A note key.",
              name: "Note",
              type: [xdr.ScSpecTypeDef.scSpecTypeSymbol()],
            })
          ),
        ],
      })
    );
  }

  function errorEnumEntry() {
    return xdr.ScSpecEntry.scSpecEntryUdtErrorEnumV0(
      new xdr.ScSpecUdtErrorEnumV0({
        doc: "",
        lib: "",
        name: "Error",
        cases: [
          new xdr.ScSpecUdtErrorEnumCaseV0({
            doc: "The contract was not initialized.",
            name: "NotInitialized",
            value: 2,
          }),
        ],
      })
    );
  }

  it("parses a struct's fields and types", () => {
    const [def] = parseContractTypes(wasmWithSpec([structEntry()]));
    expect(def).toEqual({
      kind: "struct",
      name: "Note",
      doc: "A stored note.",
      fields: [
        { name: "author", type: "Address", doc: "The note owner." },
        { name: "revision", type: "U32", doc: undefined },
      ],
    });
  });

  it("parses both void and tuple union cases", () => {
    const [def] = parseContractTypes(wasmWithSpec([unionEntry()]));
    expect(def.kind).toBe("union");
    expect(def).toMatchObject({
      name: "DataKey",
      cases: [
        { name: "Admin", types: [], doc: "The administrator key." },
        { name: "Note", types: ["Symbol"], doc: "A note key." },
      ],
    });
  });

  it("parses an error enum's discriminants", () => {
    const [def] = parseContractTypes(wasmWithSpec([errorEnumEntry()]));
    expect(def).toMatchObject({
      kind: "error",
      name: "Error",
      cases: [{ name: "NotInitialized", value: 2, doc: "The contract was not initialized." }],
    });
  });

  it("reads type definitions alongside functions and events", () => {
    const wasm = wasmWithSpec([
      structEntry(),
      noteWrittenEntry(),
      unionEntry(),
    ]);
    expect(parseContractTypes(wasm).map((t) => t.name)).toEqual([
      "Note",
      "DataKey",
    ]);
    // The other parsers must ignore these entries rather than choke on them.
    expect(parseContractEvents(wasm).map((e) => e.name)).toEqual([
      "NoteWritten",
    ]);
    expect(parseContractSpec(wasm)).toEqual([]);
  });

  it("returns an empty array for a contract with no spec", () => {
    expect(parseContractTypes(Buffer.from("not wasm"))).toEqual([]);
  });
});

describe("coerceArgInput with the contract's own types", () => {
  const types: ParsedTypeDef[] = [
    {
      kind: "struct",
      name: "Note",
      fields: [
        { name: "author", type: "Address" },
        { name: "revision", type: "U32" },
      ],
    },
    {
      kind: "struct",
      name: "Pair",
      fields: [
        { name: "0", type: "Symbol" },
        { name: "1", type: "U32" },
      ],
    },
    {
      kind: "union",
      name: "DataKey",
      cases: [
        { name: "Admin", types: [] },
        { name: "Note", types: ["Symbol"] },
      ],
    },
    {
      kind: "enum",
      name: "Level",
      cases: [
        { name: "Zero", value: 0 },
        { name: "Low", value: 1 },
        { name: "High", value: 9 },
      ],
    },
    { kind: "error", name: "Error", cases: [{ name: "NoSuchNote", value: 4 }] },
  ];

  const address = Keypair.random().publicKey();

  it("encodes a named struct as a map of field-name symbols", () => {
    const value = coerceArgInput(
      `{"author":"${address}","revision":2}`,
      "Note",
      types
    );
    expect(value.switch().name).toBe("scvMap");
    const entries = value.map()!;
    expect(entries.map((e) => e.key().sym().toString())).toEqual([
      "author",
      "revision",
    ]);
    // Field types come from the declaration, not from JSON inference.
    expect(entries[0].val().switch().name).toBe("scvAddress");
    expect(entries[1].val().switch().name).toBe("scvU32");
  });

  it('encodes a tuple struct as a vec, not a map keyed by "0"', () => {
    const value = coerceArgInput('["a",7]', "Pair", types);
    expect(value.switch().name).toBe("scvVec");
    expect(value.vec()!.map((v) => v.switch().name)).toEqual([
      "scvSymbol",
      "scvU32",
    ]);
  });

  it("encodes a payload-free union case from its bare name", () => {
    const value = coerceArgInput("Admin", "DataKey", types);
    expect(value.switch().name).toBe("scvVec");
    expect(value.vec()!).toHaveLength(1);
    expect(value.vec()![0].sym().toString()).toBe("Admin");
  });

  it("encodes a union case with a payload, typing the payload from the declaration", () => {
    const value = coerceArgInput('{"Note":["hello"]}', "DataKey", types);
    const vec = value.vec()!;
    expect(vec[0].sym().toString()).toBe("Note");
    expect(vec[1].switch().name).toBe("scvSymbol");
    expect(vec[1].sym().toString()).toBe("hello");
  });

  it("accepts a single payload value without an array wrapper", () => {
    expect(
      coerceArgInput('{"Note":"hello"}', "DataKey", types)
        .vec()![1]
        .sym()
        .toString()
    ).toBe("hello");
  });

  it("encodes a u32 enum by case name or discriminant", () => {
    expect(coerceArgInput("High", "Level", types).u32()).toBe(9);
    expect(coerceArgInput("9", "Level", types).u32()).toBe(9);
    expect(coerceArgInput("0", "Level", types).u32()).toBe(0);
  });

  it("rejects empty enum input and lists the cases", () => {
    expect(() => coerceArgInput("", "Level", types)).toThrow(
      /Level has no case \(empty\).*Zero, Low, High/
    );
  });

  it("recurses so a struct can hold the contract's other types", () => {
    const nested: ParsedTypeDef[] = [
      ...types,
      {
        kind: "struct",
        name: "Wrapper",
        fields: [{ name: "level", type: "Level" }],
      },
    ];
    const value = coerceArgInput('{"level":"Low"}', "Wrapper", nested);
    expect(value.map()![0].val().u32()).toBe(1);
  });

  it("says what it wanted when the input doesn't fit the declaration", () => {
    expect(() => coerceArgInput('{"author":"G"}', "Note", types)).toThrow(
      /missing field\(s\): revision/
    );
    expect(() =>
      coerceArgInput('{"author":"G","revision":1,"amout":5}', "Note", types)
    ).toThrow(/unknown field\(s\): amout.*Declared fields: author, revision/);
    expect(() => coerceArgInput("Nope", "Level", types)).toThrow(
      /no case Nope/
    );
    expect(() => coerceArgInput('{"Ghost":[]}', "DataKey", types)).toThrow(
      /no case Ghost/
    );
    expect(() => coerceArgInput("Note", "DataKey", types)).toThrow(
      /takes 1 value/
    );
    expect(() =>
      coerceArgInput('{"Note":["a","b"]}', "DataKey", types)
    ).toThrow(/got 2/);
    expect(() => coerceArgInput('["a",7]', "Note", types)).toThrow(
      /expects a JSON object/
    );
  });

  it("refuses an error type as an argument", () => {
    expect(() => coerceArgInput("NoSuchNote", "Error", types)).toThrow(
      /can't be passed as an argument/
    );
  });

  it("still falls back to JSON inference when no definitions are supplied", () => {
    expect(coerceArgInput('{"a":1}', "Note").switch().name).toBe("scvMap");
  });
});

describe("decodeTransactionFailure", () => {
  /**
   * Real result XDR from testnet transaction
   * cb60cb714703a8cb6670f17104a9d683fb403b8c02bf4603e3b803cb0cdbc208 — a
   * 22-operation transaction where two manage-sell-offer operations crossed
   * the account's own offers. Using chain data rather than a hand-built
   * fixture keeps the test honest about the shape Horizon really returns.
   */
  const FAILED_RESULT_XDR =
    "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";

  /** The failure a result XDR describes, failing the test if it describes none. */
  function failureOf(resultXdr: string): TransactionFailure {
    const outcome = decodeTransactionFailure(resultXdr);
    if (outcome.status !== "failed")
      throw new Error(`expected a failure, got ${outcome.status}`);
    return outcome.failure;
  }

  /** A failed transaction result carrying the given operation results, as Horizon serves it. */
  function failedResultXdr(operations: xdr.OperationResult[]): string {
    return new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString("100"),
      result: xdr.TransactionResultResult.txFailed(operations),
      ext: new xdr.TransactionResultExt(0),
    }).toXDR("base64");
  }

  it("reports the transaction-level failure code", () => {
    expect(failureOf(FAILED_RESULT_XDR).resultCode).toBe("txFailed");
  });

  it("names each operation's own result code", () => {
    const failure = failureOf(FAILED_RESULT_XDR);
    expect(failure.operations).toHaveLength(22);
    expect(failure.operations[0].code).toBe("manageSellOfferSuccess");
  });

  it("distinguishes the operations that actually failed", () => {
    const failure = failureOf(FAILED_RESULT_XDR);
    const failed = failure.operations.filter((op) => op.failed);
    // 20 of the 22 operations succeeded and were rolled back with the rest.
    expect(failed).toHaveLength(2);
    expect(failed.map((op) => op.code)).toEqual([
      "manageSellOfferCrossSelf",
      "manageSellOfferCrossSelf",
    ]);
    expect(failed.every((op) => op.index > 0)).toBe(true);
  });

  it("reports a successful transaction as succeeded", () => {
    const success = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString("100"),
      result: xdr.TransactionResultResult.txSuccess([]),
      ext: new xdr.TransactionResultExt(0),
    });
    expect(decodeTransactionFailure(success.toXDR("base64"))).toEqual({
      status: "succeeded",
    });
  });

  it("reports a result it can't parse as undecodable, not as a success", () => {
    expect(decodeTransactionFailure("not xdr")).toEqual({
      status: "undecodable",
    });
    expect(decodeTransactionFailure("")).toEqual({ status: "undecodable" });
  });

  describe("per-operation results", () => {
    it("reads a payment's code, and the index of the payment that failed", () => {
      const failure = failureOf(
        failedResultXdr([
          xdr.OperationResult.opInner(
            xdr.OperationResultTr.payment(xdr.PaymentResult.paymentSuccess())
          ),
          xdr.OperationResult.opInner(
            xdr.OperationResultTr.payment(
              xdr.PaymentResult.paymentUnderfunded()
            )
          ),
        ])
      );
      expect(failure.operations).toEqual([
        { index: 0, code: "paymentSuccess", failed: false },
        { index: 1, code: "paymentUnderfunded", failed: true },
      ]);
    });

    it("reads an invoke-host-function call that trapped", () => {
      const failure = failureOf(
        failedResultXdr([
          xdr.OperationResult.opInner(
            xdr.OperationResultTr.invokeHostFunction(
              xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped()
            )
          ),
        ])
      );
      expect(failure.operations).toEqual([
        { index: 0, code: "invokeHostFunctionTrapped", failed: true },
      ]);
    });

    it("reads a classic failure that carries no nested operation result", () => {
      const failure = failureOf(
        failedResultXdr([xdr.OperationResult.opBadAuth()])
      );
      expect(failure.operations).toEqual([
        { index: 0, code: "opBadAuth", failed: true },
      ]);
    });
  });
});

describe("decodeTransactionFailure (fee-bump)", () => {
  const feeCharged = xdr.Int64.fromString("200");
  const paymentOk = xdr.OperationResult.opInner(
    xdr.OperationResultTr.payment(xdr.PaymentResult.paymentSuccess())
  );
  const paymentUnderfunded = xdr.OperationResult.opInner(
    xdr.OperationResultTr.payment(xdr.PaymentResult.paymentUnderfunded())
  );

  /** A fee-bump result whose inner transaction failed with the given operation results. */
  function feeBumpFailedXdr(operations: xdr.OperationResult[]): string {
    const inner = new xdr.InnerTransactionResult({
      feeCharged,
      result: xdr.InnerTransactionResultResult.txFailed(operations),
      ext: new xdr.InnerTransactionResultExt(0),
    });
    return new xdr.TransactionResult({
      feeCharged,
      result: xdr.TransactionResultResult.txFeeBumpInnerFailed(
        new xdr.InnerTransactionResultPair({ transactionHash: Buffer.alloc(32, 1), result: inner })
      ),
      ext: new xdr.TransactionResultExt(0),
    }).toXDR("base64");
  }

  it("reports the outer code, the inner code, and the operation that failed", () => {
    const outcome = decodeTransactionFailure(feeBumpFailedXdr([paymentOk, paymentUnderfunded]));
    expect(outcome).toEqual({
      status: "failed",
      failure: {
        resultCode: "txFeeBumpInnerFailed",
        innerResultCode: "txFailed",
        operations: [
          { index: 0, code: "paymentSuccess", failed: false },
          { index: 1, code: "paymentUnderfunded", failed: true },
        ],
      },
    });
  });
});

describe("decodeAnyXdr (transaction meta)", () => {
  const entry = (seq: number) =>
    new xdr.LedgerEntry({
      lastModifiedLedgerSeq: seq,
      data: xdr.LedgerEntryData.ttl(
        new xdr.TtlEntry({ keyHash: Buffer.alloc(32, seq), liveUntilLedgerSeq: 100 })
      ),
      ext: new xdr.LedgerEntryExt(0),
    });
  const contractEvent = (n: number) =>
    new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: null,
      type: xdr.ContractEventType.contract(),
      body: new xdr.ContractEventBody(
        0,
        new xdr.ContractEventV0({ topics: [], data: xdr.ScVal.scvU32(n) })
      ),
    });
  const fieldMap = (base64: string) =>
    Object.fromEntries((decodeAnyXdr(base64)?.fields ?? []).map((f) => [f.label, f.value]));

  it("summarizes a v4 meta's return value, events and ledger changes", () => {
    const meta = new xdr.TransactionMeta(4, 
      new xdr.TransactionMetaV4({
        ext: new xdr.ExtensionPoint(0),
        txChangesBefore: [xdr.LedgerEntryChange.ledgerEntryCreated(entry(1))],
        operations: [
          new xdr.OperationMetaV2({
            ext: new xdr.ExtensionPoint(0),
            changes: [xdr.LedgerEntryChange.ledgerEntryUpdated(entry(2))],
            events: [contractEvent(1), contractEvent(2)],
          }),
          new xdr.OperationMetaV2({ ext: new xdr.ExtensionPoint(0), changes: [], events: [] }),
        ],
        txChangesAfter: [xdr.LedgerEntryChange.ledgerEntryState(entry(3))],
        sorobanMeta: new xdr.SorobanTransactionMetaV2({
          ext: new xdr.SorobanTransactionMetaExt(0),
          returnValue: xdr.ScVal.scvU32(7),
        }),
        events: [
          new xdr.TransactionEvent({
            stage: xdr.TransactionEventStage.transactionEventStageAfterTx(),
            event: contractEvent(9),
          }),
        ],
        diagnosticEvents: [],
      })
    );
    expect(fieldMap(meta.toXDR("base64"))).toEqual({
      "Meta version": "v4",
      "Return value": "7",
      "Events per operation": "2, 0",
      "Transaction events": "1",
      "Ledger entry changes": "created 1, updated 1, state 1",
    });
  });

  it("keeps the v3 summary unchanged", () => {
    const meta = new xdr.TransactionMeta(3, 
      new xdr.TransactionMetaV3({
        ext: new xdr.ExtensionPoint(0),
        txChangesBefore: [],
        operations: [],
        txChangesAfter: [],
        sorobanMeta: new xdr.SorobanTransactionMeta({
          ext: new xdr.SorobanTransactionMetaExt(0),
          events: [contractEvent(1)],
          returnValue: xdr.ScVal.scvU32(7),
          diagnosticEvents: [],
        }),
      })
    );
    expect(fieldMap(meta.toXDR("base64"))).toEqual({
      "Meta version": "v3",
      Events: "1",
      "Return value": "7",
    });
  });
});

describe("scValTypeLabel", () => {
  it("tags scalars with their ScVal kind, so same-looking values stay distinct", () => {
    expect(scValTypeLabel(xdr.ScVal.scvSymbol("5"))).toBe("symbol");
    expect(scValTypeLabel(xdr.ScVal.scvString("5"))).toBe("string");
    expect(scValTypeLabel(xdr.ScVal.scvU32(5))).toBe("u32");
    expect(scValTypeLabel(xdr.ScVal.scvU64(xdr.Uint64.fromString("5")))).toBe("u64");
  });

  it("leaves the compact string unchanged for the same values", () => {
    expect(scValToDisplay(xdr.ScVal.scvSymbol("5"))).toBe("5");
    expect(scValToDisplay(xdr.ScVal.scvString("5"))).toBe("5");
    expect(scValToDisplay(xdr.ScVal.scvU32(5))).toBe("5");
    expect(scValToDisplay(xdr.ScVal.scvU64(xdr.Uint64.fromString("5")))).toBe("5");
  });
});
