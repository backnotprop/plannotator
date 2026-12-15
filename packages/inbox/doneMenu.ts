/**
 * Mark done and Not done (the Done pile, core inbox-done.ts): which of the two a thread's menus offer, beside Archive.
 * Pure. Not done on a row the list draws in Done. Mark done on a row not archived where nothing else would keep it out
 * of Done: no open question, action item or step waiting on the person, not in Priority, not snoozed, its agent not
 * running, not being shipped. News alone does not: Mark done reads it first (the server's `threads/:id/done`).
 */
import { shipItOn } from '@plannotator/core/inbox-ship-it';
import { inboxRowArchived, inboxRowInDone, inboxSectionWaitsOnPerson, type InboxListRow } from '@plannotator/core/inbox-types';

export type DoneAction = 'done' | 'not-done';

export const DONE_LABELS: Record<DoneAction, string> = { done: 'Mark done', 'not-done': 'Not done' };

export function doneMenuAction(row: InboxListRow | null | undefined): DoneAction | null {
  if (!row) return null;
  if (inboxRowInDone(row)) return 'not-done';
  if (inboxRowArchived(row) || (row.questions?.open ?? 0) > 0 || inboxSectionWaitsOnPerson(row.section)) return null;
  if (row.priority != null || row.snoozed || row.steps_waiting === true || row.run != null || shipItOn(row.ship_it)) return null;
  return 'done';
}
