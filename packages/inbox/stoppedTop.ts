/**
 * Simple list's short strip on top: the agents truly stopped on the person (2026-12-15). Everything else in Simple list
 * is newest first, like email; only an agent that cannot go on until the person acts stays in sight above it.
 *
 * Stopped is the list's own rule (core inbox-list.ts `inboxSectionOf`, `inboxUrgencyOf`): a row the Inbox placed in
 * Stopped on you (an open question with `Stopped:`, or a Done / Can't do it still waiting in the reply draft), or one
 * waiting on the person with an open action item (only the person can do it), an agent's plan waiting for Start or
 * Send back (`plan_waiting`), or a permission prompt (`questions.permissions`): the agent cannot go on without the
 * person in each (2026-12-16). A question from an agent that kept
 * working (`Holds up:`, or neither line) is not stopped: it stays in the newest-first order. A thread the person marked
 * read, snoozed, archived, Re-asked or that is done is not waiting, so it is not here either. Priority rows count too
 * (the person's add never hides a stopped agent). The row's own facts, so a linked computer's thread is placed the same.
 *
 * Order: longest wait first, by when its oldest open question was asked (`waiting_since`; a staged item has none: its
 * last message). Decided when a row takes its place (listView.ts `flatRows`), so it holds still as the list does.
 */
import type { InboxListGroupId, InboxListRow } from '@plannotator/core/inbox-types';

const WAITS: ReadonlySet<string> = new Set(['stopped', 'holding', 'waiting']);

/** The row's wait while it belongs in the strip (drawn in `drawn`), else undefined. Pure. */
export function stoppedTopKey(row: InboxListRow, drawn: InboxListGroupId): string | undefined {
  if (drawn !== 'priority' && !WAITS.has(drawn)) return undefined;
  if (!WAITS.has(row.section)) return undefined;
  const asks = row.questions.open > 0 && ((row.questions.actions ?? 0) > 0 || (row.questions.permissions ?? 0) > 0);
  const stopped = row.section === 'stopped' || asks || row.plan_waiting === true;
  return stopped ? row.waiting_since ?? row.last_at : undefined;
}
