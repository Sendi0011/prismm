import { describeCredentials } from "@/lib/auth-credentials";
import type { AuthorizationEntry, AuthorizedInvocationNode } from "@/types";

interface Props {
  entries: AuthorizationEntry[];
  /** Extra classes on the outer container (e.g. a bottom divider on the tx page). */
  className?: string;
  /** Heading style — `text-sm` on the transaction page, `text-xs` inside InvokeTool. */
  headingClassName?: string;
}

/**
 * Who authorized a call, and the call tree each authorization covers.
 * Shared by the transaction page and the simulation panel so nested and
 * sibling sub-invocations render at their real tree depth everywhere.
 */
export default function AuthorizationTree({
  entries,
  className,
  headingClassName = "text-prism-muted text-sm mb-2",
}: Props) {
  return (
    <div className={className}>
      <p className={headingClassName}>Authorization</p>
      <ul className="space-y-3">
        {entries.map((entry, i) => (
          <li key={i} className="text-xs">
            <p className="text-prism-muted break-all">
              Authorized by{" "}
              <span className="font-mono">
                {describeCredentials(entry.credentials)}
              </span>
            </p>
            <ul className="mt-1 space-y-1">
              <AuthorizedCall node={entry.root} />
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One call in an authorization tree, with the contract-to-contract calls it made nested under it. */
function AuthorizedCall({ node }: { node: AuthorizedInvocationNode }) {
  return (
    <li className="font-mono break-all">
      {node.label}
      {node.subInvocations.length > 0 && (
        <ul className="mt-1 ml-4 space-y-1 list-disc">
          {node.subInvocations.map((child, i) => (
            <AuthorizedCall key={i} node={child} />
          ))}
        </ul>
      )}
    </li>
  );
}
