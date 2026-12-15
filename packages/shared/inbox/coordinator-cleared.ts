/**
 * The summary lines the person cleared (docs/agent-guides/inbox-coordinator.md): a coordinator's "since you were last
 * here" lines are its own, but the person may clear one, or all, from the window. A cleared line is not drawn, and it
 * stays cleared while the summary keeps it: a rewrite with a line of the same words still does not draw it; a line with
 * other words is new and shows. A clear goes with its line: a summary without the line drops it (no summary, every
 * clear), so the same words written again later (something new happened) show. Pure, so the file store, its routes,
 * the commands and the window share it.
 *
 * Same words: the line's text after the record's cleaning (`cleanLine`: control characters out, line breaks and runs of
 * space folded to one space, trimmed), without a leading list marker (`withoutListMarker`: "- Merged #212" is
 * "Merged #212"), Unicode NFC, every run of white space as one space, and letter case folded. Nothing else: a changed
 * number or word is a new line.
 *
 * Bounded at `COORDINATOR_CLEARED_MAX`: past it, the oldest clears whose line is no longer in the summary go first. A
 * clear that hides a line in the summary now is never dropped (the summary has at most 8 lines).
 */
import { cleanLine, COORDINATOR_CAPS, withoutListMarker } from "./coordinator-fields";
import type { InboxCoordinatorCleared } from "./coordinator-types";

/** Clears kept per coordinator. */
export const COORDINATOR_CLEARED_MAX = 40;

/** The line's text as kept: cleaned to one line, cut at the summary's cap; null when nothing is left. */
export const clearedText = (value: unknown): string | null => cleanLine(value, COORDINATOR_CAPS.summary);

/** What two lines are compared by: cleaned, white space folded, case folded. */
export function clearedKey(value: unknown): string | null {
  const text = clearedText(value);
  const words = text ? withoutListMarker(text) : "";
  return words ? words.normalize("NFC").replace(/\s+/g, " ").toLowerCase() : null;
}

/** The summary's lines, each without a list marker the agent wrote (one kept from before the summary verb took them off), blank ones skipped. */
export const summaryLinesOf = (summary: { text: string } | null | undefined): string[] => (summary?.text ?? "").split("\n").map(withoutListMarker).filter((line) => line.trim());

/** The summary's lines the person did not clear, in order. */
export function summaryLinesShown(summary: { text: string } | null | undefined, cleared: readonly InboxCoordinatorCleared[] | null | undefined): string[] {
  const gone = new Set((cleared ?? []).map((c) => clearedKey(c.text)));
  return summaryLinesOf(summary).filter((line) => !gone.has(clearedKey(line)));
}

/**
 * The clears, bounded: one per line (the newest clear of the same words kept), newest last; past the most kept, the
 * oldest whose line is not in `summary` fall off first.
 */
export function boundedCleared(cleared: readonly InboxCoordinatorCleared[], summary: { text: string } | null | undefined): InboxCoordinatorCleared[] {
  const byKey = new Map<string, InboxCoordinatorCleared>();
  for (const c of cleared) {
    const key = clearedKey(c.text);
    if (!key) continue;
    byKey.delete(key);
    byKey.set(key, c);
  }
  const all = [...byKey.values()];
  let over = all.length - COORDINATOR_CLEARED_MAX;
  if (over <= 0) return all;
  const showing = new Set(summaryLinesOf(summary).map(clearedKey));
  const drop = new Set<InboxCoordinatorCleared>();
  for (const c of all) {
    if (over <= 0) break;
    if (showing.has(clearedKey(c.text))) continue;
    drop.add(c);
    over -= 1;
  }
  const kept = all.filter((c) => !drop.has(c));
  return over > 0 ? kept.slice(over) : kept;
}

/** The clears whose line is in `summary`: a new summary keeps only those (a line it dropped, written again later, shows). */
export function clearedStillIn(cleared: readonly InboxCoordinatorCleared[], summary: { text: string } | null | undefined): InboxCoordinatorCleared[] {
  const lines = new Set(summaryLinesOf(summary).map(clearedKey));
  return cleared.filter((c) => lines.has(clearedKey(c.text)));
}

/** Clears read from the file, leniently: an entry that is not one is skipped; then bounded. */
export function clearedOf(value: unknown, summary: { text: string } | null | undefined): InboxCoordinatorCleared[] {
  if (!Array.isArray(value)) return [];
  const read: InboxCoordinatorCleared[] = [];
  for (const raw of value) {
    const c = raw as Partial<InboxCoordinatorCleared> | null;
    if (!c || typeof c !== "object" || typeof c.at !== "string" || !Number.isFinite(Date.parse(c.at))) continue;
    const text = clearedText(c.text);
    if (text) read.push({ text, at: c.at });
  }
  return boundedCleared(read, summary);
}

/** The clears with `lines` added, cleared at `at`. */
export function withCleared(cleared: readonly InboxCoordinatorCleared[] | null | undefined, lines: readonly string[], at: string, summary: { text: string } | null | undefined): InboxCoordinatorCleared[] {
  const added = lines.map(clearedText).filter((text): text is string => !!text).map((text) => ({ text, at }));
  return boundedCleared([...(cleared ?? []), ...added], summary);
}
