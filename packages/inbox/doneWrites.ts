/**
 * Mark done and Not done on one thread, with Undo (doneMenu.ts says which a menu offers): the row's menu and its phone
 * sheet, and the thread's ⋯. The write goes to the thread's own machine (`threadUrl`), as Archive's does. Mark done
 * closes the open thread as Archive does; once the list read after the write lands, the row moves into Done (or back to
 * its group) at once.
 * The toast is Archive's, with its Undo: the mark as it was, and what Mark done read moved back. A machine that is away
 * holds the write (the toast says it applies when that machine is back; the row moves then); an older one is told to update.
 */
import type { InboxDoneMark, InboxListRow } from '@plannotator/core/inbox-types';
import { post } from './api';
import { hasMachineMark, linkedMachineFacts, machineOf, threadUrl } from './inboxUrl';
import type { InboxToastModel } from './components/Toast';

interface DoneHost {
  routeRef: { readonly current: { thread?: string | null } };
  closeOpen: (threadIds: readonly string[]) => void;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  settleRow: (threadId: string) => void;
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
    // A linked machine whose list was read and has no `done-marks` runs an older Plannotator: say so, write nothing.
    const machine = machineOf(threadId);
    const facts = machine ? linkedMachineFacts(machine) : null;
    if (facts?.listed && !hasMachineMark(machine, 'done-marks')) {
      host.showToast({ icon: 'warn', lead: `Update Plannotator on ${facts.name} to mark its threads done. Nothing changed.`, wrap: true });
      return false;
    }
    let answer: DoneAnswer;
    try {
      answer = await post<DoneAnswer>(threadUrl(threadId, '/done'), { done });
    } catch (cause) {
      host.showError(cause);
      return false;
    }
    if (done) host.closeOpen([threadId]);
    await host.afterWrite([threadId]);
    // The row moves now (into Done, or back to its group), even while the list holds still for an open thread.
    host.settleRow(threadId);
    host.showToast({
      icon: 'check',
      lead: done ? 'Marked done' : 'Not done',
      ...(threadId !== open ? { detail: `“${row.subject ?? '(no subject)'}”` } : {}),
      onUndo: () =>
        void post(threadUrl(threadId, '/done'), { restore: answer.before, unread: answer.read })
          .then(() => host.afterWrite([threadId]))
          .then(() => {
            host.settleRow(threadId);
            host.say('Undone.');
          }, host.showError),
    });
    return true;
  };
  return { markDone };
}
