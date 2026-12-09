/**
 * Plannotator Inbox: the Done pile. A thread is done when its work ended: every pull request on it is merged or
 * closed (at least one), or every step of its checklist is done or dropped (at least one). Never by age. The server
 * works out how it ended and when (`inboxDoneOf`, the row's `done`); the window draws the thread in the folded Done
 * band under the list's groups while nothing else claims it (`inboxRowInDone`): an open question or action item,
 * news, Priority, a snooze or the archive always win. A message from anyone after it ended brings it back to its
 * place (`back`), except an agent's own wrap-up just after the end. Pure: no runtime APIs.
 */

import { inboxRowArchived, inboxRowWaitsOnPerson, type InboxListRow } from "./inbox-types";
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
  how: { kind: "pulls"; merged: string[]; closed: string[] } | { kind: "steps"; done: number; total: number };
  /** Someone wrote in the thread after it ended: it is back in its place. Absent otherwise. */
  back?: true;
}

/** A PR as the rule reads it (the stored record's fields). */
export interface InboxDonePull {
  pull: string;
  state: InboxThreadPullState;
  added_at: string;
  read_at: string | null;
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

/** How the checklist ended, or null while a step is to do, in progress or waiting (or none was done: none, or all dropped). */
function stepsEnd(steps: readonly InboxDoneStep[] | null): Pick<InboxRowDone, "at" | "how"> | null {
  if (!steps || steps.length === 0 || !steps.every((step) => step.status === "done" || step.status === "dropped")) return null;
  const counted = steps.filter((step) => step.status !== "dropped");
  if (counted.length === 0) return null;
  const at = steps.reduce((max, step) => later(max, step.at), "");
  return { at, how: { kind: "steps", done: counted.length, total: counted.length } };
}

/**
 * The row's `done`: how and when the thread's work ended, from its PRs and its newest checklist (both ended: the
 * later end), or null. `last`: the latest agent message (`last_agent_at`) and the person's latest send
 * (`last_sent.at`); either after the end brings it back (`back`), an agent's within `INBOX_DONE_WRAP_UP_MS` aside.
 */
export function inboxDoneOf(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null, last: { agent: string | null; person: string | null }): InboxRowDone | null {
  const byPulls = pullsEnd(pulls);
  const bySteps = stepsEnd(steps);
  const end = byPulls && bySteps ? (bySteps.at > byPulls.at ? bySteps : byPulls) : (byPulls ?? bySteps);
  if (!end) return null;
  const ended = Date.parse(end.at);
  const back = (last.person !== null && last.person > end.at) || (last.agent !== null && Date.parse(last.agent) > ended + INBOX_DONE_WRAP_UP_MS);
  return back ? { ...end, back: true } : end;
}

/**
 * The row is drawn in the Done band: it ended and nobody wrote since, and nothing else claims it. Never with an open
 * question or action item, news or anything in New or above (the list's "needs you" rules win), in Priority, snoozed
 * or archived.
 */
export function inboxRowInDone(
  row: Pick<InboxListRow, "done" | "section" | "unseen" | "unread" | "answered_not_sent" | "questions" | "priority" | "snoozed" | "resolved_at" | "back_from_archive">,
): boolean {
  if (!row.done || row.done.back) return false;
  if (row.priority != null || row.snoozed || inboxRowArchived(row)) return false;
  if (row.unread || row.questions.open > 0 || inboxRowWaitsOnPerson(row)) return false;
  return row.section === "quiet" || row.section === "sent";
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
