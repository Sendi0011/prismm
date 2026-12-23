import { describe, expect, it } from "vitest";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import {
  decodeSimulationAuthorizations,
  decodeSimulationEvents,
  decodeSimulationFootprint,
} from "./simulation";
import { describeCredentials } from "./invocation";
import { extractSacAssetDetails } from "../soroban";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

function contractFnCall(
  contract: string,
  fn: string,
  args: xdr.ScVal[] = [],
  subInvocations: xdr.SorobanAuthorizedInvocation[] = []
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args,
        })
      ),
    subInvocations,
  });
}

function addressAuthEntry(
  author: string,
  root: xdr.SorobanAuthorizedInvocation
) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(author).toScAddress(),
        nonce: new xdr.Int64(0),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation: root,
  });
}

describe("decodeSimulationAuthorizations", () => {
  it("decodes the author address and root call for a put_note call", () => {
    const author = Keypair.random().publicKey();
    const root = contractFnCall(CONTRACT_ID, "put_note", [
      new Address(author).toScVal(),
      xdr.ScVal.scvSymbol("hello"),
      xdr.ScVal.scvString("first revision"),
    ]);

    const [entry] = decodeSimulationAuthorizations([
      addressAuthEntry(author, root),
    ]);

    expect(entry.credentials).toEqual({
      kind: "address",
      address: author,
      nonce: "0",
      expirationLedger: 0,
    });
    expect(entry.root.label).toContain(`${CONTRACT_ID}.put_note(`);
    expect(entry.root.label).toContain("first revision");
    expect(entry.root.subInvocations).toEqual([]);
  });

  it("preserves sibling sub-invocations as a tree instead of flattening them into a chain", () => {
    const author = Keypair.random().publicKey();
    const root = contractFnCall(
      CONTRACT_ID,
      "swap",
      [],
      [
        contractFnCall(CONTRACT_ID, "transfer_in", [xdr.ScVal.scvU32(10)]),
        contractFnCall(CONTRACT_ID, "transfer_out", [xdr.ScVal.scvU32(20)]),
      ]
    );

    const [entry] = decodeSimulationAuthorizations([
      addressAuthEntry(author, root),
    ]);

    expect(entry.root).toEqual({
      label: `${CONTRACT_ID}.swap()`,
      subInvocations: [
        { label: `${CONTRACT_ID}.transfer_in(10)`, subInvocations: [] },
        { label: `${CONTRACT_ID}.transfer_out(20)`, subInvocations: [] },
      ],
    });
  });

  it("decodes AddressV2 and delegated credentials through the shared decoder", () => {
    const signer = Keypair.random().publicKey();
    const delegate = Keypair.random().publicKey();
    const root = contractFnCall(CONTRACT_ID, "approve");

    const v2Entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
        new xdr.SorobanAddressCredentials({
          address: new Address(signer).toScAddress(),
          nonce: new xdr.Int64(9),
          signatureExpirationLedger: 500,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: root,
    });

    const delegatedEntry = new xdr.SorobanAuthorizationEntry({
      credentials:
        xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
          new xdr.SorobanAddressCredentialsWithDelegates({
            addressCredentials: new xdr.SorobanAddressCredentials({
              address: new Address(signer).toScAddress(),
              nonce: new xdr.Int64(11),
              signatureExpirationLedger: 600,
              signature: xdr.ScVal.scvVoid(),
            }),
            delegates: [
              new xdr.SorobanDelegateSignature({
                address: new Address(delegate).toScAddress(),
                signature: xdr.ScVal.scvVoid(),
                nestedDelegates: [],
              }),
            ],
          })
        ),
      rootInvocation: root,
    });

    const [decodedV2, decodedDelegated] = decodeSimulationAuthorizations([
      v2Entry,
      delegatedEntry,
    ]);

    expect(describeCredentials(decodedV2.credentials)).toContain(signer);
    expect(describeCredentials(decodedDelegated.credentials)).toContain(signer);
    expect(describeCredentials(decodedDelegated.credentials)).toContain(
      delegate
    );
  });
});

describe("decodeSimulationEvents", () => {
  it("decodes a contract's Bumped event and drops non-contract events", () => {
    const contractEvent = new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: new Address(CONTRACT_ID).toBuffer() as unknown as xdr.Hash,
      type: xdr.ContractEventType.contract(),
      body: new xdr.ContractEventBody(
        0,
        new xdr.ContractEventV0({
          topics: [xdr.ScVal.scvSymbol("bumped")],
          data: xdr.ScVal.scvU32(7),
        })
      ),
    });
    const systemEvent = new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: null,
      type: xdr.ContractEventType.system(),
      body: new xdr.ContractEventBody(
        0,
        new xdr.ContractEventV0({ topics: [], data: xdr.ScVal.scvVoid() })
      ),
    });

    const events = decodeSimulationEvents(
      [
        new xdr.DiagnosticEvent({
          inSuccessfulContractCall: true,
          event: systemEvent,
        }),
        new xdr.DiagnosticEvent({
          inSuccessfulContractCall: true,
          event: contractEvent,
        }),
      ],
      CONTRACT_ID
    );

    expect(events).toHaveLength(1);
    expect(events[0].contractId).toBe(CONTRACT_ID);
    expect(events[0].topic).toEqual(["bumped"]);
    expect(events[0].value).toBe("7");
  });
});

describe("decodeSimulationFootprint", () => {
  it("returns read/write keys and byte figures using the shared ledger-key labeller", () => {
    const key = new xdr.LedgerKeyContractData({
      contract: new Address(CONTRACT_ID).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    });
    const resources = new xdr.SorobanResources({
      footprint: new xdr.LedgerFootprint({
        readOnly: [],
        readWrite: [xdr.LedgerKey.contractData(key)],
      }),
      instructions: 1234,
      diskReadBytes: 10,
      writeBytes: 20,
    });

    const footprint = decodeSimulationFootprint(resources);

    expect(footprint.readBytes).toBe(10);
    expect(footprint.writeBytes).toBe(20);
    expect(footprint.readOnly).toEqual([]);
    expect(footprint.readWrite).toEqual([`${CONTRACT_ID} — __instance__`]);
  });
});

describe("extractSacAssetDetails", () => {
  function metadataEntry(name: string, symbol: string, decimal: number) {
    return new xdr.ScMapEntry({
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("METADATA")]),
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("decimal"),
          val: xdr.ScVal.scvU32(decimal),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("name"),
          val: xdr.ScVal.scvString(name),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("symbol"),
          val: xdr.ScVal.scvString(symbol),
        }),
      ]),
    });
  }

  it("reads the native SAC metadata map", () => {
    expect(extractSacAssetDetails([metadataEntry("native", "XLM", 7)])).toEqual(
      {
        name: "native",
        symbol: "XLM",
        decimals: 7,
      }
    );
  });

  it("keeps the issuer from an issued asset's name", () => {
    const issuer = Keypair.random().publicKey();
    const details = extractSacAssetDetails([
      metadataEntry(`USDC:${issuer}`, "USDC", 7),
    ]);
    expect(details?.name).toBe(`USDC:${issuer}`);
    expect(details?.symbol).toBe("USDC");
    expect(details?.decimals).toBe(7);
  });
});
