import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import AuthorizationTree from "./AuthorizationTree";
import {
  decodeAuthorizationEntry,
  decodeSimulationAuthorizations,
} from "@/lib/xdr";

const CONTRACT_A = StrKey.encodeContract(Buffer.alloc(32, 1));
const CONTRACT_B = StrKey.encodeContract(Buffer.alloc(32, 2));

function call(
  contract: string,
  fn: string,
  subInvocations: xdr.SorobanAuthorizedInvocation[] = []
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args: [],
        })
      ),
    subInvocations,
  });
}

describe("AuthorizationTree (#447, #448)", () => {
  it("shows the signer for both AddressV2 and delegated credential fixtures", () => {
    const signerV2 = Keypair.random().publicKey();
    const signerDelegated = Keypair.random().publicKey();
    const delegate = Keypair.random().publicKey();

    const v2Entry = decodeAuthorizationEntry(
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
          new xdr.SorobanAddressCredentials({
            address: new Address(signerV2).toScAddress(),
            nonce: new xdr.Int64(1),
            signatureExpirationLedger: 1000,
            signature: xdr.ScVal.scvVoid(),
          })
        ),
        rootInvocation: call(CONTRACT_A, "transfer"),
      })
    );

    const delegatedEntry = decodeAuthorizationEntry(
      new xdr.SorobanAuthorizationEntry({
        credentials:
          xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
            new xdr.SorobanAddressCredentialsWithDelegates({
              addressCredentials: new xdr.SorobanAddressCredentials({
                address: new Address(signerDelegated).toScAddress(),
                nonce: new xdr.Int64(2),
                signatureExpirationLedger: 2000,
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
        rootInvocation: call(CONTRACT_B, "swap"),
      })
    );

    const html = renderToStaticMarkup(
      createElement(AuthorizationTree, { entries: [v2Entry, delegatedEntry] })
    );

    expect(html).toContain(signerV2);
    expect(html).toContain(signerDelegated);
    expect(html).toContain(delegate);
    expect(html).not.toContain("sorobanCredentialsAddressV2");
    expect(html).not.toContain("sorobanCredentialsAddressWithDelegates");
  });

  it("renders two sibling sub-invocations at the same depth instead of chaining them", () => {
    const signer = Keypair.random().publicKey();
    const simAuth = decodeSimulationAuthorizations([
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
          new xdr.SorobanAddressCredentials({
            address: new Address(signer).toScAddress(),
            nonce: new xdr.Int64(0),
            signatureExpirationLedger: 0,
            signature: xdr.ScVal.scvVoid(),
          })
        ),
        rootInvocation: call(CONTRACT_A, "router_swap", [
          call(CONTRACT_A, "debit"),
          call(CONTRACT_B, "credit"),
        ]),
      }),
    ]);

    const html = renderToStaticMarkup(
      createElement(AuthorizationTree, { entries: simAuth })
    );

    // No flat chain arrow; both siblings appear as direct <li> siblings inside one nested <ul>.
    expect(html).not.toContain("→");
    expect(html).toMatch(
      new RegExp(
        `${CONTRACT_A}\\.router_swap\\(\\)<ul[^>]*><li[^>]*>${CONTRACT_A}\\.debit\\(\\)</li><li[^>]*>${CONTRACT_B}\\.credit\\(\\)</li></ul>`
      )
    );
  });
});
