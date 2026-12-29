/**
 * The row's `done` (core inbox-done.ts, the Done list): how and when the thread's work ended, from its PRs' stored
 * states and its newest checklist (only while the Checklist switch is on: `lists` null otherwise). One pass over the
 * stored PRs and lists per list read; this Inbox's own rows only (a linked machine's rows carry their own, from
 * there). An unread one reads its messages' log (`logOf`, core `inboxDoneLogOf`) for `answer_unread`.
 */
import { inboxDoneAnswerUnread, inboxDoneOf, type InboxDoneLogEntry } from "@plannotator/core/inbox-types";
import type { InboxListRow, InboxSteps, InboxThreadPull } from "@plannotator/core/inbox-types";

export function doneRowDecorator(
  pulls: readonly InboxThreadPull[],
  lists: readonly InboxSteps[] | null,
  logOf: (threadId: string) => readonly InboxDoneLogEntry[] = () => [],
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
    if (threadPulls.length === 0 && !steps) return row;
    const done = inboxDoneOf(threadPulls, steps);
    if (!done) return row;
    return { ...row, done: row.unseen > 0 && inboxDoneAnswerUnread(logOf(row.thread_id), row.unseen) ? { ...done, answer_unread: true } : done };
  };
}
