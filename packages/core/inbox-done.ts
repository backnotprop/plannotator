/**
 * Plannotator Inbox: the Done pile. A thread is done when its work ended: every pull request on it is merged or
 * closed, and every step of its checklist is done (at least one of the two; both when it has both; a dropped step is
 * "not now", so a checklist with one never ends the thread by itself, and a checklist ending within
 * `INBOX_DONE_WRAP_UP_MS` after the person wrote does not either), or the person or an agent marked it done
 * (`InboxDoneMark`), which "Not done" undoes. Never by age. The server
 * works out how it ended and when (`inboxDoneOf`, the row's `done`); the window draws the thread in the folded Done
 * band under the list's groups while nothing else claims it (`inboxRowInDone`): an open question or action item,
 * news, Priority, a snooze or the archive always win. A message from anyone after it ended brings it back to its
 * place (`back`), except an agent's own wrap-up just after the end. Pure: no runtime APIs.
 */

import { inboxRowWaitsOnPerson, type InboxListRow } from "./inbox-types";
import { shipItOn } from "./inbox-ship-it";
import type { InboxThreadPullState } from "./inbox-thread-pulls";

/** The Done band under the list's groups. Not a section a row is placed in: the window draws it from the row. */
export const INBOX_DONE_BAND = { id: "done", label: "Done" } as const;

/** An agent message this soon after the end is its wrap-up ("Merged #214."), not a return. */
export const INBOX_DONE_WRAP_UP_MS = 15 * 60_000;
/** The band counts the threads done in the last this many days ("21 this week"). */
export const INBOX_DONE_WEEK_DAYS = 7;

/** How a thread ended, on its list row (`InboxListRow.done`). */
export interface InboxRowDone {
  /** When it ended: the last PR's merge or close as the Inbox saw it, or the checklist's last step. ISO. */
  at: string;
  /** Its merged and closed PRs (keys, in the order they were put on), or its checklist's steps. */
  how: { kind: "pulls"; merged: string[]; closed: string[] } | { kind: "steps"; done: number; total: number } | { kind: "marked"; by: "person" | "agent" };
  /** Someone wrote in the thread after it ended: it is back in its place. Absent otherwise. */
  back?: true;
  /**
   * An agent's message brought it back from Done (`inboxDoneBackAt`): when. The row's return mark shows only while
   * that message is the thread's latest agent message and unread (`inboxRowBackFromDone`). Absent otherwise.
   */
  back_at?: string;
}

/** A message as the return reads it: who wrote it and when (the Inbox's own notes left out). */
export interface InboxDoneLogEntry {
  by: "agent" | "person";
  at: string;
}

/** A PR as the rule reads it (the stored record's fields). */
export interface InboxDonePull {
  pull: string;
  state: InboxThreadPullState;
  added_at: string;
  read_at: string | null;
}

/**
 * Mark done or Not done on a thread, by the person (the row's and the thread's menu) or an agent (resolve_message
 * `done`). Done: the thread is done from `at`, whatever its PRs and checklist. Not done: an end from its PRs or
 * checklist at or before `at` is set aside (a later one counts again).
 */
export interface InboxDoneMark {
  done: boolean;
  at: string;
  by: "person" | "agent";
}

/** A checklist step as the rule reads it. */
export interface InboxDoneStep {
  status: string;
  at: string;
}

const later = (a: string, b: string) => (a > b ? a : b);

/** How the thread's PRs ended, or null while one is open, a draft or not read yet (or it has none). */
function pullsEnd(pulls: readonly InboxDonePull[]): Pick<InboxRowDone, "at" | "how"> | null {
  if (pulls.length === 0 || !pulls.every((pull) => pull.state === "merged" || pull.state === "closed")) return null;
  const at = pulls.reduce((max, pull) => later(max, pull.read_at ?? pull.added_at), "");
  return { at, how: { kind: "pulls", merged: pulls.filter((p) => p.state === "merged").map((p) => p.pull), closed: pulls.filter((p) => p.state === "closed").map((p) => p.pull) } };
}

/** How the checklist ended: every step done. Null while a step is to do, in progress, waiting or dropped ("not now"). */
function stepsEnd(steps: readonly InboxDoneStep[] | null): Pick<InboxRowDone, "at" | "how"> | null {
  if (!steps || steps.length === 0 || !steps.every((step) => step.status === "done")) return null;
  const at = steps.reduce((max, step) => later(max, step.at), "");
  return { at, how: { kind: "steps", done: steps.length, total: steps.length } };
}

/** How the PRs and the checklist ended, or null (a PR open or a step to do holds it back; both ended: the later end). */
function workEnd(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null, person: string | null): Pick<InboxRowDone, "at" | "how"> | null {
  const byPulls = pullsEnd(pulls);
  // A checklist that ends just after the person wrote is the agent tidying its turn, not the conversation's end.
  const ended = stepsEnd(steps);
  const bySteps = ended && !(person !== null && person <= ended.at && Date.parse(ended.at) - Date.parse(person) < INBOX_DONE_WRAP_UP_MS) ? ended : null;
  if ((pulls.length > 0 && !byPulls) || steps?.some((step) => step.status !== "done" && step.status !== "dropped")) return null;
  return byPulls && bySteps ? (bySteps.at > byPulls.at ? bySteps : byPulls) : (byPulls ?? bySteps);
}

/**
 * The row's `done`: how and when the thread's work ended, from its PRs and its newest checklist, or from a mark, or
 * null. Every signal the thread has must have ended (a PR still open, or a step still to do, keeps it out); both
 * ended: the later end. A Mark done ends it then; a Not done sets aside an end at or before it. `last`: the latest
 * agent message (`last_agent_at`) and the person's latest send (`last_sent.at`); either after the end brings it back
 * (`back`), an agent's within `INBOX_DONE_WRAP_UP_MS` aside.
 */
export function inboxDoneOf(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null, last: { agent: string | null; person: string | null }, mark: InboxDoneMark | null = null): InboxRowDone | null {
  const work = workEnd(pulls, steps, last.person);
  const end = mark?.done ? (work && work.at > mark.at ? work : { at: mark.at, how: { kind: "marked" as const, by: mark.by } }) : work && mark && work.at <= mark.at ? null : work;
  if (!end) return null;
  const ended = Date.parse(end.at);
  const back = (last.person !== null && last.person > end.at) || (last.agent !== null && Date.parse(last.agent) > ended + INBOX_DONE_WRAP_UP_MS);
  return back ? { ...end, back: true } : end;
}

/**
 * The person's last word is not answered: their reply or message is the thread's last (`sent`, the Re-ask note), or
 * the delivery of one is not through yet. They asked something and no agent wrote since.
 */
function personAwaitsAnswer(row: Pick<InboxListRow, "sent" | "reask_pending" | "delivery">): boolean {
  if (row.sent != null || row.reask_pending === true) return true;
  return row.delivery != null && row.delivery.kind !== "ack" && row.delivery.state !== "delivered";
}

/** What keeps a done row out of the band, whatever its news: Priority, a snooze, the archive, a step waiting on the person. */
function claimedElsewhere(row: Pick<InboxListRow, "priority" | "snoozed" | "resolved_at" | "back_from_archive" | "steps_waiting">): boolean {
  return row.priority != null || !!row.snoozed || row.resolved_at != null || row.back_from_archive === true || row.steps_waiting === true;
}

type InDoneRow = Pick<
  InboxListRow,
  "done" | "section" | "unseen" | "unread" | "answered_not_sent" | "questions" | "priority" | "snoozed" | "resolved_at" | "back_from_archive" | "steps_waiting" | "run" | "sent" | "reask_pending" | "delivery" | "ship_it"
>;

/**
 * The row is drawn in the Done band: it ended and nobody wrote since, and nothing else claims it. Never with an open
 * question or action item, news or anything in New or above (the list's "needs you" rules win), in Priority, snoozed
 * or archived, with a checklist step waiting on the person, while its agent runs (starting, working, cloning), or
 * while the person's last word waits on an answer (queued, not delivered, or never answered by an agent) unless the
 * person marked it done after.
 */
export function inboxRowInDone(row: InDoneRow): boolean {
  if (!row.done || row.done.back) return false;
  // A thread being shipped stays in Shipping until its pull request merges (inbox-ship-it.ts).
  if (claimedElsewhere(row) || row.run != null || shipItOn(row.ship_it)) return false;
  // The person's own Mark done answers their last word: it no longer waits on an agent.
  const markedByPerson = row.done.how.kind === "marked" && row.done.how.by === "person";
  if (row.unread || row.questions.open > 0 || inboxRowWaitsOnPerson(row) || (!markedByPerson && personAwaitsAnswer(row))) return false;
  return row.section === "quiet" || row.section === "sent";
}

/**
 * The agent message that brought a done thread back (`InboxRowDone.back_at`), or null: the first agent message after
 * the end's wrap-up time, when the person wrote nothing after the end and the last word before it was not the
 * person's (a request nobody answered kept the thread out of Done, so it did not come back from there). `log`: the
 * thread's messages in order.
 */
export function inboxDoneBackAt(endAt: string, log: readonly InboxDoneLogEntry[]): string | null {
  const after = Date.parse(endAt) + INBOX_DONE_WRAP_UP_MS;
  let lastBy: InboxDoneLogEntry["by"] | null = null;
  for (const entry of log) {
    if (entry.by === "person" && entry.at > endAt) return null;
    if (entry.by === "agent" && Date.parse(entry.at) > after) return lastBy === "person" ? null : entry.at;
    lastBy = entry.by;
  }
  return null;
}

/**
 * The row's return mark (the small arrow and how it ended): an agent's message brought it back from Done, that
 * message is still the thread's latest agent message and unread, and nothing else had claimed the row (Priority, a
 * snooze, the archive, a question asked before the return). Gone once read or once the agent writes again.
 */
export function inboxRowBackFromDone(row: Pick<InboxListRow, "done" | "unread" | "last_agent_at" | "waiting_since" | "priority" | "snoozed" | "resolved_at" | "back_from_archive" | "steps_waiting">): boolean {
  const backAt = row.done?.back ? row.done.back_at : undefined;
  if (!backAt || !row.unread || row.last_agent_at !== backAt || claimedElsewhere(row)) return false;
  return row.waiting_since == null || row.waiting_since >= backAt;
}

/** The band's order: the latest to end first, ties on the thread id. */
export function inboxDoneOrder(left: Pick<InboxListRow, "done" | "thread_id">, right: Pick<InboxListRow, "done" | "thread_id">): number {
  return (right.done?.at ?? "").localeCompare(left.done?.at ?? "") || left.thread_id.localeCompare(right.thread_id);
}

/** How many of the band's rows ended today (since local midnight) and in the last `INBOX_DONE_WEEK_DAYS` days. */
export function inboxDoneCounts(rows: readonly Pick<InboxListRow, "done">[], now: Date = new Date()): { today: number; week: number } {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekAgo = now.getTime() - INBOX_DONE_WEEK_DAYS * 24 * 60 * 60_000;
  let today = 0;
  let week = 0;
  for (const row of rows) {
    const at = Date.parse(row.done?.at ?? "");
    if (!Number.isFinite(at)) continue;
    if (at >= midnight) today++;
    if (at >= weekAgo) week++;
  }
  return { today, week };
}
