import { inboxApi } from './api';

/**
 * Mark unread's Undo (App.tsx `markUnread`, the picks' bulkWrites.ts): a look capped at the message it took back, so
 * nothing that arrived since is covered, and, on a thread that was marked read, a Mark read again, since Mark unread
 * ended it (the owner, 2026-12-01). Not when news came since: an agent's message would have ended that Mark read
 * anyway, and a Mark read now would close what it asks.
 */
export async function undoMarkUnread(threadId: string, throughSeq: number, wasRead: boolean): Promise<void> {
  const { thread } = await inboxApi.seen(threadId, throughSeq);
  if (wasRead && thread.unseen === 0 && (thread.read_at ?? null) === null) await inboxApi.markRead(threadId, true);
}
