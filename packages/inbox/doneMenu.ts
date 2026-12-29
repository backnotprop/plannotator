/** Done and Not done (core inbox-done.ts): which of the two a thread's row, menus and foot offer, in Archive's place. Pure. */
import { inboxRowInDone, type InboxListRow } from '@plannotator/core/inbox-types';
import type { IconName } from './icons';

export type DoneAction = 'done' | 'not-done';

export const DONE_ITEMS: Record<DoneAction, { label: string; icon: IconName }> = {
  done: { label: 'Done', icon: 'checkCircle' },
  'not-done': { label: 'Not done', icon: 'inbox' },
};

/** Null on a thread the person archived. */
export function doneAction(row: InboxListRow): DoneAction | null {
  if (row.resolved_at !== null) return null;
  return inboxRowInDone(row) ? 'not-done' : 'done';
}

/** One action for several rows, as Star has: Not done only when every row that takes one is in Done. */
export function doneActionOf(rows: readonly InboxListRow[]): DoneAction | null {
  const actions = rows.flatMap((row) => doneAction(row) ?? []);
  if (actions.length === 0) return null;
  return actions.includes('done') ? 'done' : 'not-done';
}

export const rowInDone = (row: InboxListRow | null | undefined): boolean => !!row && inboxRowInDone(row);
