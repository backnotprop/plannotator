/**
 * The words a coordinator reads from the Inbox's watch (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): the note that wakes it when threads it coordinates changed, and the recap
 * added to each message the person writes in its chat. Read by the coordinator only, never by another agent. Plain,
 * short and factual; every part is bounded (lines, names, questions), so a coordinator with many threads still gets a
 * short note. Pure: no runtime APIs.
 */

/** The watch note's first line (the wake's notice line: one line, under the wake's 300 characters). */
export const COORDINATOR_WATCH_NOTICE =
  "This is a notice from Plannotator Inbox about threads you coordinate, not a reply from the person. Make what the person sees true again; speak in this chat only if they need to see something.";

/** At most this many threads named in one note, and in one recap's list of threads that moved. */
export const COORDINATOR_WATCH_NOTE_LINES = 10;
export const COORDINATOR_RECAP_LINES = 8;

/** One thread as a note or a recap names it. */
export interface CoordinatorWatchThread {
  id: string;
  name: string;
  /** Its agent, named from its host ("Claude Code"), or null when not known. */
  agent: string | null;
  project: string | null;
  /** Its checklist, done of total, or null without one. */
  steps: { done: number; total: number } | null;
}

/** What changed, as the watch saw it. */
export type CoordinatorWatchChange =
  | { kind: "needs_person"; asks: string | null }
  | { kind: "failed"; why: string | null }
  | { kind: "finished" }
  | { kind: "stale"; hours: number };

const cut = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const quoted = (t: CoordinatorWatchThread) => `"${cut(t.name, 80) || t.id}"`;
const where = (t: CoordinatorWatchThread) => `${t.agent ?? "its agent"}${t.project ? ` in ${cut(t.project, 60)}` : ""}, ${t.id}`;
const stepsWords = (t: CoordinatorWatchThread) => (t.steps && t.steps.total > 0 ? ` Steps ${Math.min(t.steps.done, t.steps.total)}/${t.steps.total}.` : "");
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** One line of a watch note. */
export function coordinatorWatchLine(t: CoordinatorWatchThread, change: CoordinatorWatchChange): string {
  const head = `${quoted(t)} (${where(t)})`;
  if (change.kind === "needs_person") return `Needs the person: ${head}.${change.asks ? ` Asks: ${cut(change.asks, 160)}` : ""}`;
  if (change.kind === "failed") return `Failed: ${head}.${change.why ? ` ${sentence(cut(change.why, 160))}` : ""}`;
  if (change.kind === "finished") return `Finished: ${head}. Its agent's turn ended; nothing is running or waiting on the person.${stepsWords(t)}`;
  return `Not moving: ${head}. Nothing new for ${change.hours} h.${stepsWords(t)}`;
}

/** The note's body: one line per thread, at most `COORDINATOR_WATCH_NOTE_LINES`, then where to read more. */
export function coordinatorWatchNote(lines: readonly string[]): string {
  const shown = lines.slice(0, COORDINATOR_WATCH_NOTE_LINES);
  const more = lines.length - shown.length;
  return [...shown, ...(more > 0 ? [`And ${more} more: plannotator inbox coordinator list`] : []), "", "Each thread: plannotator inbox coordinator show <thread>"].join("\n");
}

/** A held thread's state in a recap, as the commands name it (`list --state`). */
export type CoordinatorRecapState = "needs_person" | "stuck" | "working" | "in_review" | "merged" | "done" | "unknown";

const STATE_WORDS: Record<CoordinatorRecapState, string> = { needs_person: "needs the person", stuck: "stuck", working: "working", in_review: "in review", merged: "merged", done: "done", unknown: "state not known" };

/**
 * The recap under the person's words: the threads it coordinates now, counted by state, its started threads against the
 * person's limit, then one line per thread that moved since `since` (newest first, at most `COORDINATOR_RECAP_LINES`).
 * `since.mine`: since its own last message in the chat; else since the chat became a coordinator.
 */
export function coordinatorRecap(input: {
  threads: readonly { thread: CoordinatorWatchThread; state: CoordinatorRecapState; moved_at: number }[];
  started: { open: number; limit: number };
  since: { at: number; mine: boolean };
}): string {
  const count = (state: CoordinatorRecapState) => input.threads.filter((t) => t.state === state).length;
  const needs = count("needs_person");
  const started = `${input.started.open} of ${input.started.limit} started threads open.`;
  const head =
    input.threads.length === 0
      ? `[Threads you coordinate now: none open. ${started}]`
      : `[Threads you coordinate now: ${needs} ${needs === 1 ? "needs" : "need"} the person, ${count("stuck")} stuck, ${count("working")} working, ${count("in_review")} in review, ${count("merged")} merged. ${started} Each one: plannotator inbox coordinator list]`;
  const moved = input.threads.filter((t) => t.moved_at > input.since.at).sort((a, b) => b.moved_at - a.moved_at);
  if (moved.length === 0) return head;
  const shown = moved.slice(0, COORDINATOR_RECAP_LINES);
  const more = moved.length - shown.length;
  return [
    head,
    `[Moved since ${input.since.mine ? "your last message here" : "this chat became a coordinator"}: ${moved.length} thread${moved.length === 1 ? "" : "s"}]`,
    ...shown.map((t) => `[${t.thread.id} ${quoted(t.thread)}: ${STATE_WORDS[t.state]}]`),
    ...(more > 0 ? [`[and ${more} more]`] : []),
  ].join("\n");
}
