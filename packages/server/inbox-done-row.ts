/**
 * The row's `done` (core inbox-done.ts, the Done list): how and when the thread's work ended, from its PRs' stored
 * states and its newest checklist (only while the Checklist switch is on: `lists` null otherwise), or the person's Done
 * (`markOf`), or an agent's (`agentOf`, one that still stands). One pass over the stored PRs and lists per list read; this Inbox's own rows only (a linked machine's rows
 * carry their own, from there). A marked one, and an unread one, read their messages' log (`logOf`, core
 * `inboxDoneLogOf`). A plan older than the person's Done waits no more (`planAt`: the waiting plan's time).
 */
import { inboxSectionOf } from "@plannotator/core/inbox-list";
import { inboxDoneAnswerUnread, inboxDoneOf, type InboxAgentDone, type InboxDoneLogEntry, type InboxDoneMark } from "@plannotator/core/inbox-types";
import type { InboxListRow, InboxSteps, InboxThreadPull } from "@plannotator/core/inbox-types";

export function doneRowDecorator(
  pulls: readonly InboxThreadPull[],
  lists: readonly InboxSteps[] | null,
  logOf: (threadId: string) => readonly InboxDoneLogEntry[] = () => [],
  markOf: (threadId: string) => InboxDoneMark | null = () => null,
  planAt: (threadId: string) => string | null = () => null,
  agentOf: (threadId: string) => InboxAgentDone | null = () => null,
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
    const mark = markOf(row.thread_id);
    const agent = agentOf(row.thread_id);
    if (threadPulls.length === 0 && !steps && !mark && !agent) return row;
    const done = inboxDoneOf(threadPulls, steps, mark, mark ? logOf(row.thread_id) : [], agent);
    if (!done) return row;
    if (done.marked_at !== undefined) return { ...(row.plan_waiting && (planAt(row.thread_id) ?? "") <= done.marked_at ? withoutPlan(row) : row), done };
    return { ...row, done: row.unseen > 0 && inboxDoneAnswerUnread(logOf(row.thread_id), row.unseen) ? { ...done, answer_unread: true } : done };
  };
}

/** Every step of the list that waits on the person waited already when they moved the thread to Done. */
export function stepsSettledByDone(list: InboxSteps, mark: InboxDoneMark | null): boolean {
  return mark?.done === true && list.steps.every((step) => step.status !== "waiting" || step.at <= mark.at);
}

function withoutPlan(row: InboxListRow): InboxListRow {
  const { plan_waiting: _plan, ...rest } = row;
  return row.section === "waiting" ? { ...rest, section: inboxSectionOf(rest) } : rest;
}
