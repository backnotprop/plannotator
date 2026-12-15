import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { archivedRowPatch, shownRowOf } from './rowActions';
import type { ArchiveLeave } from './archiveLeave';
import type { RowWrites } from './data/actions/rows';
import type { InboxToastModel } from './components/Toast';
import { doneHost, doneWrites } from './doneWrites';

interface ArchiveHost {
  rowOf: (threadId: string) => InboxListRow | undefined;
  threadRow: () => InboxListRow | null;
  shownRef: { readonly current: InboxListSection[] | null };
  routeRef: { readonly current: { thread?: string | null } };
  rowWrites: RowWrites;
  leave: ArchiveLeave;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  showError: (cause: unknown) => void;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  dismissToast: () => void;
  say: (text: string) => void;
  restoreSnooze: (threadId: string, snooze: InboxListRow['snoozed']) => Promise<unknown>;
  restorePriority: (threadId: string, priority: InboxListRow['priority']) => Promise<unknown>;
  /** One row moved to where its state now puts it, the rest of the list held (Mark done's move to Done). */
  settleRow: (threadId: string) => void;
}

/**
 * Archive (the MCP's resolve) or Unarchive one thread, with Undo (and Mark done, doneWrites.ts): the thread's ⋯ and its foot, a row's menu and its
 * swipe, Shift+E, an Archived row's "Back in your Inbox" Undo. The row leaves the list at once and the open thread
 * closes once the write lands (archiveLeave.ts); Undo brings the row back where it was and opens nothing. Resolves
 * whether the write was made.
 */
export function archiveWrites(host: ArchiveHost) {
  const { rowOf, threadRow, shownRef, routeRef, rowWrites, leave, afterWrite, showError, showToast, dismissToast, say } = host;
  /** `placeBack`: an Unarchive that is an Undo puts the row back where it was once the write lands, before the list read (one move). */
  const archive = async (threadId: string, rootId: string, next: boolean, placeBack?: () => void): Promise<boolean> => {
    const before = rowOf(threadId);
    const open = routeRef.current.thread;
    // Drawn as pressed before the write answers (rowActions.ts: a Pinned row reads Archived at once); the list's row leaves now.
    const drawing = next ? rowWrites.draw(threadId, { patch: archivedRowPatch(before ?? shownRowOf(shownRef.current, threadId), new Date().toISOString()) }) : null;
    const drawnBefore = next ? leave.leave([threadId]) : null;
    try {
      await inboxApi.resolve(rootId, next);
    } catch (cause) {
      // A write that fails puts the row back where it was.
      if (next) {
        drawing?.failed();
        leave.back(drawnBefore, [threadId]);
      }
      showError(cause);
      return false;
    }
    if (!next) {
      // Placed first, the list read finds the row on screen and only brings its state up to date in place.
      placeBack?.();
      await afterWrite([threadId]);
      dismissToast();
      say('Unarchived.');
      return true;
    }
    leave.closeOpen([threadId]);
    void afterWrite([threadId]).finally(() => {
      drawing?.done();
      leave.done([threadId]);
    });
    // From a row's menu, a thread that is not the open one: the subject says which (as Mark read's toast).
    const detail = threadId !== open && before ? `“${before.subject ?? '(no subject)'}”` : undefined;
    const snoozed = before?.snoozed;
    const priority = (before ?? (threadRow()?.thread_id === threadId ? threadRow() : null))?.priority;
    showToast({
      icon: 'archive',
      lead: 'Archived',
      ...(detail ? { detail } : {}),
      // Archive ended the snooze and the person's Priority: Undo unarchives first, since an archived thread takes
      // neither, then puts the row back where it was. The thread it closed stays closed.
      onUndo: () => {
        leave.done([threadId]);
        void archive(threadId, rootId, false, () => leave.back(drawnBefore, [threadId])).then(async () => {
          await host.restoreSnooze(threadId, snoozed);
          await host.restorePriority(threadId, priority);
        });
      },
    });
    return true;
  };
  // Mark done and Not done (doneWrites.ts) close the open thread and toast as Archive does.
  const { markDone } = doneWrites({ routeRef, closeOpen: leave.closeOpen, afterWrite, settleRow: host.settleRow, showError, showToast, say });
  doneHost.current = { markDone, rowOf };
  return { archive, markDone };
}
