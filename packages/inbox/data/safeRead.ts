import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxNeedsAttention } from '@plannotator/core/inbox-conversations';
import { inboxApi } from '../api';

/**
 * Mark read in the Conversations list never closes a question: a thread that needs attention only has its look moved
 * (the same `seen` an open thread takes, nothing sent to any agent), so it reads as read and keeps its chip and its
 * place in Needs attention. A thread with nothing waiting is marked read as everywhere else.
 */
export function readRow<T>(row: InboxListRow, markRead: (row: InboxListRow) => T): T | undefined {
  if (!inboxNeedsAttention(row)) return markRead(row);
  if (row.unread) void inboxApi.seen(row.thread_id).catch(() => {});
  return undefined;
}

/** The picks' and the list menu's Mark read over many rows: the same rule per row. */
export function readRows<T>(rows: readonly InboxListRow[], markRead: (rows: readonly InboxListRow[]) => T): T | undefined {
  const waiting = rows.filter(inboxNeedsAttention);
  for (const row of waiting) if (row.unread) void inboxApi.seen(row.thread_id).catch(() => {});
  const rest = rows.filter((row) => !inboxNeedsAttention(row));
  return rest.length > 0 ? markRead(rest) : undefined;
}
