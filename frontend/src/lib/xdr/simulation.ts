// Decoders for the read-only simulation payload returned by Soroban RPC.
//
// Like the rest of the XDR helpers, this stays on the server side of the
// server-action boundary: the SDK's XDR machinery never reaches the browser.
import { Address, xdr } from "@stellar/stellar-sdk";
import type {
  AuthorizationEntry,
  ContractEvent,
  SimulationFootprint,
} from "@/types";
import { scValToDisplay, scValTypeLabel } from "./display";
import { decodeAuthorizationEntry } from "./invocation";
import { describeLedgerKey } from "./ledger-key";

/**
 * Decode simulation `result.auth` entries into the same authorization tree
 * shape the transaction page renders, reusing `decodeAuthorizationEntry`.
 */
export function decodeSimulationAuthorizations(
  auth: xdr.SorobanAuthorizationEntry[]
): AuthorizationEntry[] {
  return auth.map((entry) => {
    try {
      return decodeAuthorizationEntry(entry);
    } catch {
      return {
        credentials: { kind: "other", type: "(unparseable authorization)" },
        root: { label: "(unparseable invocation)", subInvocations: [] },
      };
    }
  });
}

/**
 * Decode the contract events a simulation emitted. Diagnostic events also
 * contain system/diagnostic entries, which we drop — only `contract` events
 * are meaningful to the Explorer's event log.
 *
 * A simulation has no transaction hash, ledger or close time, so those fields
 * are left empty; EventLog is told not to render them for simulated events.
 */
export function decodeSimulationEvents(
  diagnostics: xdr.DiagnosticEvent[],
  fallbackContractId: string
): ContractEvent[] {
  const events: ContractEvent[] = [];
  diagnostics.forEach((diagnostic, i) => {
    try {
      const event = diagnostic.event();
      if (event.type().name !== "contract") return;
      const body = event.body().v0();
      const contractId = event.contractId()
        ? Address.contract(event.contractId() as unknown as Buffer).toString()
        : fallbackContractId;
      events.push({
        id: `sim-${i}`,
        contractId,
        type: event.type().name,
        topic: body.topics().map(scValToDisplay),
        topicTypes: body.topics().map(scValTypeLabel),
        value: scValToDisplay(body.data()),
        valueType: scValTypeLabel(body.data()),
        txHash: "",
        ledger: 0,
        timestamp: "",
      });
    } catch {
      // A single malformed diagnostic event shouldn't hide the rest.
    }
  });
  return events;
}

/** Decode a simulation's Soroban resources into the figures the UI displays. */
export function decodeSimulationFootprint(
  resources: xdr.SorobanResources
): SimulationFootprint {
  const footprint = resources.footprint();
  return {
    readOnly: footprint.readOnly().map(describeLedgerKey),
    readWrite: footprint.readWrite().map(describeLedgerKey),
    readBytes: resources.diskReadBytes(),
    writeBytes: resources.writeBytes(),
  };
}
