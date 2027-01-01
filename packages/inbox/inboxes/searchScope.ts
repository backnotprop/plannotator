/** Search looks in the Inbox shown, or in every one ("All Inboxes"): where what it found is, and what opening it shows. */
import type { InboxSearchRow } from '@plannotator/core/inbox-search';
import type { InboxDef } from '../../shared/inbox/inbox-set';
import { inboxesNow, openNextIn, showInbox, shownInbox } from './current';
import { hasProjectIn } from './useInboxes';

export const ALL_INBOXES = 'All Inboxes';

/** The Inbox a result is in when it is not the one shown. A project with a thread here is here. */
export function inboxElsewhere(row: InboxSearchRow): InboxDef | null {
  const here = shownInbox();
  if (!here || !row.inbox || row.inbox === here.id || (row.type === 'project' && hasProjectIn(row.id, here.id))) return null;
  return inboxesNow()?.list.find((inbox) => inbox.id === row.inbox) ?? null;
}

export function goToResult(row: InboxSearchRow, newTab: boolean): void {
  const inbox = inboxElsewhere(row);
  if (inbox) (newTab ? openNextIn : showInbox)(inbox.id);
}
