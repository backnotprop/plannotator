/**
 * The row's `done` (core inbox-done.ts, the Done pile): how and when the thread's work ended, from its PRs' stored
 * states, its newest checklist (only while the Checklist switch is on: `lists` null otherwise) and its Mark done or
 * Not done (`marks`, the store's done-marks.json), and whether anyone
 * wrote after. One pass over the stored PRs and lists per list read; this Inbox's own rows only (a linked machine's
 * rows carry their own, from there). Runs after `last_sent` is on the row (`withActed`). A thread brought back reads
 * its own messages once more (`messagesOf`), for the agent message that brought it back (`back_at`).
 */
import { inboxDoneBackAt, inboxDoneOf, type InboxDoneLogEntry, type InboxDoneMark } from "@plannotator/core/inbox-types";
import { isInboxActionReport, isInboxNote, isInboxRunDivider, type InboxListRow, type InboxMessage, type InboxSteps, type InboxThreadPull } from "@plannotator/core/inbox-types";

/** The thread's messages as the return reads them: agents' and the person's own, in order; the Inbox's notes left out. */
export function doneLogOf(messages: readonly InboxMessage[]): InboxDoneLogEntry[] {
  const out: InboxDoneLogEntry[] = [];
  for (const message of messages) {
    if (message.taken_back_at || isInboxNote(message) || isInboxActionReport(message) || isInboxRunDivider(message)) continue;
    if (message.author.kind === "agent" || message.author.kind === "person") out.push({ by: message.author.kind, at: message.created_at });
  }
  return out;
}

export function doneRowDecorator(
  pulls: readonly InboxThreadPull[],
  lists: readonly InboxSteps[] | null,
  messagesOf: (threadId: string) => readonly InboxMessage[] = () => [],
  marks: ReadonlyMap<string, InboxDoneMark> = new Map(),
): (row: InboxListRow) => InboxListRow {
  const pullsOf = new Map<string, InboxThreadPull[]>();
  for (const pull of pulls) {
    const list = pullsOf.get(pull.thread_id);
    if (list) list.push(pull);
    else pullsOf.set(pull.thread_id, [pull]);
  }
  // The thread's latest list that holds steps (a thread may have one per agent session), as Grid reads it.
  const latest = new Map<string, InboxSteps>();
  for (const list of lists ?? []) {
    if (list.steps.length === 0) continue;
    const was = latest.get(list.thread_id);
    if (!was || list.updated_at > was.updated_at) latest.set(list.thread_id, list);
  }
  return (row) => {
    const threadPulls = pullsOf.get(row.thread_id) ?? [];
    const steps = latest.get(row.thread_id)?.steps ?? null;
    const mark = marks.get(row.thread_id) ?? null;
    if (threadPulls.length === 0 && !steps && !mark) return row;
    const done = inboxDoneOf(threadPulls, steps, { agent: row.last_agent_at ?? null, person: row.last_sent?.at ?? null }, mark);
    if (!done) return row;
    const backAt = done.back ? inboxDoneBackAt(done.at, doneLogOf(messagesOf(row.thread_id))) : null;
    return { ...row, done: backAt ? { ...done, back_at: backAt } : done };
  };
}
