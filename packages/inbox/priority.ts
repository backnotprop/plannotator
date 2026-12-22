/** The person's Priority pin: which item a row offers. Pure. */

import { inboxRowArchived, type InboxListRow } from '@plannotator/core/inbox-types';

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
