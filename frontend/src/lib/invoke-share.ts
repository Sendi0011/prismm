/**
 * Helpers for sharing an invoke simulation: a URL that restores the selected
 * function and argument values, and the equivalent stellar CLI command.
 */

/** Argument values longer than this are left out of a shared link. */
export const MAX_SHARED_ARG_LENGTH = 512;

const FN_PARAM = "fn";
const ARG_PREFIX = "arg.";

export interface ShareQuery {
  query: string;
  /** Argument names whose values were too long to put in the link. */
  omitted: string[];
}

export function buildShareQuery(
  fn: string,
  values: Record<string, string>
): ShareQuery {
  const params = new URLSearchParams();
  params.set(FN_PARAM, fn);
  const omitted: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    if (value === "") continue;
    if (value.length > MAX_SHARED_ARG_LENGTH) {
      omitted.push(name);
      continue;
    }
    params.set(ARG_PREFIX + name, value);
  }
  return { query: params.toString(), omitted };
}

export function parseShareQuery(search: string): {
  fn?: string;
  values: Record<string, string>;
} {
  const params = new URLSearchParams(search);
  const values: Record<string, string> = {};
  params.forEach((value, key) => {
    if (key.startsWith(ARG_PREFIX))
      values[key.slice(ARG_PREFIX.length)] = value;
  });
  return { fn: params.get(FN_PARAM) ?? undefined, values };
}

/** Quote one shell word for POSIX shells; plain words are left bare. */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * The `stellar contract invoke` command for a call. Empty arguments are
 * omitted, so optional (Option<T>) parameters stay unset.
 */
export function buildStellarInvokeCommand({
  contractId,
  network,
  fn,
  args,
}: {
  contractId: string;
  network: string;
  fn: string;
  args: { name: string; value: string }[];
}): string {
  const words = [
    "stellar",
    "contract",
    "invoke",
    "--id",
    contractId,
    "--network",
    network,
    "--",
    fn,
  ];
  for (const arg of args) {
    if (arg.value.trim() === "") continue;
    words.push(`--${arg.name}`, arg.value);
  }
  return words.map(shellQuote).join(" ");
}
