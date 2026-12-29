/**
 * What a list row's hover actions can do beyond Mark read, Mark unread, Send now and Unarchive (the row's own
 * props): Done or Not done, and Snooze's times. The list's row menu (RowMenu.tsx `ThreadRowMenu`) gives them, so the hover
 * buttons offer exactly what the menu offers for that row and act as its items do (the same write, the same toast and
 * Undo, focus following a row that leaves). One object for the whole list, the same for its life: a row reads it only
 * when its buttons mount (on hover or focus), so the rows are never drawn again for it.
 */
import { createContext } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { DoneAction } from '../doneMenu';

export interface RowActs {
  /** The menu's Done or Not done, and whether it offers Snooze, for this row now. */
  offers: (row: InboxListRow) => { done: DoneAction | null; snooze: boolean };
  done: (row: InboxListRow, action: DoneAction) => void;
  /** The row's menu, opened at its Snooze times under `from` (H's menu): nothing is snoozed until a time is picked. */
  snooze: (row: InboxListRow, from: HTMLElement) => void;
}

export const RowActsContext = createContext<RowActs | null>(null);
