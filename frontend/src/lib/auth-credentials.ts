import type { AuthorizationCredentials } from "@/types";

/**
 * One line saying who signed an authorization entry.
 *
 * Kept separate from `lib/xdr/` so client components (such as the shared
 * AuthorizationTree used by the transaction page and simulation panel) can
 * format credentials without pulling `@stellar/stellar-sdk` into the browser.
 */
export function describeCredentials(
  credentials: AuthorizationCredentials
): string {
  switch (credentials.kind) {
    case "sourceAccount":
      return "transaction source account";
    case "address": {
      const details: string[] = [];
      if (credentials.variant === "v2") {
        details.push("v2");
      } else if (credentials.variant === "delegated") {
        details.push(
          credentials.delegates?.length
            ? `delegated via ${credentials.delegates.join(", ")}`
            : "delegated"
        );
      }
      details.push(
        `nonce ${credentials.nonce}`,
        `expires at ledger ${credentials.expirationLedger}`
      );
      return `${credentials.address} (${details.join(", ")})`;
    }
    case "other":
      return credentials.type;
  }
}
