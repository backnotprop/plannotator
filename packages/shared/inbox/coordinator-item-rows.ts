/**
 * A coordinator's inbox as it is read: one row a thread, however much happened there (coordinator-items.ts keeps the
 * events; the idea is Vercel board's inbox, the owner 2026-12-15). Worked out on each read, kept nowhere. Pure.
 *
 * A row is led by what the coordinator should know of the thread now: a question that still waits (one its agent cannot
 * go on without first, one already passed up last), then a failure or a stop nobody dealt with, then the newest event,
 * the end of one of its subagents only when there is nothing else.
 * Any event's id stands for its thread, so an id from an older note or page still works.
 */
import type { CoordinatorItem, CoordinatorItemFilter, CoordinatorItemKind } from "./coordinator-items";

export interface CoordinatorItemRow {
  thread: string;
  lead: CoordinatorItem;
  /** Every event of the row: the open ones, or all of them in a row that is handled. Oldest first. */
  events: CoordinatorItem[];
  /** How many of them its coordinator was never shown. */
  fresh: number;
  /** What else it came to that is new, or not dealt with: it also stopped, its PR was merged. */
  also: CoordinatorItemKind[];
  /** Open questions besides the lead. */
  questions: number;
  /** Its agent's words, newest first: every report not shown yet, so a later "All done" never hides what came before it; else the newest. */
  said: string[];
}

const saidOf = (events: readonly CoordinatorItem[]): string[] => {
  const all = [...events].reverse().filter((i) => i.said);
  const fresh = all.filter((i) => i.state === "new");
  return [...new Set((fresh.length ? fresh : all.slice(0, 1)).map((i) => i.said!))];
};

/** What the lead must not hide. A report is there by its words, the rest is only good to know. */
const ALSO: ReadonlySet<CoordinatorItemKind> = new Set(["failed", "stopped", "machine", "checks", "finished", "merged"]);
const asks = (i: CoordinatorItem) => i.kind === "question" || i.kind === "blocked";

/** `passedUp`: the question waits on the person already. */
export function itemRows(items: Iterable<CoordinatorItem>, filter: CoordinatorItemFilter = {}, passedUp: (item: CoordinatorItem) => boolean = () => false): CoordinatorItemRow[] {
  const threads = new Map<string, CoordinatorItem[]>();
  for (const item of items) {
    const mine = threads.get(item.thread);
    if (mine) mine.push(item);
    else threads.set(item.thread, [item]);
  }
  const weight = (i: CoordinatorItem) => (asks(i) ? (passedUp(i) ? 2 : i.kind === "blocked" ? 4 : 3) : i.kind === "failed" || i.kind === "stopped" ? 1 : i.kind === "subagent" ? -1 : 0);
  const words = filter.text?.trim().toLowerCase();
  const project = filter.project?.trim().toLowerCase();
  const rows: CoordinatorItemRow[] = [];
  for (const [thread, all] of threads) {
    const open = all.filter((i) => i.state !== "handled");
    const events = open.length ? open : all;
    const lead = events.reduce((a, b) => (open.length && weight(a) > weight(b) ? a : b));
    const fresh = open.filter((i) => i.state === "new").length;
    const state = open.length === 0 ? "handled" : fresh ? "new" : "seen";
    if ((filter.state ?? "open") === "open" ? state === "handled" : state !== filter.state) continue;
    if (filter.kind && lead.kind !== filter.kind) continue;
    if (filter.thread && thread !== filter.thread) continue;
    if (project && lead.project?.toLowerCase() !== project) continue;
    if (words && !events.some((i) => `${i.name}\n${i.detail}\n${i.said ?? ""}`.toLowerCase().includes(words))) continue;
    rows.push({ thread, lead, events, fresh, also: [...new Set(events.filter((i) => i.state === "new" || i.kind === "failed" || i.kind === "stopped").map((i) => i.kind))].filter((kind) => kind !== lead.kind && ALSO.has(kind)), questions: open.filter((i) => asks(i) && i !== lead).length, said: saidOf(events) });
  }
  return rows;
}
