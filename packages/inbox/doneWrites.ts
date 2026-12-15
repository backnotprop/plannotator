/**
 * Mark done and Not done on one thread, with Undo (doneMenu.ts says which a menu offers): the row's menu and its phone
 * sheet, and the thread's ⋯. The write goes to the thread's own machine (`threadUrl`), as Archive's does. Mark done
 * closes the open thread as Archive does; the list read after the write puts the row in Done (or back in its place).
 * The toast is Archive's, with its Undo: the mark as it was, and what Mark done read moved back.
 */
import type { InboxDoneMark, InboxListRow } from '@plannotator/core/inbox-types';
import { post } from './api';
import { threadUrl } from './inboxUrl';
import type { InboxToastModel } from './components/Toast';

interface DoneHost {
  routeRef: { readonly current: { thread?: string | null } };
  closeOpen: (threadIds: readonly string[]) => void;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  showError: (cause: unknown) => void;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  say: (text: string) => void;
}

interface DoneAnswer {
  before: InboxDoneMark | null;
  read: boolean;
}

export type MarkDone = (row: InboxListRow, done: boolean) => Promise<boolean>;

/** The window's Mark done, for the thread's ⋯ (components/DoneMenuItem.tsx), set by App on each draw. */
export const doneHost: { current: { markDone: MarkDone; rowOf: (threadId: string) => InboxListRow | undefined } | null } = { current: null };

export function doneWrites(host: DoneHost): { markDone: MarkDone } {
  const markDone: MarkDone = async (row, done) => {
    const threadId = row.thread_id;
    const open = host.routeRef.current.thread;
    let answer: DoneAnswer;
    try {
      answer = await post<DoneAnswer>(threadUrl(threadId, '/done'), { done });
    } catch (cause) {
      host.showError(cause);
      return false;
    }
    if (done) host.closeOpen([threadId]);
    await host.afterWrite([threadId]);
    host.showToast({
      icon: 'check',
      lead: done ? 'Marked done' : 'Not done',
      ...(threadId !== open ? { detail: `“${row.subject ?? '(no subject)'}”` } : {}),
      onUndo: () =>
        void post(threadUrl(threadId, '/done'), { restore: answer.before, unread: answer.read })
          .then(() => host.afterWrite([threadId]))
          .then(() => host.say('Undone.'), host.showError),
    });
    return true;
  };
  return { markDone };
}
