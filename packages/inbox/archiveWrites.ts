import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { heldCopy, madeOrHeld } from './outboxReceipt';
import { archivedRowPatch, shownRowOf } from './rowActions';
import type { ArchiveLeave } from './archiveLeave';
import type { RowWrites } from './data/actions/rows';
import type { InboxToastModel, ToastShown } from './components/Toast';

interface ArchiveHost {
  rowOf: (threadId: string) => InboxListRow | undefined;
  shownRef: { readonly current: InboxListSection[] | null };
  routeRef: { readonly current: { thread?: string | null } };
  rowWrites: RowWrites;
  leave: ArchiveLeave;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  showError: (cause: unknown) => ToastShown;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => ToastShown;
  /** Closes the toast that is `about` this (Toast.tsx). */
  dismissAbout: (about: string) => void;
  say: (text: string) => void;
  restoreSnooze: (threadId: string, snooze: InboxListRow['snoozed']) => Promise<unknown>;
}

/**
 * Archive (the MCP's resolve) or Unarchive one thread, with Undo: the thread's ⋯ and its foot, a row's menu and its
 * swipe, Shift+E, an Archived row's "Back in your Inbox" Undo. The row leaves the list at once and the open thread
 * closes once the write lands (archiveLeave.ts); Undo brings the row back where it was and opens nothing. Resolves
 * true once the write is made, else the id of the toast that says why not.
 */
export function archiveWrites(host: ArchiveHost) {
  const { rowOf, shownRef, rowWrites, leave, afterWrite, showError, showToast, dismissAbout, say } = host;
  /** `placeBack`: an Unarchive that is an Undo puts the row back where it was once the write lands, before the list read (one move). */
  const archive = async (threadId: string, rootId: string, next: boolean, placeBack?: () => void): Promise<number | boolean> => {
    const before = rowOf(threadId);
    // Drawn as pressed before the write answers (rowActions.ts: a Pinned row reads Archived at once); the list's row leaves now.
    const drawing = next ? rowWrites.draw(threadId, { patch: archivedRowPatch(before ?? shownRowOf(shownRef.current, threadId), new Date().toISOString()) }) : null;
    const drawnBefore = next ? leave.leave([threadId]) : null;
    let held: string | null;
    try {
      held = await madeOrHeld(inboxApi.resolve(rootId, next));
    } catch (cause) {
      // A write that fails puts the row back where it was.
      if (next) {
        drawing?.failed();
        leave.back(drawnBefore, [threadId]);
      }
      return showError(cause) ?? false;
    }
    if (!next) {
      // Placed first, the list read finds the row on screen and only brings its state up to date in place.
      placeBack?.();
      await afterWrite([threadId]);
      dismissAbout(`archive ${threadId}`);
      say('Unarchived.');
      return true;
    }
    leave.closeOpen([threadId]);
    void afterWrite([threadId]).finally(() => {
      drawing?.done();
      leave.done([threadId]);
    });
    const name = before ? (before.subject ?? '(no subject)') : undefined;
    const snoozed = before?.snoozed;
    const words: Omit<InboxToastModel, 'id'> = { icon: 'archive', lead: 'Archived', name, about: `archive ${threadId}` };
    showToast({
      ...heldCopy(words, held),
      // Archive ended the snooze: Undo unarchives first, since an archived thread takes
      // none, then puts the row back where it was. The thread it closed stays closed.
      onUndo: () => {
        leave.done([threadId]);
        return archive(threadId, rootId, false, () => leave.back(drawnBefore, [threadId])).then((went) => (went === true ? Promise.resolve(host.restoreSnooze(threadId, snoozed)) : went));
      },
    });
    return true;
  };
  return { archive };
}
