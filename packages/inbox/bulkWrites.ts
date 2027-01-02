/**
 * The picks' bar (rowPicks.ts): one action on several threads, with one toast and one Undo. Each thread goes through
 * its own route, so a linked machine's thread goes to that machine as its single action does (api.ts `threadUrl`); a
 * write held for a machine that is away counts as made, and the toast says it applies when that machine is back. The
 * rows are drawn as the single actions draw them (archiveWrites.ts, App.tsx `markRead`, snoozeWrites.ts,
 * priorityWrites.ts): read rows stay where they are until the list settles; archived rows leave at once
 * (archiveLeave.ts); snoozed rows move now, and Priority sorts again.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { InboxListRow, InboxListSection, InboxPriorityBefore } from '@plannotator/core/inbox-types';
import { plural } from '@plannotator/core/inbox-format';
import { inboxSnoozeRunning, inboxSnoozeWhen } from '@plannotator/core/inbox-snooze';
import { InboxHeldError, inboxApi, type ListModel, type OutboxView } from './api';
import { markUnreadWrite, takeLookBack, undoMarkUnread } from './undoMarkUnread';
import { drawnSection, listGroups, putRowBack, replaceHeldRow, settleThread } from './held';
import { archivedRowPatch, patchShownRow, readRowPatch, shownRowOf } from './rowActions';
import type { ArchiveLeave } from './archiveLeave';
import { setAsideCount, type SetAsideCount } from './markRead';
import { postDone, undoDone } from './data/doneApi';
import { WROTE_SINCE, wroteSince, donePatch, doneRefusal, doneRows, setAsideWords } from './doneWrites';
import { currentArchiveAllRows, currentMarkAllRows, currentReaskAllRows } from './markAllRead';
import { postReaskAll } from './data/actions/reaskAll';
import { reaskAllQuiet, reaskAllToast, tallyReaskAll } from './reaskAll';
import { newUuid } from '@plannotator/ui/utils/uuid';
import { batchToastWhy, didNotChange } from './projectMenu';
import type { RowWrites } from './data/actions/rows';
import { errorToast } from './toastError';
import type { InboxToastModel, ToastShown } from './components/Toast';
import type { BulkAction } from './rowPicks';
import type { CombinesTracker } from './components/useCombines';
import { hideThreadsWithUndo } from './pulls/hiddenPulls';
import { nudgeWriter, type NudgeItem, type NudgeSent } from './nudgeWrites';

/** How many threads' writes are on their way at once. */
const AT_ONCE = 6;

export interface BulkHost {
  rowOf: (threadId: string) => InboxListRow | undefined;
  rowWrites: RowWrites;
  setShown: Dispatch<SetStateAction<InboxListSection[] | null>>;
  shownRef: { readonly current: InboxListSection[] | null };
  latestRef: { readonly current: ListModel | null };
  putLatest: (list: ListModel) => void;
  routeRef: { readonly current: { thread?: string | null } };
  listCovered: () => boolean;
  armSlide: () => void;
  afterWrite: (written?: readonly string[]) => Promise<unknown>;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => ToastShown;
  say: (text: string) => void;
  warnSetAside: (count: SetAsideCount, bulk: boolean) => Promise<boolean>;
  restoreSnooze: (threadId: string, snooze: InboxListRow['snoozed']) => Promise<void>;
  /** Priority's order, sorted whole, while that view shows (priorityWrites.ts). */
  sortPriority: () => void;
  /** Archived rows leave the list at once, the open thread closing (archiveLeave.ts). */
  leave: ArchiveLeave;
  /** Mark unread on the open thread closes it (App.tsx `markUnread`). */
  closeThread: () => void;
  /** A Combine's new thread, from its toast (useCombines.ts). */
  openThread: (threadId: string) => void;
  /** The writes this Inbox holds for other machines: a thread with a nudge held there takes no other (nudgeWrites.ts). */
  outbox?: ReadonlyMap<string, OutboxView>;
}

/** One thread's write: made, held for its machine (named), or refused (why). `R`: what was written to (a row, a nudge). */
type Outcome<T, R = InboxListRow> = { row: R; ok: true; value: T; held: string | null } | { row: R; ok: false; cause: unknown };
type Made<R> = Extract<Outcome<unknown, R>, { ok: true }>;

/** Each row's write, AT_ONCE at a time, in the rows' order. */
export async function eachRow<T, R = InboxListRow>(rows: readonly R[], write: (row: R) => Promise<T>): Promise<Outcome<T, R>[]> {
  const out: Outcome<T, R>[] = new Array(rows.length);
  let next = 0;
  const lane = async () => {
    while (next < rows.length) {
      const at = next++;
      const row = rows[at]!;
      try {
        out[at] = { row, ok: true, value: await write(row), held: null };
      } catch (cause) {
        out[at] = cause instanceof InboxHeldError ? { row, ok: true, value: undefined as T, held: cause.machine?.name ?? 'the other machine' } : { row, ok: false, cause };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, rows.length) }, lane));
  return out;
}

const WORDS: Record<BulkAction, (n: string) => string> = {
  done: (n) => `Moved ${n} to Done`,
  'not-done': (n) => `Moved ${n} out of Done`,
  archive: (n) => `Archived ${n}`,
  snooze: (n) => `Snoozed ${n}`,
  read: (n) => `Marked ${n} read`,
  reask: (n) => `Asked ${n} again`,
  unread: (n) => `Marked ${n} unread`,
  star: (n) => `Starred ${n}`,
  unstar: (n) => `Unstarred ${n}`,
  'priority-add': (n) => `Added ${n} to Priority`,
  'priority-remove': (n) => `Removed ${n} from Priority`,
  'hide-pulls': (n) => `Hid the pull requests of ${n}`,
  nudge: (n) => `Nudged ${n}`,
};

/**
 * The toast for a bulk action: "Archived 3 threads", "Archived 2 of 3 threads" when some were refused (the first
 * refusal's words after it), and how many wait for a machine that is away. Null when nothing was made.
 */
export function bulkToast(action: BulkAction, outcomes: readonly Outcome<unknown, unknown>[], detail?: string, words = WORDS[action]): Pick<InboxToastModel, 'icon' | 'lead' | 'phoneLead' | 'detail' | 'wrap'> | null {
  const made = outcomes.filter((o) => o.ok);
  if (made.length === 0) return null;
  const refused = outcomes.filter((o): o is Extract<Outcome<unknown, unknown>, { ok: false }> => !o.ok);
  const held = made.filter((o) => o.ok && o.held);
  const total = outcomes.length;
  const count = refused.length > 0 ? `${made.length} of ${plural(total, 'thread')}` : plural(made.length, 'thread');
  const parts: string[] = [];
  if (detail) parts.push(detail);
  if (held.length > 0) {
    const names = [...new Set(held.map((o) => (o.ok ? o.held : null)))];
    parts.push(names.length === 1 ? `${held.length} when ${names[0]} is back` : `${held.length} when their machines are back`);
  }
  if (refused.length > 0) {
    const why = refused[0]!.cause instanceof Error && refused[0]!.cause.message ? refused[0]!.cause.message : 'It didn’t go.';
    parts.push(didNotChange(refused.length, why));
  }
  return {
    icon: refused.length > 0 ? 'warn' : action === 'archive' ? 'archive' : action === 'snooze' ? 'clock' : action === 'unread' ? 'unread' : 'check',
    lead: words(count),
    phoneLead: words(String(made.length)),
    ...(parts.length > 0 ? { detail: parts.join(' · ') } : {}),
    ...(refused.length > 0 ? { wrap: true } : {}),
  };
}

/**
 * Mark all as read's and Archive all's toast (the list's ⋮ and a band's menu, markAllRead.ts): the picks' toast with
 * the project menu's words after the count (projectMenu.ts `batchToastWhy`), read from the rows that changed, never one
 * refused: the warning icon when an agent was stopped or held up, a phone's words for it, and the agent's whole name
 * for the live region.
 */
export function batchAllToast(action: 'read' | 'archive', outcomes: readonly Outcome<unknown>[]): Pick<InboxToastModel, 'icon' | 'lead' | 'phoneLead' | 'detail' | 'speech' | 'wrap'> | null {
  const { why, warn, said } = batchToastWhy(outcomes.flatMap((o) => (o.ok ? [o.row] : [])));
  const copy = bulkToast(action, outcomes, why || undefined);
  if (!copy) return null;
  const alone = copy.detail === why;
  return {
    ...copy,
    icon: warn ? 'warn' : copy.icon,
    ...(why ? { speech: `${copy.lead}. ${said && alone ? said : copy.detail}.` } : {}),
  };
}

/** Add tag on the picks: "Tagged 3 threads · Billing", "Removed 3 threads · from Billing". */
export function tagsToast(outcomes: readonly Outcome<unknown>[], tag: string, on: boolean): Pick<InboxToastModel, 'icon' | 'lead' | 'phoneLead' | 'detail' | 'wrap'> | null {
  const copy = bulkToast('archive', outcomes, on ? tag : `from ${tag}`);
  if (!copy) return null;
  const n = copy.lead.replace(/^Archived /, '');
  return { ...copy, icon: copy.icon === 'warn' ? 'warn' : 'check', lead: `${on ? 'Tagged' : 'Removed'} ${n}`, phoneLead: on ? 'Tagged' : 'Removed' };
}

export function bulkWrites(host: BulkHost) {
  const { rowOf, rowWrites, setShown, shownRef, latestRef, routeRef, listCovered, armSlide, afterWrite, showToast, say } = host;
  const ids = <R extends { thread_id: string }>(outcomes: readonly Outcome<unknown, R>[]) => outcomes.filter((o) => o.ok).map((o) => o.row.thread_id);
  /** Every row refused: the window's error toast, as a single action's. */
  const allRefused = (outcomes: readonly Outcome<unknown, unknown>[]) => {
    const first = outcomes.find((o) => !o.ok);
    if (first && !first.ok) showToast(errorToast(first.cause, 'The threads did not change.'));
  };
  /** Undo: each made write taken back, then "Moved back." */
  const undoWith = <R extends { thread_id: string } = InboxListRow>(outcomes: readonly Outcome<unknown, R>[], back: (o: Made<R>) => Promise<unknown>, after?: (written: string[]) => void) => async () => {
      const made = outcomes.filter((o): o is Made<R> => o.ok);
      const undone = await eachRow(
        made.map((o) => o.row),
        (row) => back(made.find((o) => o.row.thread_id === row.thread_id)!),
      );
      await afterWrite(ids(undone));
      after?.(ids(undone));
      const refused = undone.find((o) => !o.ok);
      if (refused && !refused.ok) {
        return showToast(errorToast(refused.cause, 'Some threads did not move back.'));
      }
      say('Moved back.');
  };
  const finish = (action: BulkAction, outcomes: readonly Outcome<unknown, unknown>[], onUndo: () => unknown, detail?: string, all = false) => {
    const copy = all && (action === 'read' || action === 'archive') ? batchAllToast(action, outcomes as readonly Outcome<unknown>[]) : bulkToast(action, outcomes, detail);
    if (!copy) return allRefused(outcomes);
    showToast({ ...copy, onUndo });
  };
  /** Rows a snooze moves now: each settles into its group, and Undo puts each back. */
  const moveRows = (threadIds: readonly string[]): InboxListSection[] | null => {
    const drawn = shownRef.current;
    if ((routeRef.current.thread && listCovered()) || !drawn || !latestRef.current || threadIds.length === 0) return null;
    const groups = listGroups(latestRef.current);
    armSlide();
    setShown((current) => (current ? threadIds.reduce((sections, id) => settleThread(sections, groups, id), current) : current));
    return drawn;
  };
  const putBack = (drawnBefore: InboxListSection[] | null) => (threadIds: readonly string[]) => {
    if (!drawnBefore || (routeRef.current.thread && listCovered())) return;
    armSlide();
    setShown((current) =>
      current
        ? threadIds.reduce((sections, id) => {
            const now = rowOf(id);
            return now ? putRowBack(replaceHeldRow(sections, now), drawnBefore, id) : sections;
          }, current)
        : current,
    );
  };

  /**
   * `all`: Archive all (a band's menu, `archiveAll`), with its toast (`batchAllToast`). A thread that came back from the
   * archive is read instead, which archives it again (as the project menu's Archive all does; the picks never take one).
   */
  const archive = async (rows: readonly InboxListRow[], all = false) => {
    const at = new Date().toISOString();
    const drawings = new Map(rows.map((row) => [row.thread_id, rowWrites.draw(row.thread_id, { patch: archivedRowPatch(row, at) })] as const));
    // The rows leave the list now (archiveLeave.ts); a refused one comes back where it was.
    const drawnBefore = host.leave.leave(rows.map((row) => row.thread_id));
    const cameBack = (row: InboxListRow) => !!row.resolved_at;
    const outcomes = await eachRow(rows, (row) => (cameBack(row) ? inboxApi.markRead(row.thread_id, true) : inboxApi.resolve(row.thread_id, true)));
    const refused = outcomes.filter((o) => !o.ok).map((o) => o.row.thread_id);
    for (const id of refused) drawings.get(id)!.failed();
    host.leave.back(drawnBefore, refused);
    host.leave.closeOpen(ids(outcomes));
    void afterWrite(ids(outcomes)).finally(() => {
      drawings.forEach((drawing) => drawing.done());
      host.leave.done(ids(outcomes));
    });
    // Archive ends a snooze: Undo unarchives first, since an archived thread takes none.
    // For a machine that is away each is held, in that order, so both go when it is back.
    finish(
      'archive',
      outcomes,
      undoWith(
        outcomes,
        async ({ row }) => {
          host.leave.done([row.thread_id]);
          // Each row back where it was drawn once its write lands, before the list read (which then only brings its
          // state up to date in place): one move, never its sorted place first.
          const placeBack = () => host.leave.back(drawnBefore, [row.thread_id]);
          if (cameBack(row)) return inboxApi.markRead(row.thread_id, false).then(placeBack);
          let held: InboxHeldError | null = null;
          for (const write of [() => inboxApi.resolve(row.thread_id, false), () => host.restoreSnooze(row.thread_id, row.snoozed)]) {
            try {
              await write();
            } catch (cause) {
              if (!(cause instanceof InboxHeldError)) throw cause;
              held ??= cause;
            }
          }
          if (held) throw held;
          placeBack();
        },
      ),
      undefined,
      all,
    );
  };

  const doneShown = doneRows(host);
  /** Done and Not done, each thread as its own button does it (doneWrites.ts). One an older linked computer cannot take is left as it is. */
  const moveDone = async (picked: readonly InboxListRow[], done: boolean) => {
    const rows = picked.map((row) => rowOf(row.thread_id) ?? row);
    const seenAt = new Map(rows.map((row) => [row.thread_id, (shownRowOf(shownRef.current, row.thread_id) ?? row).last_at]));
    const presses = new Map(rows.map((row) => [row.thread_id, newUuid()]));
    const at = new Date().toISOString();
    const takes = rows.filter((row) => doneRefusal(row.thread_id, done ? row : undefined) === null);
    const drawings = new Map(takes.map((row) => [row.thread_id, rowWrites.draw(row.thread_id, { patch: donePatch(row, done, at) })] as const));
    const before = doneShown.move(takes, done, at);
    const outcomes = await eachRow(rows, async (row) => {
      const refusal = doneRefusal(row.thread_id, done ? row : undefined);
      if (refusal) throw new Error(refusal);
      try {
        return await postDone(row.thread_id, { done, press: presses.get(row.thread_id)!, ...(done ? { seen_at: seenAt.get(row.thread_id)! } : {}) });
      } catch (cause) {
        throw wroteSince(cause) ? new Error(WROTE_SINCE) : cause;
      }
    });
    const refused = outcomes.filter((o) => !o.ok && drawings.has(o.row.thread_id)).map((o) => o.row.thread_id);
    for (const id of refused) drawings.get(id)!.failed();
    if (refused.length > 0) doneShown.back(before, refused);
    if (done) doneShown.close(outcomes.flatMap((o) => (o.ok ? [o.row] : [])), at);
    const landed = outcomes.filter((o) => !o.ok || o.held === null).map((o) => o.row.thread_id);
    void afterWrite([...drawings.keys()]).then(() => doneShown.settle(landed)).finally(() => (doneShown.release([...drawings.keys()]), drawings.forEach((drawing) => drawing.done())));
    const made = outcomes.flatMap((o) => (o.ok ? [o.row] : []));
    finish(
      done ? 'done' : 'not-done',
      outcomes,
      undoWith(outcomes, ({ row }) => undoDone(row.thread_id, presses.get(row.thread_id)!).finally(() => doneShown.back(before, [row.thread_id]))),
      done ? (setAsideWords(made) ?? undefined) : undefined,
    );
  };

  const snooze = async (rows: readonly InboxListRow[], until: string) => {
    const outcomes = await eachRow(rows, (row) => inboxApi.snooze(row.thread_id, until));
    await afterWrite(ids(outcomes));
    const drawnBefore = moveRows(ids(outcomes).filter((id) => !!rowOf(id)?.snoozed));
    finish(
      'snooze',
      outcomes,
      undoWith(outcomes, ({ row }) => inboxApi.snooze(row.thread_id, row.snoozed && inboxSnoozeRunning(row.snoozed.until) ? row.snoozed.until : null, { at: row.snoozed?.at }), putBack(drawnBefore)),
      inboxSnoozeWhen(until),
    );
  };

  /**
   * False when the warning was cancelled: nothing was written (a drop on Quiet keeps the picks then, listDrops.tsx).
   * Each thread is read as it is now (`rowOf`): the list holds still, so a picked row can be older than its thread
   * (news waiting behind "N new"), and the warning counts the questions the write really closes. A picked row is
   * written whatever waits there (the person picked it). `all`: Mark all as read's toast (`batchAllToast`).
   */
  const markRead = async (picked: readonly InboxListRow[], all = false): Promise<boolean> => {
    const rows = picked.map((row) => rowOf(row.thread_id) ?? row);
    // Questions these would close unanswered: the warning asks once for all of them, as Mark all as read does.
    if (!(await host.warnSetAside(setAsideCount(rows), true))) return false;
    const patch = readRowPatch(new Date().toISOString());
    const drawn = rows.map((row) => shownRowOf(shownRef.current, row.thread_id));
    const drawings = rows.map((row) => rowWrites.draw(row.thread_id, { patch }));
    setShown((current) => (current ? rows.reduce((sections, row) => patchShownRow(sections, row.thread_id, patch), current) : current));
    const outcomes = await eachRow(rows, (row) => inboxApi.markRead(row.thread_id, true));
    // A refused write: its row is drawn as it was (as Archive's), not read until the list settles.
    outcomes.forEach((o, i) => {
      if (o.ok) return;
      drawings[i]!.failed();
      const before = drawn[i];
      if (before) setShown((current) => (current ? replaceHeldRow(current, before) : current));
    });
    void afterWrite(ids(outcomes)).finally(() => drawings.forEach((drawing) => drawing.done()));
    // Mark read ended a snooze: its Undo puts that back too. A thread whose Mark read stood (its look taken back) only
    // got its look back: Undo takes the look again, as the project menu's Undo does (project-batch.ts `looked`); a
    // full move back would leave it more unread than it was.
    finish(
      'read',
      outcomes,
      undoWith(outcomes, async ({ row }) => {
        if ((row.read_at ?? null) !== null) await takeLookBack(row.thread_id);
        else await inboxApi.markRead(row.thread_id, false);
        await host.restoreSnooze(row.thread_id, row.snoozed);
      }),
      undefined,
      all,
    );
    return true;
  };

  /**
   * Mark all as read (the list's ⋮, a band's menu; markAllRead.ts): `drawn`, the rows it took off the list as drawn,
   * each written as its thread is now; a thread whose news waits behind "N new · Show" is left out and stays new
   * (`currentMarkAllRows`). False when nothing was written.
   */
  const markAllRead = async (drawn: readonly InboxListRow[]): Promise<boolean> => {
    const rows = currentMarkAllRows(drawn, rowOf, (id) => drawnSection(shownRef.current, id));
    if (rows.length === 0) return (say('Nothing to mark read.'), false);
    return markRead(rows, true);
  };

  /**
   * Archive all (a band's menu; markAllRead.ts): as Mark all as read, each thread as it is now, and a thread whose
   * news waits behind "N new · Show" is left out (`currentArchiveAllRows`), so a question not seen yet is never
   * archived away. No confirm, as the project menu's: the toast warns when an agent was stopped.
   */
  const archiveAll = async (drawn: readonly InboxListRow[]): Promise<boolean> => {
    const rows = currentArchiveAllRows(drawn, rowOf);
    if (rows.length === 0) return (say('Nothing to archive.'), false);
    await archive(rows, true);
    return true;
  };

  /**
   * Re-ask all (a band's menu, the picks' Re-ask; reaskAll.ts): each thread's own Re-ask to every agent there with a
   * question open, as the thread is now (`currentReaskAllRows`; news behind "N new · Show" leaves it out). One press,
   * one key (a retry answers the same notes); an agent whose note still waits is not asked twice. Nothing is drawn
   * here: each thread's row moves to Sent as its note lands. One toast, no Undo.
   */
  const reaskAll = async (drawn: readonly InboxListRow[]): Promise<boolean> => {
    const rows = currentReaskAllRows(drawn, rowOf, (id) => drawnSection(shownRef.current, id));
    if (rows.length === 0) return (say('Nothing to re-ask.'), false);
    const batch = newUuid();
    const outcomes = await eachRow(rows, (row) => postReaskAll(row.thread_id, batch));
    await afterWrite(outcomes.flatMap((o) => (o.ok && o.value.asked.length > 0 ? [o.row.thread_id] : [])));
    const tally = tallyReaskAll(outcomes);
    const copy = reaskAllToast(tally);
    if (!copy) return (say(reaskAllQuiet(tally)), false);
    showToast(copy);
    return true;
  };

  const markUnread = async (rows: readonly InboxListRow[]) => {
    // A Mark read of one of these still on its way goes first (App.tsx `markUnread`).
    await Promise.all(rows.map((row) => rowWrites.pendingRead(row.thread_id)));
    const outcomes = await eachRow(rows, (row) => markUnreadWrite(row.thread_id, (row.read_at ?? null) !== null));
    await afterWrite(ids(outcomes));
    // The open thread closes, as its own Mark unread does: left open, its next look would read it again.
    if (routeRef.current.thread && ids(outcomes).includes(routeRef.current.thread)) host.closeThread();
    finish('unread', outcomes, undoWith(outcomes, (o) => {
      const written = o.value as Awaited<ReturnType<typeof inboxApi.markUnread>> | undefined;
      return written?.wrote ? undoMarkUnread(o.row.thread_id, written.through_seq, (o.row.read_at ?? null) !== null) : Promise.resolve();
    }));
  };

  const star = async (rows: readonly InboxListRow[], on: boolean) => {
    const drawings = rows.map((row) => rowWrites.draw(row.thread_id, { pin: on }));
    const outcomes = await eachRow(rows, (row) => inboxApi.pin(row.thread_id, on));
    outcomes.forEach((o, i) => !o.ok && drawings[i]!.failed());
    await afterWrite(ids(outcomes)).finally(() => drawings.forEach((drawing) => drawing.done()));
    finish(on ? 'star' : 'unstar', outcomes, undoWith(outcomes, ({ row }) => inboxApi.pin(row.thread_id, !on)));
  };

  const setPriority = async (rows: readonly InboxListRow[], on: boolean) => {
    const added = new Map(on ? [] : host.latestRef.current?.ranking?.map((entry) => [entry.thread_id, entry.added ?? null]));
    const outcomes = await eachRow(rows, (row) => inboxApi.priority(row.thread_id, on));
    await afterWrite(ids(outcomes));
    host.sortPriority();
    finish(
      on ? 'priority-add' : 'priority-remove',
      outcomes,
      undoWith(outcomes, (o) => {
        const before = (o.value as { before?: InboxPriorityBefore } | undefined)?.before;
        // Held for a computer that is away, it answered nothing: an Add goes back by a Remove, which keeps an earlier one there; a Remove by the add this list held.
        if (!before && on) return inboxApi.priority(o.row.thread_id, false);
        return inboxApi.priority(o.row.thread_id, { restore: before ?? { at: added.get(o.row.thread_id) ?? null, off_at: null } });
      }, host.sortPriority),
    );
  };

  /**
   * Hide the picked threads' open PRs (pulls/hiddenPulls.ts): one write, one toast with Undo (which shows exactly those
   * PRs again); the threads leave the list once it reads again.
   */
  const hidePulls = async (rows: readonly InboxListRow[]) => {
    const ids = rows.map((row) => row.thread_id);
    if (await hideThreadsWithUndo(ids, (toast) => showToast(toast))) await afterWrite(ids);
  };

  /**
   * Nudge (nudgeWrites.ts): each thread's nudge, six at a time, one toast ("Nudged 3 threads", held ones "1 when Studio is
   * back") and one Undo, which takes back the nudges that still can be and cancels the held ones. `undone`: the threads
   * Undo took back (Grid lets its "Nudged just now" go). The outcomes, for Grid's lines.
   */
  const nudge = async (items: readonly NudgeItem[], undone?: (threads: string[]) => void) => {
    const writer = nudgeWriter();
    const outcomes = await eachRow(items, writer.write);
    void afterWrite(ids(outcomes));
    finish('nudge', outcomes, undoWith(outcomes, (o) => writer.back(o.row, o.value as NudgeSent | undefined), undone));
    return outcomes;
  };

  // The window's toasts, live region and writes for the picks' other actions (Combine's tracker, useCombines.ts).
  return { moveDone, archive, archiveAll, snooze, markRead, markAllRead, reaskAll, markUnread, star, setPriority, hidePulls, nudge, host };
}

/** With the Combines the window follows (useCombines.ts), which the picks' Combine… starts. */
export type BulkWrites = ReturnType<typeof bulkWrites> & { combines?: CombinesTracker };
