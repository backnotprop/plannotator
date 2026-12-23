import type { InboxListRow } from '@plannotator/core/inbox-types';
import { rowHasBadge } from '../components/RowBadge';

export const rowOfItem = (item: unknown): InboxListRow => (item && typeof item === 'object' && 'thread_id' in item ? item : (item as { row: InboxListRow }).row) as InboxListRow;
/** Rows of one kind are about as high (the look, the shape and the width are the list's). */
export const kindOf = (item: unknown): string => {
  const row = rowOfItem(item);
  return `${+!!row.unread}${+!!row.latest_preview?.trim()}${+(row.questions.open > 0)}${+rowHasBadge(row)}${+!!row.guide}`;
};
