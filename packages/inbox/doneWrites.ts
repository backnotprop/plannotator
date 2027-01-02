/**
 * Done and Not done on one thread, with Undo: its row's button, menu and swipe, the thread's ⋯ and foot. The row takes
 * its place at once, in Done or back out of it, so it leaves the list on screen as an archived one does; the write goes to the thread's
 * own machine. Done closes the open thread, as Archive does. Undo takes back this press whole (`press`,
 * server inbox-done-route.ts): questions, unread, Priority and snooze. A machine that is away holds the write and its
 * Undo; one too old to know Done is said so, and nothing changes.
 */
import type { Dispatch, SetStateAction } from 'react';
import { inboxReplyFailed, inboxRowMovedToDone, inboxRowOutOfDone, type InboxListRow, type InboxListSection } from '@plannotator/core/inbox-types';
import { newUuid } from '@plannotator/ui/utils/uuid';
import { InboxApiError, type ListModel } from './api';
import type { ArchiveLeave } from './archiveLeave';
import type { ToastShown, InboxToastModel } from './components/Toast';
import { withRow } from './data/apply/list';
import { postDone, undoDone } from './data/doneApi';
import type { RowWrites } from './data/actions/rows';
import { titleOf } from './components/rowParts';
import { plural } from './format';
import { listGroups, settleRow, settleThread, withoutRows } from './held';
import { hasMachineMark, linkedMachineFacts, machineOf } from './inboxUrl';
import { setAsideCount } from './markRead';
import { heldCopy, madeOrHeld } from './outboxReceipt';
import { shownRowOf, type RowPatch } from './rowActions';

export interface DoneHost {
  rowOf: (threadId: string) => InboxListRow | undefined;
  shownRef: { readonly current: InboxListSection[] | null };
  latestRef: { readonly current: ListModel | null };
  /** Takes a list as a read does. */
  putLatest: (list: ListModel) => void;
  setShown: Dispatch<SetStateAction<InboxListSection[] | null>>;
  armSlide: () => void;
  rowWrites: RowWrites;
  leave: Pick<ArchiveLeave, 'back' | 'closeOpen' | 'moved'>;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  showError: (cause: unknown) => ToastShown;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => ToastShown;
  say: (text: string) => void;
}

/**
 * Why it cannot go: an older Plannotator on its linked computer (null while that was not read yet: its write is held); or,
 * for Done (`row`), what Done sets nothing aside for: its agent stopped at a prompt of its own, or a reply that failed.
 */
export function doneRefusal(threadId: string, row?: InboxListRow): string | null {
  if (row?.section === 'stopped' && !row.questions.stopped) return 'Its agent waits at a prompt, so the thread stays.';
  if (row && inboxReplyFailed(row)) return `Your ${row.delivery!.kind} did not reach the agent, so the thread stays.`;
  const machine = machineOf(threadId);
  const facts = machine ? linkedMachineFacts(machine) : null;
  return facts?.listed && !hasMachineMark(machine, 'done-marks') ? `Update Plannotator on ${facts.name} to move its threads to Done.` : null;
}

export const WROTE_SINCE = 'A message just came in, so the thread stays.';
export const wroteSince = (cause: unknown): boolean => cause instanceof InboxApiError && cause.code === 'thread_moved_on';

/** "2 questions set aside": what Done closed unanswered. Null for nothing. */
export function setAsideWords(rows: readonly InboxListRow[]): string | null {
  const { questions, actions } = setAsideCount(rows);
  const what = [questions > 0 ? plural(questions, 'question') : null, actions > 0 ? plural(actions, 'action item') : null].filter(Boolean).join(' and ');
  return what ? `${what} set aside` : null;
}

/** The rows drawn moved now; the list as it was, for Undo and a refused write. `settle`: as the latest read has them. */
export function doneRows(host: Pick<DoneHost, 'shownRef' | 'latestRef' | 'putLatest' | 'setShown' | 'armSlide' | 'leave'>) {
  const release = (threadIds: readonly string[]) => threadIds.forEach((id) => host.leave.moved.delete(id));
  return {
    /** The list read after the write has landed: the rows are drawn as the list has them. */
    release,
    move: (rows: readonly InboxListRow[], done: boolean, at: string): InboxListSection[] | null => {
      const before = host.shownRef.current;
      host.armSlide();
      const next = rows.map((row) => (done ? inboxRowMovedToDone(row, at) : inboxRowOutOfDone(row)));
      for (const { thread_id, last_at } of rows) host.leave.moved.set(thread_id, { done, at, last_at });
      host.setShown((current) => (current ? next.reduce(settleRow, current) : current));
      return before;
    },
    /** Done, its thread closing: the list settles by the row as moved (App's settleList), not by the read from before it. */
    close: (rows: readonly InboxListRow[], at: string) => {
      const latest = host.latestRef.current;
      if (latest) host.putLatest(rows.reduce((list, row) => withRow(list, inboxRowMovedToDone(row, at)), latest));
      host.leave.closeOpen(rows.map((row) => row.thread_id));
    },
    settle: (threadIds: readonly string[]) => {
      release(threadIds);
      const latest = host.latestRef.current;
      if (!latest) return;
      const groups = listGroups(latest);
      host.armSlide();
      host.setShown((current) => (current ? threadIds.reduce((sections, id) => settleThread(sections, groups, id), current) : current));
    },
    back: (before: InboxListSection[] | null, threadIds: readonly string[]) => {
      release(threadIds);
      host.setShown((current) => (current ? withoutRows(current, new Set(threadIds)) : current));
      host.leave.back(before, threadIds);
    },
  };
}

export function donePatch(row: InboxListRow, done: boolean, at: string): RowPatch {
  const next = done ? inboxRowMovedToDone(row, at) : inboxRowOutOfDone(row);
  return { read_at: next.read_at, unread: next.unread, unseen: next.unseen, section: next.section, done: next.done, questions: next.questions, ranked: next.ranked, snoozed: next.snoozed };
}

export type MoveDone = (threadId: string, done: boolean) => Promise<number | boolean>;

export function doneWrites(host: DoneHost): { moveDone: MoveDone } {
  const { rowOf, shownRef, leave, afterWrite, showToast } = host;
  const rows = doneRows(host);
  const moveDone: MoveDone = async (threadId, done) => {
    const row = rowOf(threadId) ?? shownRowOf(shownRef.current, threadId);
    const refusal = doneRefusal(threadId, done && row ? row : undefined);
    if (refusal) return showToast({ icon: 'warn', lead: refusal, wrap: true, final: true }) ?? false;
    const drawn = shownRowOf(shownRef.current, threadId) ?? row;
    const at = new Date().toISOString();
    const press = newUuid();
    const drawing = row && host.rowWrites.draw(threadId, { patch: donePatch(row, done, at) });
    const before = row ? rows.move([row], done, at) : null;
    let held: string | null;
    try {
      held = await madeOrHeld(postDone(threadId, { done, press, ...(done && drawn ? { seen_at: drawn.last_at } : {}) }));
    } catch (cause) {
      drawing?.failed();
      rows.back(before, [threadId]);
      if (!wroteSince(cause)) return host.showError(cause) ?? false;
      await afterWrite([threadId]);
      rows.settle([threadId]);
      return showToast({ icon: 'warn', lead: WROTE_SINCE, name: row ? titleOf(row) : undefined }) ?? false;
    }
    if (done) row ? rows.close([row], at) : leave.closeOpen([threadId]);
    void afterWrite([threadId]).then(() => held === null && rows.settle([threadId])).finally(() => (rows.release([threadId]), drawing?.done()));
    const closed = done && row ? setAsideWords([row]) : null;
    showToast({
      ...heldCopy({ icon: 'check' as const, lead: done ? 'Moved to Done' : 'Moved out of Done', phoneLead: done ? 'Done' : 'Not done', name: row ? titleOf(row) : undefined, ...(closed ? { detail: closed } : {}) }, held),
      onUndo: async () => {
        try {
          await madeOrHeld(undoDone(threadId, press));
        } catch (cause) {
          return host.showError(cause);
        }
        rows.back(before, [threadId]);
        await afterWrite([threadId]);
        host.say('Undone.');
      },
    });
    return true;
  };
  return { moveDone };
}
