/**
 * A file's own comment row and its comments on their way to another computer (heldComments.ts). Identity follows
 * what is sent: a press whose row holds exactly what a held comment sent is that write again (the same body and
 * idempotency key, which the outbox answers with the entry it made, queuing nothing), so the other computer never
 * gets it twice. A press that differs in any way is a new comment (a new id and key), as without a link: a held
 * comment is never replaced by another. Nothing is ever sent that the person did not press.
 */
import { useEffect, useRef } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { InboxApiError, InboxHeldError } from './api';
import type { HeldThen } from './components/heldWrite';
import { boxHolds, heldComments, holds, keepHeldComment, onHeldCommentLanded, rowAfter, sameRow, settleHeldComment, type HeldComment, type HeldRow } from './heldComments';

/** What a row's press hands the pane's save beside its comment: the write's key, the file, what the row held. */
export type RowSave = { key: string; file: string; row: HeldRow };

export const newKey = (): string => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

/** The outbox's own answer that the write under this key ended unsent. */
const endedThere = (cause: unknown) => cause instanceof InboxApiError && (cause.outboxState === 'refused' || cause.code === 'not_delivered' || cause.code === 'outbox_cancelled');
/** Pressed again and not answered: the write held before still waits there. */
export const stillHeld = (save: RowSave | undefined, cause: unknown) => !!save && !endedThere(cause) && heldComments(save.file).some((one) => one.key === save.key);

/**
 * The pane's save, after its write failed (`cause`). Held: remembered, and the follow-up (listed once it lands,
 * forgotten once refused) is returned for `useHeldWrite.say`. Forgotten only on the outbox's own answer that the write
 * under this key ended unsent: its replayed refusal (`X-Plannotator-Outbox: refused`, inbox-machines.ts outboxAnswer)
 * or a replayed entry that ended otherwise (api.ts post: `not_delivered`, `outbox_cancelled`). Anything else (no
 * answer, a 5xx, this Inbox's own refusal before the outbox: the page out of date, not linked) says nothing of the
 * write still waiting there, so it stays remembered.
 * `refused`: takes a held comment refused later (unsavedComments.ts); without it the words stay in their box.
 */
export function rowWrote(save: RowSave | undefined, annotation: Annotation, cause: unknown, listed: (record: InboxAnnotationRecord) => void, refused?: (answer: unknown) => void): HeldThen | undefined {
  if (!save) return undefined;
  if (!(cause instanceof InboxHeldError)) {
    if (endedThere(cause)) settleHeldComment(save.file, save.key, false);
    return undefined;
  }
  keepHeldComment(save.file, { annotation, key: save.key, row: save.row, at: Date.now(), boxed: true });
  return {
    delivered: (answer) => {
      const record = answer && typeof answer === 'object' ? (answer as { annotation?: InboxAnnotationRecord }).annotation : undefined;
      if (record && typeof record === 'object' && record.id === annotation.id) listed(record);
      settleHeldComment(save.file, save.key, true);
    },
    lost: (answer) => {
      if (!heldComments(save.file).some((one) => one.key === save.key)) return;
      settleHeldComment(save.file, save.key, refused !== undefined);
      refused?.(answer);
    },
  };
}

/**
 * What a row starts with: its kept draft (the file closed and opened again), else the held comment the box still
 * held (a reload). Words of a comment listed meanwhile are spent.
 */
export function heldRowStart<D extends Pick<HeldRow, 'text' | 'markup' | 'time' | 'end' | 'mark'> & { files?: HeldRow['files'] }>(file: string, waiting: D | null, listed: readonly Annotation[]): D | HeldRow | null {
  const held = heldComments(file).filter((one) => one.row.on === undefined);
  const isListed = (one: HeldComment) => listed.some((annotation) => annotation.id === one.annotation.id);
  if (waiting) return held.filter(isListed).reduce<D | null>((row, one) => (row ? rowAfter(row, one.row) : null), waiting);
  return held.filter((one) => one.boxed && !isListed(one)).pop()?.row ?? null;
}

/** For the row: `now` reads the box as it is; `clear` empties it of what was sent (a held comment landed while the box held it). */
export function useHeldRow(file: string, listed: readonly Annotation[], now: () => HeldRow, clear: (sent: HeldRow) => void) {
  const live = useRef({ now, clear });
  live.current = { now, clear };
  useEffect(() => onHeldCommentLanded((at, landed) => {
    if (at === file && holds(live.current.now(), landed.row)) live.current.clear(landed.row);
  }), [file]);
  // Listed (its landing read in another way: the file opened again, a reload): it waits no more.
  useEffect(() => {
    for (const one of heldComments(file)) if (one.row.on === undefined && listed.some((annotation) => annotation.id === one.annotation.id)) settleHeldComment(file, one.key, true);
  }, [file, listed]);
  const heldAs = (row: HeldRow) => heldComments(file).find((one) => sameRow(row, one.row));
  /** What a press sends: exactly what a held comment sent is that write again; anything else a new comment. */
  const write = (annotation: Annotation, row: HeldRow): { annotation: Annotation; save: RowSave } => {
    const same = heldAs(row);
    return same ? { annotation: same.annotation, save: { key: same.key, file, row: same.row } } : { annotation, save: { key: newKey(), file, row } };
  };
  /** Whether a press of `row` is a held comment's write again (it sends that comment as it was). */
  const replays = (row: HeldRow) => heldAs(row) !== undefined;
  return { write, replays, typed: (row: HeldRow) => boxHolds(file, row) };
}
