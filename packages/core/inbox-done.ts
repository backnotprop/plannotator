/**
 * Plannotator Inbox: the Done list. A thread is done when its work ended: every pull request on it is merged or
 * closed, and no step of its checklist is left; or the person moved it there (`InboxDoneMark`). A finished checklist
 * alone never ends a thread: agents tick theirs as a turn ends, while the person still has something to say. An agent
 * says it is over with its own Done (`InboxAgentDone`), which takes the thread out only once all of it is read. A dropped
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
  /** An agent said the work is over (`InboxAgentDone`), then. */
  agent_at?: string;
  /** The answer to the person's last reply is unread (`inboxDoneAnswerUnread`). Absent otherwise. */
  answer_unread?: true;
  /** `at` is when it really ended. Absent when no forge said (a record from 0.29.60 not read again yet, a linked computer that old): `at` can be hours late then. */
  end_known?: true;
}

/** The person's Done on a thread (`done`), or their Not done, which sets aside an end at or before it. */
export interface InboxDoneMark {
  done: boolean;
  at: string;
}

/** An agent's Done on a thread (its `resolve_message`): the session it is from, null when it gave none. */
export interface InboxAgentDone {
  at: string;
  session: string | null;
  host: string | null;
}

/** What happened in the thread, as an agent's Done reads it: who, when, and whether an agent's message asks something. */
export interface InboxAgentDoneEntry {
  by: "agent" | "person";
  session: string | null;
  at: string;
  asks: boolean;
}

/**
 * The agent's Done still counts: since then the person has not written, no agent has asked, no other session has
 * written, and no agent, this one included, has gone on with a checklist. The person's Not done wins over it until an agent writes again.
 */
export function inboxAgentDoneStands(mark: InboxAgentDone, person: InboxDoneMark | null, log: readonly InboxAgentDoneEntry[], lists: readonly { at: string; left: boolean }[] = []): boolean {
  if (person && !person.done && (mark.at <= person.at || !log.some((entry) => entry.by === "agent" && entry.at > person.at))) return false;
  if (log.some((entry) => entry.at > mark.at && (entry.by === "person" || entry.asks || entry.session !== mark.session))) return false;
  return !lists.some((list) => list.left && list.at > mark.at);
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

type WorkEnd = Pick<InboxRowDone, "at" | "how" | "end_known">;

/**
 * How the thread's PRs ended, or null while one is open, a draft or not read yet (or it has none). Where the forge's
 * time is not known, the first read of it ended stands in: never before the end, so a known end at or after it holds.
 */
function pullsEnd(pulls: readonly InboxDonePull[]): WorkEnd | null {
  if (pulls.length === 0 || !pulls.every((pull) => pull.state === "merged" || pull.state === "closed")) return null;
  const known = pulls.reduce((max, pull) => later(max, pull.ended_at ?? ""), "");
  const read = pulls.reduce((max, pull) => (pull.ended_at ? max : later(max, pull.read_at ?? pull.added_at)), "");
  return { at: later(known, read), ...(known >= read ? { end_known: true as const } : {}), how: { kind: "pulls", merged: pulls.filter((p) => p.state === "merged").map((p) => p.pull), closed: pulls.filter((p) => p.state === "closed").map((p) => p.pull) } };
}

/** How the checklist ended: every step done, or null. */
function stepsEnd(steps: readonly InboxDoneStep[] | null): WorkEnd | null {
  if (!steps || steps.length === 0 || !steps.every((step) => step.status === "done")) return null;
  const at = steps.reduce((max, step) => later(max, step.at), "");
  return { at, end_known: true, how: { kind: "steps", done: steps.length, total: steps.length } };
}

/** How and when the work itself ended: a PR still open or a step still to do keeps it going; with both ended, the later. No PR: never. */
function workEnd(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null): WorkEnd | null {
  const byPulls = pullsEnd(pulls);
  if (!byPulls || steps?.some((step) => step.status !== "done" && step.status !== "dropped")) return null;
  const bySteps = stepsEnd(steps);
  return bySteps && bySteps.at > byPulls.at ? bySteps : byPulls;
}

/**
 * The row's `done`: how and when the thread's work ended, or when the person or an agent (`agent`, one that still
 * stands) moved it to Done; null otherwise. The person's stands until the next message in the thread (`log`).
 */
export function inboxDoneOf(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null, mark: InboxDoneMark | null = null, log: readonly InboxDoneLogEntry[] = [], agent: InboxAgentDone | null = null): InboxRowDone | null {
  const own = personOrWorkDone(pulls, steps, mark, log);
  if (!agent || own?.marked_at !== undefined) return own;
  // With no end of the work's own there is no `end_known`: anything unread keeps the thread out, in every window.
  return own ? { ...own, agent_at: agent.at } : { at: agent.at, how: { kind: "pulls", merged: [], closed: [] }, agent_at: agent.at };
}

function personOrWorkDone(pulls: readonly InboxDonePull[], steps: readonly InboxDoneStep[] | null, mark: InboxDoneMark | null, log: readonly InboxDoneLogEntry[]): InboxRowDone | null {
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
function personAwaitsAnswer(row: Pick<InboxListRow, "done" | "sent" | "reask_pending" | "delivery">): boolean {
  // An agent's Done after their last word is its answer to it: it is refused while another agent owes one (store `agentOwing`).
  if ((row.sent != null && row.done?.agent_at === undefined) || row.reask_pending === true) return true;
  return row.delivery != null && row.delivery.kind !== "ack" && row.delivery.state !== "delivered";
}

type InDoneRow = Pick<
  InboxListRow,
  "done" | "pulls" | "section" | "unread" | "answered_not_sent" | "unsent" | "questions" | "plan_waiting" | "snoozed" | "resolved_at" | "back_from_archive" | "steps_waiting" | "last_agent_at" | "run" | "waiting_on" | "scheduled_running" | "sent" | "reask_pending" | "delivery"
>;

/** An agent wrote after the end and its closing words, and the person has not read it. While the end is not known, anything unread may be that. */
const newsSince = (row: InDoneRow): boolean =>
  row.unread && (row.done!.end_known !== true || (!!row.last_agent_at && Date.parse(row.last_agent_at) > Date.parse(row.done!.at) + INBOX_DONE_WRAP_UP_MS));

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
  return !personAwaitsAnswer(row) && !(row.unread && row.done.answer_unread) && !newsSince(row);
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
