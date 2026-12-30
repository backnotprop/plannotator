/**
 * The coordinator's long lists (`list`, `person`, `asks`, `agents`; docs/agent-guides/inbox-coordinator.md "Long
 * answers"): at 1,000 threads a whole list is a fifth of an agent's memory, so one is counts, a page of the rows that
 * matter first, and the command for the next page. A list that fits one page reads as it always did. `--json` is whole.
 */
import { itemFilterFlags } from "./coordinator-item-words";
import { InboxError } from "./schema";

/** The most rows and characters of one page. One long row is never cut: it is a page of its own. */
export const COORDINATOR_PAGE_ROWS = 50;
export const COORDINATOR_PAGE_CHARS = 9_000;

export interface CoordinatorPageRow {
  id: string;
  text: string;
  /** Lower comes first on a list of more than one page; rows of one rank keep their order. */
  rank?: number;
}

export type CoordinatorPage = { ok: true; lines: string[]; /** It starts the list. */ first: boolean; /** It is all of it. */ whole: boolean } | { ok: false };

/** `ok: false`: `after` is not in the list now. `command`: the list's own, without `plannotator inbox coordinator`. */
export function coordinatorPage(rows: readonly CoordinatorPageRow[], input: { command: string; filter?: { state?: string; project?: string; text?: string }; after?: string; counts: () => string }): CoordinatorPage {
  const fits = (from: readonly CoordinatorPageRow[]) => {
    let chars = 0;
    let count = 0;
    for (const row of from) {
      chars += row.text.length + 1;
      if (count > 0 && (count >= COORDINATOR_PAGE_ROWS || chars > COORDINATOR_PAGE_CHARS)) break;
      count += 1;
    }
    return count;
  };
  if (input.after === undefined && fits(rows) === rows.length) return { ok: true, lines: rows.map((row) => row.text), first: true, whole: true };
  const ordered = rows.map((row, i) => ({ row, i })).sort((a, b) => (a.row.rank ?? 0) - (b.row.rank ?? 0) || a.i - b.i).map(({ row }) => row);
  const at = input.after === undefined ? -1 : ordered.findIndex((row) => row.id === input.after);
  if (input.after !== undefined && at < 0) return { ok: false };
  const rest = ordered.slice(at + 1);
  const page = rest.slice(0, fits(rest));
  const left = rest.length - page.length;
  const flags = itemFilterFlags((input.filter ?? {}) as Parameters<typeof itemFilterFlags>[0]);
  return {
    ok: true,
    first: at < 0,
    whole: false,
    lines: [
      ...(at < 0 ? [input.counts()] : []),
      ...page.map((row) => row.text),
      left > 0 ? `${left.toLocaleString("en-US")} more: plannotator inbox coordinator ${input.command}${flags} --after ${page.at(-1)!.id}` : "That is the end of the list.",
    ],
  };
}

/** The page's lines. Refused when the row to go on from left the list, so nothing is skipped unseen. */
export function coordinatorPageLines(page: CoordinatorPage, after: string | undefined, command: string): string[] {
  if (!page.ok) throw new InboxError("not_in_list", `${after} is not in this list now. Start it again: plannotator inbox coordinator ${command}.`);
  return page.lines;
}

/** "600 working, 200 stuck": the most first; zeros left out. `max`: the rest as one number. */
export function tallyWords(values: readonly string[], max = 8): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const all = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const rest = all.slice(max).reduce((sum, [, count]) => sum + count, 0);
  return [...all.slice(0, max).map(([name, count]) => `${count.toLocaleString("en-US")} ${name}`), ...(rest ? [`${rest.toLocaleString("en-US")} in others`] : [])].join(", ");
}

/** A name, a line or a question holds these words, whatever their case. */
export const holdsWords = (words: string | undefined, ...texts: (string | null | undefined)[]) => {
  const wanted = words?.trim().toLowerCase();
  return !wanted || texts.some((text) => text?.toLowerCase().includes(wanted));
};
