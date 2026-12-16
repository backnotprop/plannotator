import type { InboxLookItem } from '@plannotator/core/inbox-looks';
import { lookUnchosen } from '../../shared/inbox/coordinator-review';

export const held = (item: InboxLookItem) => !!item.list?.holds && item.ships && item.state !== 'good';

export function reviewGroups(items: InboxLookItem[]) {
  const shown = items.filter(i => i.list?.choice === 'show' && i.state !== 'sent_back' && i.state !== 'good');
  const waiting = shown.filter(held);
  const fresh = shown.filter(i => !held(i) && i.seen_at === null);
  const seen = shown.filter(i => !held(i) && i.seen_at !== null);
  const other = items.filter(lookUnchosen);
  return { waiting, fresh, seen, other };
}
