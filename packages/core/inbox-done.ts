/**
 * Plannotator Inbox: the Done list. A thread is done when its work ended: every pull request on it is merged or
 * closed, and no step of its checklist is left; or the person moved it there (`InboxDoneMark`). A finished checklist
 * alone never ends a thread: agents tick theirs as a turn ends, while the person still has something to say. A dropped
 * step holds nothing back. Never by age. Either way it comes back with the next message: the person's, or an agent's
 * while they have not read it (its closing words, `INBOX_DONE_WRAP_UP_MS`, are part of the work). The server
 * works out how it ended and when (`inboxDoneOf`, the row's `done`); the window draws the thread in the Done list, and
 * in no other, while nothing there needs the person (`inboxRowInDone`). Pure: no runtime APIs.
 */

import { inboxHasUnsent, inboxSectionWaitsOnPerson, type InboxListRow, type InboxMessage } from "./inbox-types";
import { isInboxPersonSend } from "./inbox-person-send";
import type { InboxThreadPullState } from "./inbox-thread-pulls";

/** The Done list. Not a section a row is placed in: the window draws it from the row. */
export const INBOX_DONE_BAND = { id: "done", label: "Done" } as const;

/** What an agent writes up to this long after the work ended is its closing words, not news. */
export const INBOX_DONE_WRAP_UP_MS = 15 * 60_000;

/** How a thread ended, on its list row (`InboxListRow.done`). */
export interface InboxRowDone {
  /** When it ended: the last PR's merge or close, or the checklist's last step. ISO. */
  at: string;
  /** Its merged and closed PRs (keys, in the order they were put on; none of either: only the person's Done), or its checklist's steps. */
  how: { kind: "pulls"; merged: string[]; closed: string[] } | { kind: "steps"; done: number; total: number };
  /** When the person moved it to Done. A field of its own, not a `how`: a window before it reads a `how` it does not know as pull requests. */
  marked_at?: string;
  /** The answer to the person's last reply is unread (`inboxDoneAnswerUnread`). Absent otherwise. */
  answer_unread?: true;
  /** From an Inbox before 0.29.61 only: someone wrote after it ended; `back_at`, that an agent's message did. */
  back?: true;
  back_at?: string;
}

/** The person's Done on a thread (`done`), or their Not done, which sets aside an end at or before it. */
export interface InboxDoneMark {
  done: boolean;
  at: string;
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
  ended_at?: string | null;
}

/** A checklist step as the rule reads it. */
export interface InboxDoneStep {
  status: string;
  at: string;
}

const later = (a: string, b: string) => (a > b ? a : b);

/** The forge's own time; while that is not known, when the Inbox first read it ended, which can be hours later. */
const pullEnd = (pull: InboxDonePull): string => pull.ended_at ?? pull.read_at ?? pull.added_at;

/** How the thread's PRs ended, or null while one is open, a draft or not read yet (or it has none). */
function pullsEnd(pulls: readonly InboxDonePull[]): Pick<InboxRowDone, "at" | "how"> | null {
  if (pulls.length === 0 || !pulls.every((pull) => pull.state === "merged" || pull.state === "closed")) return null;
  const at = pulls.reduce((max, pull) => later(max, pullEnd(pull)), "");
  return { at, how: { kind: "pulls", merged: pulls.filter((p) => p.state === "merged").map((p) => p.pull), closed: pulls.filter((p) => p.state === "closed").map((p) => p.pull) } };
}

/** How the checklist ended: every step done, or null. */
function stepsEnd(steps: readonly InboxDoneStep[] | null): Pick<InboxRowDone, "at" | "how"> | null {
  if (!steps || steps.length === 0 || !steps.every((step) => step.status === "done")) return null;
  const at = steps.reduce((max, step) => later(max, step.at), "");
  return { at, how: { kind: "steps", done: steps.length, total: steps.length } };
}

/** How and when the work itself ended: a PR still open or a step still to do keeps it going; with both ended, the later. No PR: never. */
function workEnd(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null): Pick<InboxRowDone, "at" | "how"> | null {
  const byPulls = pullsEnd(pulls);
  if (!byPulls || steps?.some((step) => step.status !== "done" && step.status !== "dropped")) return null;
  const bySteps = stepsEnd(steps);
  return bySteps && bySteps.at > byPulls.at ? bySteps : byPulls;
}

/**
 * The row's `done`: how and when the thread's work ended, or when the person moved it to Done; null otherwise. Their
 * Done stands until the next message in the thread (`log`); then only the work's own end counts.
 */
export function inboxDoneOf(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null, mark: InboxDoneMark | null = null, log: readonly InboxDoneLogEntry[] = []): InboxRowDone | null {
  const work = workEnd(pulls, steps);
  if (!mark) return work;
  if (!mark.done) return work && work.at > mark.at ? work : null;
  if (log.some((entry) => entry.at > mark.at)) return work;
  return { at: work && work.at > mark.at ? work.at : mark.at, how: work?.how ?? { kind: "pulls", merged: [], closed: [] }, marked_at: mark.at };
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
  "done" | "pulls" | "section" | "unread" | "answered_not_sent" | "unsent" | "questions" | "plan_waiting" | "snoozed" | "resolved_at" | "back_from_archive" | "steps_waiting" | "last_agent_at" | "run" | "waiting_on" | "scheduled_running" | "sent" | "reask_pending" | "delivery"
>;

/** The answer to the person's last reply is unread. An Inbox before `answer_unread`: while anything is unread in a thread they wrote in after its end. */
function answerUnread(row: InDoneRow): boolean {
  return row.unread && (row.done!.answer_unread === true || (row.done!.back === true && row.done!.back_at === undefined));
}

/** An agent wrote after the end and its closing words, and the person has not read it. */
const newsSince = (row: InDoneRow): boolean => row.unread && !!row.last_agent_at && Date.parse(row.last_agent_at) > Date.parse(row.done!.at) + INBOX_DONE_WRAP_UP_MS;

/** The person's reply or message did not reach the agent: out of sight, their words would be lost. */
export const inboxReplyFailed = (row: Pick<InboxListRow, "delivery">): boolean => row.delivery != null && row.delivery.kind !== "ack" && row.delivery.state === "undelivered";

/** Something here asks the person: an open question, action item or plan, or a checklist step waiting on them. */
function asksPerson(row: InDoneRow): boolean {
  return row.questions.open > 0 || row.plan_waiting === true || row.steps_waiting === true || inboxSectionWaitsOnPerson(row.section);
}

/**
 * The row is in the Done list, read or unread: it ended and nothing there asks the person, and it is not snoozed or
 * archived. Work that ended by itself is not there either while its agent runs, while a message since is not read,
 * with words, picks or comments of the person's not sent, or with their last word not answered or its answer not
 * read. The person's own Done answers all of that, until the next message, words they typed since, or a reply of theirs
 * that did not reach the agent.
 */
export function inboxRowInDone(row: InDoneRow): boolean {
  if (!row.done || row.snoozed || row.resolved_at != null || row.back_from_archive === true || asksPerson(row) || inboxReplyFailed(row)) return false;
  if (row.done.marked_at !== undefined) return (row.unsent?.reply_at ?? "") <= row.done.marked_at;
  // An Inbox before 0.29.61 ends a thread by its checklist alone.
  if (row.done.how.kind === "steps" && !row.pulls) return false;
  if (row.run != null || row.waiting_on !== undefined || row.scheduled_running === true) return false;
  if (row.answered_not_sent || inboxHasUnsent(row.unsent)) return false;
  return !personAwaitsAnswer(row) && !answerUnread(row) && !newsSince(row);
}

/** The row as the person's Done leaves it, drawn before its Inbox answers: read, its questions set aside, out of Priority, not snoozed. */
export function inboxRowMovedToDone<R extends InboxListRow>(row: R, at: string): R {
  const { ranked: _ranked, plan_waiting: _plan, steps_waiting: _steps, snoozed: _snoozed, ...rest } = row;
  const questions = { ...row.questions, open: 0, holds_up: [], stopped: false, prompt: null, actions: undefined, approvals: undefined };
  return { ...rest, read_at: at, unread: false, unseen: 0, waiting_on_person: false, questions, section: "quiet", done: { at, how: row.done?.how ?? { kind: "pulls", merged: [], closed: [] }, marked_at: at } } as unknown as R;
}

/** The row as Not done leaves it. */
export function inboxRowOutOfDone<R extends InboxListRow>(row: R): R {
  const { done: _done, ...rest } = row;
  return rest as unknown as R;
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
