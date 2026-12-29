/**
 * The batch: the one note the Inbox's watch writes for a coordinator about its threads (docs/agent-guides/
 * inbox-coordinator.md). It says what came into the coordinator's own inbox since the last one: counts first, then the
 * few threads worth a look, then what is not shown. Its size is the same for ten events and for two thousand. Pure.
 *
 * - What makes a batch go (`batchCauses`): something its threads came to. A merge, passing checks, an opened PR and the
 *   person's answers or words are counted in the next batch and never make one go.
 * - The pace (`batchDue`): `COORDINATOR_BATCH_GAP_MS` after the last one, or the longer gap while batches keep coming
 *   full. The first news after a quiet stretch waits a minute, so what comes together goes together. An agent that
 *   cannot go on breaks the gap: after 1 minute, then 2, 4 and so on, up to the gap.
 */
import type { CoordinatorItem, CoordinatorItemKind } from "./coordinator-items";
import type { CoordinatorItemRow } from "./coordinator-item-rows";
import { inItemOrder, itemCounts, rowLine, type ItemWaits } from "./coordinator-item-words";
import { COORDINATOR_WATCH_CLOSING } from "./coordinator-watch-words";

export const COORDINATOR_BATCH_GAP_MS = 5 * 60_000;
/** The gap while batches keep coming full. */
export const COORDINATOR_BATCH_FULL_GAP_MS = 10 * 60_000;
/** Full batches in a row after which the gap grows; one that is not full shrinks it again. */
export const COORDINATOR_BATCH_FULL_AFTER = 2;
/** What comes within this of the first news goes in the same batch. */
export const COORDINATOR_BATCH_GATHER_MS = 60_000;
/** Threads a batch shows. */
export const COORDINATOR_BATCH_LINES = 8;
/** The longest its threads' lines are together: fewer are shown before it is longer. */
export const COORDINATOR_BATCH_CHARS = 1_500;
/** What one line quotes at most: a thread's name, and what it asks or failed on. The inbox has them longer. */
const NAME = 50;
const DETAIL = 120;

const CAUSES: ReadonlySet<CoordinatorItemKind> = new Set(["blocked", "question", "failed", "stopped", "finished", "report", "silent", "stale", "idle", "checks", "machine", "limit", "message", "handed", "back", "closed"]);
/** An agent that cannot go on, work that may be lost, or a question of the coordinator's that closed unanswered. */
const BREAKS_GAP: ReadonlySet<CoordinatorItemKind> = new Set(["blocked", "failed", "stopped", "machine", "closed"]);

/** Another coordinator's news waits for a batch that goes anyway; its question or answer makes one go. */
export const causesBatch = (item: Pick<CoordinatorItem, "kind" | "letter">) => (item.kind === "coordinator" ? item.letter !== "news" : CAUSES.has(item.kind));
export const batchCauses = (items: readonly CoordinatorItem[]): CoordinatorItem[] => items.filter(causesBatch);
export const breaksBatchGap = (item: Pick<CoordinatorItem, "kind">) => BREAKS_GAP.has(item.kind);

/** The pace as the record keeps it: full batches in a row, and how often the gap was broken lately. */
export interface CoordinatorBatchPace {
  full: number;
  early: number;
}

/** `every`: the gap the coordinator set itself; it decides then. */
export const batchGap = (pace: CoordinatorBatchPace, every: number | null = null) => every ?? (pace.full >= COORDINATOR_BATCH_FULL_AFTER ? COORDINATOR_BATCH_FULL_GAP_MS : COORDINATOR_BATCH_GAP_MS);

/** When the next batch goes (ms). `urgent`: what makes it go breaks the gap. `first`: when its oldest cause happened. */
export function batchDue(input: { last: number | null; first: number; urgent: boolean; pace: CoordinatorBatchPace; every?: number | null }): number {
  if (input.last === null) return input.urgent ? input.first : input.first + COORDINATOR_BATCH_GATHER_MS;
  const gap = batchGap(input.pace, input.every);
  if (input.urgent) return input.last + Math.min(gap, COORDINATOR_BATCH_GATHER_MS * 2 ** input.pace.early);
  return Math.max(input.last + gap, input.first + COORDINATOR_BATCH_GATHER_MS);
}

/** The pace after a batch. A gap broken again soon after the last time is broken more slowly; a quiet stretch starts anew. */
export function nextBatchPace(pace: CoordinatorBatchPace, batch: { full: boolean; urgent: boolean; since: number | null; every?: number | null }): CoordinatorBatchPace {
  const gap = batchGap(pace, batch.every);
  const quiet = batch.since === null || batch.since >= 2 * gap;
  const early = quiet ? 0 : pace.early;
  return { full: batch.full ? Math.min(pace.full + 1, COORDINATOR_BATCH_FULL_AFTER) : 0, early: batch.urgent ? Math.min(early + 1, 4) : Math.max(0, early - 1) };
}

const short = (text: string, max: number) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
};

interface Line {
  text: string;
  rows: CoordinatorItemRow[];
}

/** Threads with the same failure are one line: it is one thing to look at, however many it stopped. */
function grouped(rows: readonly CoordinatorItemRow[]): CoordinatorItemRow[][] {
  const groups = new Map<string, CoordinatorItemRow[]>();
  for (const row of rows) {
    const key = row.lead.kind === "failed" && row.lead.detail ? `failed\n${row.lead.detail}` : row.thread;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

const n = (count: number) => count.toLocaleString("en-US");
const tally = (rows: readonly CoordinatorItemRow[], of: (row: CoordinatorItemRow) => string, max: number) => {
  const by = new Map<string, number>();
  for (const row of rows) by.set(of(row), (by.get(of(row)) ?? 0) + 1);
  const all = [...by].sort((a, b) => b[1] - a[1]);
  const rest = all.slice(max);
  return [...all.slice(0, max).map(([name, count]) => `${name} ${n(count)}`), ...(rest.length ? [`${n(rest.length)} more ${n(rest.reduce((sum, [, count]) => sum + count, 0))}`] : [])].join(", ");
};
/** The first words of a text as the search takes them, safe in a shell: no quote, sign or cut word. */
const searchWords = (text: string) => `"${(/^[\p{L}\p{N} .,:/_'-]{1,60}/u.exec(text.replace(/^[^\p{L}\p{N}]+/u, ""))?.[0] ?? "").replace(/\s+\S*$/, (tail) => (text.length > 60 ? "" : tail)).trim()}"`;
const plain = (text: string) => text.replace(/["()[\],;]/g, "");

export interface CoordinatorBatch {
  body: string;
  /** The events its lines showed. */
  shown: number[];
  /** Threads it showed. */
  threads: string[];
  /** Something that makes a batch go is not shown. */
  full: boolean;
}

/**
 * `rows`: the threads with something new since the last batch. `events`: how many new events those are. `older`: threads
 * not handled and not in it. `goals`: the goals to check, when there are some. `asks`: the asks line, when there is one. `silenced`: the events it chose not to hear of.
 */
export function coordinatorBatch(input: { rows: readonly CoordinatorItemRow[]; events: number; older: number; since: string; now: number; waits: (item: CoordinatorItem) => ItemWaits | null; place: (thread: string) => string | null; asks?: string | null; goals?: string | null; /** Where it slipped since the last note (`coordinatorSlipLine`). */ slip?: string | null; checklist?: string | null; silenced?: readonly CoordinatorItem[] }): CoordinatorBatch {
  const { rows, now } = input;
  const older = input.older ? `${n(input.older)} older ${input.older === 1 ? "thread" : "threads"} not handled.` : "";
  const nothing = `Batch since ${input.since}: nothing new in your threads.${older ? ` ${older}` : ""}`;
  // The goals that look settled go right under the head line, before the threads (coordinator-goal-flags.ts).
  if (rows.length === 0) return { body: [...(input.goals ? [nothing, input.goals, ...(input.asks ? [input.asks] : [])] : [input.asks || nothing]), ...(input.slip ? [input.slip] : []), ...(input.checklist ? [input.checklist] : []), "", COORDINATOR_WATCH_CLOSING].join("\n"), shown: [], threads: [], full: false };
  const byLead = new Map(rows.map((row) => [row.lead.n, row]));
  const groups = grouped(inItemOrder(rows.map((row) => row.lead)).map((lead) => byLead.get(lead.n)!));
  const lines: Line[] = groups.map((group) => {
    const whole = group[0]!;
    const row = { ...whole, lead: { ...whole.lead, name: short(whole.lead.name, NAME), detail: short(whole.lead.detail, DETAIL) } };
    if (group.length === 1) return { text: rowLine(row, now, { place: input.place(row.thread), waits: input.waits(row.lead) }), rows: group };
    return { text: `${rowLine({ ...row, said: [] }, now, { place: input.place(row.thread) })} ${n(group.length - 1)} more failed with the same words (${tally(group, (r) => plain(r.lead.project ?? "no project"), 3)}): plannotator inbox coordinator inbox --text ${searchWords(whole.lead.detail)}`, rows: group };
  });
  // One of each kind first, then a second of those that wait on someone, so no kind crowds the others out; then in order.
  const taken = new Map<CoordinatorItemKind, number>();
  const turns = lines.map((line) => {
    const { lead } = line.rows[0]!;
    const { kind } = lead;
    const turn = (taken.get(kind) ?? 0) + 1;
    taken.set(kind, turn);
    return { line, turn: causesBatch(lead) && (turn === 1 || (turn === 2 && (kind === "question" || BREAKS_GAP.has(kind)))) ? turn : 3 };
  });
  const picked = new Set<Line>();
  let size = 0;
  for (const { line } of turns.sort((a, b) => a.turn - b.turn)) {
    if (picked.size >= COORDINATOR_BATCH_LINES || (picked.size > 0 && size + line.text.length > COORDINATOR_BATCH_CHARS)) break;
    picked.add(line);
    size += line.text.length + 1;
  }
  const shown = lines.filter((line) => picked.has(line));
  const left = lines.filter((line) => !picked.has(line)).flatMap((line) => line.rows);
  // A plan's limit and another coordinator's words are no thread.
  const threads = rows.filter((row) => row.lead.kind !== "limit" && row.lead.kind !== "coordinator").length;
  const head = `Batch since ${input.since}: ${threads ? `${n(threads)} ${threads === 1 ? "thread" : "threads"}, ` : ""}${n(input.events)} new ${input.events === 1 ? "event" : "events"}. ${itemCounts(rows.map((row) => row.lead))}.`;
  return {
    body: [
      head,
      ...(input.goals ? [input.goals] : []),
      ...(input.slip ? [input.slip] : []),
      ...(input.checklist ? [input.checklist] : []),
      ...(input.asks ? [input.asks] : []),
      "",
      ...shown.map((line) => line.text),
      ...(left.length ? [`Not shown: ${itemCounts(left.map((row) => row.lead))}. By project: ${tally(rows, (row) => plain(row.lead.project ?? "none"), 4)}. Read them: plannotator inbox coordinator inbox --state new`] : []),
      ...(input.silenced?.length ? [`Silenced by you: ${itemCounts(input.silenced)}.`] : []),
      ...(older ? [`${older} Every one: plannotator inbox coordinator inbox`] : []),
      "",
      COORDINATOR_WATCH_CLOSING,
    ].join("\n"),
    // Of a group only the failure they share is shown; what else its other threads did stays new.
    shown: shown.flatMap((line) => line.rows.flatMap((row, i) => (i === 0 && line.rows.length === 1 ? row.events : [row.lead]).map((item) => item.n))),
    threads: shown.flatMap((line) => line.rows.map((row) => row.thread)),
    full: left.some((row) => causesBatch(row.lead)),
  };
}
