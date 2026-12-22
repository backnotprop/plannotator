/** The person's Priority pin: which item a row offers. Pure. */

import { inboxRowArchived, inboxSectionWaitsOnPerson, type InboxListRow } from '@plannotator/core/inbox-types';

/**
 * Add to Priority or Remove from Priority for a row, or null where neither is
 * offered: a row from an Inbox that keeps no priority, and Add on an archived
 * row. Remove on whatever has a place there, an agent's item too: a look does not end one. A linked machine's row also needs that machine to take it
 * (`machineTakes(row, model, 'priority')`, which the callers ask).
 */
export function priorityAction(row: Pick<InboxListRow, 'priority' | 'ranked' | 'resolved_at' | 'back_from_archive'>): 'priority-add' | 'priority-remove' | null {
  if (row.priority === undefined) return null;
  if (row.priority !== null || row.ranked) return 'priority-remove';
  return inboxRowArchived(row) ? null : 'priority-add';
}

/** The row is in Priority with no pin and no rank: it waits on the person. */
export const waitsInPriority = (row: Pick<InboxListRow, 'section' | 'snoozed' | 'resolved_at' | 'back_from_archive'>): boolean => !row.snoozed && !inboxRowArchived(row) && inboxSectionWaitsOnPerson(row.section);

/** `priority-remove`'s words: a ranked row that waits on the person loses its rank, not its place in the view. */
export const priorityRemoveLabel = (row: Pick<InboxListRow, 'priority' | 'ranked' | 'section' | 'snoozed' | 'resolved_at' | 'back_from_archive'>): string =>
  row.ranked && !row.priority && waitsInPriority(row) ? 'Clear its ranking' : 'Remove from Priority';
