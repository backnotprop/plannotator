import type { InboxListRow } from '@plannotator/core/inbox-types';
import { apiPost, InboxHeldError, inboxApi } from './api';
import { hasMachineMark, machineOf, threadUrl } from './inboxUrl';

/** Mark unread's exact Undo on a thread it took out of Mark read (`wrote: false`: nothing to put back exactly). Only to an Inbox with `unread-ends-read`. */
const postUndo = (threadId: string) => apiPost<{ thread: InboxListRow; wrote: boolean }>(threadUrl(threadId, '/mark-unread'), { undo: true });

/**
 * The look alone, a standing Mark read and what it closed left as they were (store.takeLookBack): Mark read's Undo on
 * a row whose look was taken back (App.tsx, the picks' bulkWrites.ts). An older Inbox's Mark unread does the same.
 */
export const takeLookBack = (threadId: string) => apiPost<{ thread: InboxListRow; wrote: boolean; through_seq: number }>(threadUrl(threadId, '/mark-unread'), { look_only: true });

/** Whether the thread's Inbox ends a Mark read with Mark unread and undoes it exactly (linked mark `unread-ends-read`). */
const endsRead = (threadId: string): boolean => hasMachineMark(machineOf(threadId), 'unread-ends-read');

/**
 * Mark unread's write (App.tsx `markUnread`, the picks' bulkWrites.ts). On a thread marked read whose Inbox is an
 * older linked one (no `unread-ends-read`), whose Mark unread only takes the look back, the Mark read is ended first
 * (`unread`, as Move back did: that Inbox also withdraws a 👍 not yet sent), so the whole job is done there too and
 * the row never keeps offering a Mark unread that answers "Already unread." With that computer asleep the first write
 * is held: the look still goes, into the outbox right behind it (one queue per machine, in order), so both apply there
 * in order when it wakes, and the window says it waits. A refused first write sends nothing more.
 */
export async function markUnreadWrite(threadId: string, wasRead: boolean): Promise<Awaited<ReturnType<typeof inboxApi.markUnread>>> {
  if (wasRead && !endsRead(threadId)) {
    const held = await inboxApi.markRead(threadId, false).then(
      () => null,
      (cause: unknown) => {
        if (cause instanceof InboxHeldError) return cause;
        throw cause;
      },
    );
    const written = await inboxApi.markUnread(threadId);
    if (held) throw held;
    return { ...written, wrote: true };
  }
  return inboxApi.markUnread(threadId);
}

/**
 * Mark unread's Undo. On a thread that was marked read, its Inbox puts back the same Mark read, the look before it and
 * what it closed, telling the agent nothing (`undo: true`, store.undoMarkUnread). Otherwise, or when that Inbox has
 * nothing to put back exactly (it restarted, an older linked one, the thread changed): a look capped at the message
 * Mark unread took back, so nothing that arrived since is covered, then, on a thread that was marked read and got no
 * news since, a new Mark read (an agent's message would have ended the old one anyway, and a Mark read now would close
 * what it asks).
 */
export async function undoMarkUnread(threadId: string, throughSeq: number, wasRead: boolean): Promise<void> {
  if (wasRead && endsRead(threadId) && (await postUndo(threadId)).wrote) return;
  const { thread } = await inboxApi.seen(threadId, throughSeq);
  if (wasRead && thread.unseen === 0 && (thread.read_at ?? null) === null) await inboxApi.markRead(threadId, true);
}
