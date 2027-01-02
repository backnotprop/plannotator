/**
 * A thread the person archives in this window leaves the list on screen at once (the owner, 2026-11-29: "It leaves
 * right away, with Undo — and if it was the open thread, that thread closes"; it reversed approval "inbox-list-view",
 * R7, for Archive). Every way to archive goes through here: the single action (archiveWrites.ts: the thread's own
 * menu and foot, a row's menu, a swipe, Shift+E), the picks and a band's Archive all (bulkWrites.ts), all at once; the
 * project menu's Archive all (App.tsx `projectAction`) and deleting an agent with its threads (agentWrites.ts) once the
 * server's answer names the threads.
 *
 * Only the archived rows leave, with the settle's slide: no other row moves for them, nothing that waits behind
 * "N new · Show" comes in, and the rows leaving are not read as news (`noticeLatest`). Archiving the open thread closes
 * it, and on a wide window that close settles the list a beat later as any close does. Undo puts each row back between
 * the same neighbours it had, before the list read that follows (one move). Until the list read
 * after the write lands, a list the window still holds may list the thread; the rows `leaving` are kept out of the
 * list on screen whatever sets it (App.tsx wraps `setShown` with `keepLeft`), so a settle in that gap never brings
 * the row back for a moment.
 */
import type { Dispatch, SetStateAction } from 'react';
import { inboxRowInDone, inboxRowMovedToDone, inboxRowOutOfDone, type InboxListSection } from '@plannotator/core/inbox-types';
import { adoptKeepingOpen, drawnSection, settleRow, withoutRows } from './held';
import { shownRowOf } from './rowActions';

/** The list on screen without the rows still leaving. */
export function keepLeft(sections: InboxListSection[] | null, leaving: ReadonlySet<string>): InboxListSection[] | null {
  return sections && leaving.size > 0 ? withoutRows(sections, leaving) : sections;
}

/** A Done or Not done still being written: the row's `last_at` as it was pressed, and when. */
export interface RowMove {
  done: boolean;
  at: string;
  last_at: string;
}

/**
 * The rows a Done or Not done still being written moved (doneWrites.ts) stay moved: a list read sent before that write
 * has them where they were. Each list's own row is what moves, and one with a newer message than the pressed one is no longer done.
 */
export function keepMoved(sections: InboxListSection[] | null, moved: ReadonlyMap<string, RowMove>): InboxListSection[] | null {
  if (!sections) return sections;
  let kept = sections;
  for (const [id, { done, at, last_at }] of moved) {
    const drawn = shownRowOf(kept, id);
    if (!drawn || (done && drawn.last_at > last_at)) continue;
    const next = done ? inboxRowMovedToDone(drawn, at) : inboxRowOutOfDone(drawn);
    if (inboxRowInDone(drawn) !== inboxRowInDone(next)) kept = settleRow(kept, next);
  }
  return kept;
}

/**
 * The latest list as "N new · Show" reads it (app/useListView.ts): without the rows still leaving. Until the list read
 * after the write lands, the latest list still has an archived thread the screen no longer draws; read as news, it
 * would flash "1 new" (and, at the list's top, push every row down by the bar for a moment).
 */
export function noticeLatest(latest: InboxListSection[], leaving: ReadonlySet<string> | undefined): InboxListSection[] {
  return leaving && leaving.size > 0 ? withoutRows(latest, leaving) : latest;
}

/**
 * The rows `threadIds` back on screen where `before` drew them, between the same neighbours (held.ts
 * `adoptKeepingOpen`), each in its state as the list on screen now has it, else as `before` drew it. A row `before`
 * did not draw stays as it is (out, or wherever the list put it); every other row stays where it is.
 */
export function rowsBack(shown: readonly InboxListSection[], before: readonly InboxListSection[], threadIds: readonly string[]): InboxListSection[] {
  const ids = new Set(threadIds);
  const order = before.flatMap((section) => section.threads.map((row) => row.thread_id)).filter((id) => ids.has(id));
  return order.reduce<InboxListSection[]>((sections, id) => (drawnSection(before, id) === null ? sections : adoptKeepingOpen(before, sections, id)), shown as InboxListSection[]);
}

/**
 * Where the thread covers the list (a phone, a narrow window), Back from a thread the latest list no longer has
 * (archived here or elsewhere, or deleted, while it was open): its row leaves, and nothing else moves. Null when
 * the list still has the thread, or draws no row for it.
 */
export function leftOnBack(shown: readonly InboxListSection[] | null, latest: readonly InboxListSection[], threadId: string): InboxListSection[] | null {
  if (!shown || drawnSection(shown, threadId) === null) return null;
  if (latest.some((section) => section.threads.some((row) => row.thread_id === threadId))) return null;
  return withoutRows(shown, new Set([threadId]));
}

export interface ArchiveLeaveHost {
  shownRef: { readonly current: InboxListSection[] | null };
  setShown: Dispatch<SetStateAction<InboxListSection[] | null>>;
  armSlide: () => void;
  /** The rows still leaving (App.tsx keeps them out of every list it sets). */
  leaving: Set<string>;
  /** The rows a Done or Not done moved, until the list read after its write (`keepMoved`). */
  moved: Map<string, RowMove>;
  routeRef: { readonly current: { thread?: string | null } };
  /** The open thread closes, as its own ✕ (or a phone's ‹) closes it. */
  closeThread: () => void;
  /** Several panes side by side: an archived thread's pane closes by itself (ThreadPanes.tsx `GoneWatch`). */
  panesBeside: () => boolean;
}

export type ArchiveLeave = ReturnType<typeof archiveLeave>;

export function archiveLeave({ shownRef, setShown, armSlide, leaving, moved, routeRef, closeThread, panesBeside }: ArchiveLeaveHost) {
  /** The rows leave now; the list as drawn before, for Undo and a refused write (null: nothing on screen). */
  const leave = (threadIds: readonly string[]): InboxListSection[] | null => {
    const drawn = shownRef.current;
    for (const id of threadIds) leaving.add(id);
    if (!drawn || !threadIds.some((id) => drawnSection(drawn, id) !== null)) return drawn;
    armSlide();
    setShown((current) => (current ? withoutRows(current, new Set(threadIds)) : current));
    return drawn;
  };
  /** The list read after the write has landed (or the write is being taken back): the rows are no longer held out. */
  const done = (threadIds: readonly string[]) => {
    for (const id of threadIds) leaving.delete(id);
  };
  /** Undo, or a refused write: the rows come back where they were drawn, with the slide. */
  const back = (before: readonly InboxListSection[] | null, threadIds: readonly string[]) => {
    done(threadIds);
    if (!before || threadIds.length === 0) return;
    armSlide();
    setShown((current) => (current ? rowsBack(current, before, threadIds) : current));
  };
  /** The open thread was one of them: it closes (nothing else opens). Beside other panes its own pane closes. */
  const closeOpen = (threadIds: readonly string[]) => {
    const open = routeRef.current.thread;
    if (open && threadIds.includes(open) && !panesBeside()) closeThread();
  };
  return { leave, done, back, closeOpen, moved };
}
