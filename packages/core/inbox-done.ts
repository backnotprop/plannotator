/**
 * Plannotator Inbox: the Done list. A thread is done when its work ended: every pull request on it is merged or
 * closed, and no step of its checklist is left. A finished checklist alone never ends a thread: agents tick theirs as
 * a turn ends, while the person still has something to say. A dropped step holds nothing back. Never by age. The server
 * works out how it ended and when (`inboxDoneOf`, the row's `done`); the window draws the thread in the Done list, and
 * in no other, while nothing there needs the person (`inboxRowInDone`). Pure: no runtime APIs.
 */

import { inboxHasUnsent, inboxSectionWaitsOnPerson, type InboxListRow, type InboxMessage } from "./inbox-types";
import { isInboxPersonSend } from "./inbox-last-sent";
import type { InboxThreadPullState } from "./inbox-thread-pulls";

/** The Done list. Not a section a row is placed in: the window draws it from the row. */
export const INBOX_DONE_BAND = { id: "done", label: "Done" } as const;

/** How a thread ended, on its list row (`InboxListRow.done`). */
export interface InboxRowDone {
  /** When it ended: the last PR's merge or close as the Inbox saw it, or the checklist's last step. ISO. */
  at: string;
  /** Its merged and closed PRs (keys, in the order they were put on), or its checklist's steps. */
  how: { kind: "pulls"; merged: string[]; closed: string[] } | { kind: "steps"; done: number; total: number };
  /** The answer to the person's last reply is unread (`inboxDoneAnswerUnread`). Absent otherwise. */
  answer_unread?: true;
  /** From an Inbox before 0.29.61 only: someone wrote after it ended; `back_at`, that an agent's message did. */
  back?: true;
  back_at?: string;
}

/** A message as the rule reads it: who wrote it and when (the Inbox's own notes left out). */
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

/** How the checklist ended: every step done, or null. */
function stepsEnd(steps: readonly InboxDoneStep[] | null): Pick<InboxRowDone, "at" | "how"> | null {
  if (!steps || steps.length === 0 || !steps.every((step) => step.status === "done")) return null;
  const at = steps.reduce((max, step) => later(max, step.at), "");
  return { at, how: { kind: "steps", done: steps.length, total: steps.length } };
}

/**
 * The row's `done`: how and when the thread's work ended, from its PRs, or null. A PR still open or a step still to do
 * keeps it out; with a finished checklist too, the later end counts. No PR: never done, whatever its checklist says.
 */
export function inboxDoneOf(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null): InboxRowDone | null {
  const byPulls = pullsEnd(pulls);
  if (!byPulls || steps?.some((step) => step.status !== "done" && step.status !== "dropped")) return null;
  const bySteps = stepsEnd(steps);
  return bySteps && bySteps.at > byPulls.at ? bySteps : byPulls;
}

/**
 * The person's last word is not answered: their reply or message is the thread's last (`sent`, the Re-ask note), or
 * the delivery of one is not through yet. They asked something and no agent wrote since.
 */
function personAwaitsAnswer(row: Pick<InboxListRow, "sent" | "reask_pending" | "delivery">): boolean {
  if (row.sent != null || row.reask_pending === true) return true;
  return row.delivery != null && row.delivery.kind !== "ack" && row.delivery.state !== "delivered";
}

type InDoneRow = Pick<
  InboxListRow,
  "done" | "pulls" | "section" | "unread" | "answered_not_sent" | "unsent" | "questions" | "plan_waiting" | "snoozed" | "resolved_at" | "back_from_archive" | "steps_waiting" | "run" | "waiting_on" | "scheduled_running" | "sent" | "reask_pending" | "delivery"
>;

/** The answer to the person's last reply is unread. An Inbox before `answer_unread`: while anything is unread in a thread they wrote in after its end. */
function answerUnread(row: InDoneRow): boolean {
  return row.unread && (row.done!.answer_unread === true || (row.done!.back === true && row.done!.back_at === undefined));
}

/**
 * The row is in the Done list, read or unread: it ended and nothing there needs the person. Never with an open
 * question, action item or plan, a checklist step waiting on them, words, picks or comments of theirs not sent, their
 * last word not answered or its answer not read, while its agent runs, or snoozed or archived. An agent's own message
 * after the end keeps it here.
 */
export function inboxRowInDone(row: InDoneRow): boolean {
  if (!row.done || row.snoozed || row.resolved_at != null || row.back_from_archive === true) return false;
  // An Inbox before 0.29.61 ends a thread by its checklist alone.
  if (row.done.how.kind === "steps" && !row.pulls) return false;
  if (row.run != null || row.waiting_on !== undefined || row.scheduled_running === true) return false;
  if (row.questions.open > 0 || row.plan_waiting === true || row.steps_waiting === true || inboxSectionWaitsOnPerson(row.section)) return false;
  if (row.answered_not_sent || inboxHasUnsent(row.unsent)) return false;
  return !personAwaitsAnswer(row) && !answerUnread(row);
}

/**
 * The first agent message after the person's last reply is not read. Their opening message is the work itself, which
 * its end answers, so the log has none. `log`: `inboxDoneLogOf`; `unseen`: the agent messages after their last look.
 */
export function inboxDoneAnswerUnread(log: readonly InboxDoneLogEntry[], unseen: number): boolean {
  const replied = log.map((entry) => entry.by).lastIndexOf("person");
  const answers = replied < 0 ? 0 : log.length - 1 - replied;
  return answers > 0 && unseen >= answers;
}

/**
 * The thread's messages as the rule reads them, in order: the agents' and the person's own sends (`isInboxPersonSend`:
 * never what a coordinator answered in their name), its opening message left out.
 */
export function inboxDoneLogOf(messages: readonly InboxMessage[]): InboxDoneLogEntry[] {
  const out: InboxDoneLogEntry[] = [];
  for (const [i, message] of messages.entries()) {
    if (i === 0 || message.taken_back_at) continue;
    if (message.author.kind === "agent") out.push({ by: "agent", at: message.created_at });
    else if (isInboxPersonSend(message)) out.push({ by: "person", at: message.created_at });
  }
  return out;
}

/** The band's order: the latest to end first, ties on the thread id. */
export function inboxDoneOrder(left: Pick<InboxListRow, "done" | "thread_id">, right: Pick<InboxListRow, "done" | "thread_id">): number {
  return (right.done?.at ?? "").localeCompare(left.done?.at ?? "") || left.thread_id.localeCompare(right.thread_id);
}
