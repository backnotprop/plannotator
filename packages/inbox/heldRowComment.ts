/**
 * A file's own comment row and its comment on its way to another computer (heldComments.ts). The row asks `write`
 * for what to send: while a comment of the row waits (held, or refused and not written again), a press is that
 * comment again, by its id; with the very words it held, its very write (the same body and idempotency key, which
 * the outbox answers with the entry it made: nothing more is queued). So the other computer, which keeps a comment by
 * its id, never gets it twice, even after the box closed, the file closed or the window reloaded.
 *
 * The pane's save (`rowWrote`) keeps the comment here when the answer is `202` held, and drops it when it is saved
 * or fails at once (a real error is as before: the words stay in the box, the next press is a new comment).
 */
import { useContext, useEffect, useRef } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { InboxHeldError } from './api';
import { HeldScopeContext, type HeldThen } from './components/heldWrite';
import { outboxPending } from './machines';
import { dropHeldComment, heldComment, heldCommentLanded, heldCommentRefused, keepHeldComment, onHeldComment, sameRow, type HeldComment, type HeldRow } from './heldComments';

/** What a row's press hands the pane's save beside its comment: the write's key, the file, what the row held. */
export type RowSave = { key: string; file: string; row: HeldRow };

const newKey = (): string => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

/**
 * The pane's save, after its write answered: `cause` null (saved), or what it failed with. Held: the comment waits
 * here, and the follow-up (listed once it lands, its key dropped once refused) is returned for `useHeldWrite.say`.
 */
export function rowWrote(save: RowSave | undefined, annotation: Annotation, cause: unknown, listed: (record: InboxAnnotationRecord) => void): HeldThen | undefined {
  if (!save) return undefined;
  if (!(cause instanceof InboxHeldError)) {
    dropHeldComment(save.file, annotation.id);
    return undefined;
  }
  keepHeldComment({ file: save.file, annotation, key: save.key, outbox: cause.outbox, machine: cause.machine ? { name: cause.machine.name, state: cause.machine.state } : null, row: save.row });
  return {
    delivered: (answer) => {
      const record = answer && typeof answer === 'object' ? (answer as { annotation?: InboxAnnotationRecord }).annotation : undefined;
      if (record && typeof record === 'object' && record.id === annotation.id) listed(record);
      heldCommentLanded(save.file, annotation.id);
    },
    lost: () => heldCommentRefused(save.file, annotation.id),
  };
}

/** What a row starts with: its kept draft (the file closed and opened again), else the held comment's own row (a reload). */
export function heldRowStart<D extends { text: string; markup: HeldRow['markup']; time?: number | null; files?: HeldRow['files'] }>(file: string, waiting: D | null, listed: readonly Annotation[]): D | HeldRow | null {
  const kept = heldComment(file);
  if (!kept) return waiting;
  // Listed meanwhile: it landed; words that are still exactly it are spent.
  if (listed.some((annotation) => annotation.id === kept.annotation.id)) {
    heldCommentLanded(file, kept.annotation.id);
    return waiting && sameRow(waiting, kept.row) ? null : waiting;
  }
  return waiting ?? kept.row;
}

/**
 * For the row: `write` makes what a press sends. `now` reads the box as it is; `clear` empties it (a held comment
 * landed while the box still held exactly it); `send` is the pane's save, called once as the row mounts again for a
 * comment still on its way, so its status shows again (the same write: the outbox answers how it stands, or it lands).
 */
export function useHeldRow(file: string, listed: readonly Annotation[], readOnly: boolean, now: () => HeldRow, clear: () => void, send: (annotation: Annotation, save: RowSave) => Promise<boolean>) {
  const live = useRef({ now, clear, send });
  live.current = { now, clear, send };
  const entries = useContext(HeldScopeContext)?.entries;
  const scoped = useContext(HeldScopeContext) !== null;
  // Landed while this box held exactly it: the box empties, as after a save.
  useEffect(() => onHeldComment((landed: HeldComment) => {
    if (landed.file === file && sameRow(live.current.now(), landed.row)) live.current.clear();
  }), [file]);
  // Listed (its landing read in another way): the same.
  useEffect(() => {
    const kept = heldComment(file);
    if (kept && listed.some((annotation) => annotation.id === kept.annotation.id)) heldCommentLanded(file, kept.annotation.id);
  }, [file, listed]);
  // Mounted again with a comment still on its way: its status, once the outbox is known.
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || readOnly || (scoped && !entries)) return;
    resumed.current = true;
    const kept = heldComment(file);
    if (!kept?.key || listed.some((annotation) => annotation.id === kept.annotation.id)) return;
    const entry = entries?.get(kept.key);
    // Refused there (the thread says so): the words stay, a press again is a new write of it. Taken there: the same
    // write again answers what that computer kept, and it is listed.
    if (entry && !outboxPending(entry) && entry.state !== 'delivered') return heldCommentRefused(file, kept.annotation.id);
    void live.current.send(kept.annotation, { key: kept.key, file, row: kept.row }).then((ok) => {
      if (ok && sameRow(live.current.now(), kept.row)) live.current.clear();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, file, readOnly, scoped]);
  /** What a press sends: the row's waiting comment again (its id; its very write when the words are the same), else a new one. */
  const write = (annotation: Annotation, row: HeldRow): { annotation: Annotation; save: RowSave } => {
    const kept = heldComment(file);
    if (!kept) return { annotation, save: { key: newKey(), file, row } };
    if (kept.key && sameRow(row, kept.row)) return { annotation: kept.annotation, save: { key: kept.key, file, row: kept.row } };
    return { annotation: { ...annotation, id: kept.annotation.id }, save: { key: newKey(), file, row } };
  };
  /** Refused, then emptied by hand: nothing waits any more. Refused, then changed: what waits is the box's words. */
  const typed = (row: HeldRow) => {
    const kept = heldComment(file);
    if (!kept || kept.key !== null) return;
    if (row.text.trim() === '' && row.markup === null && row.files.length === 0) dropHeldComment(file, kept.annotation.id);
    else if (!sameRow(row, kept.row)) keepHeldComment({ ...kept, row });
  };
  return { write, typed };
}
