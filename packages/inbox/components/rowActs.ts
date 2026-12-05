/**
 * What a list row's hover actions can do beyond Mark read, Mark unread, Send now and Unarchive (the row's own
 * props): Archive, and Snooze's times. The list's row menu (RowMenu.tsx `ThreadRowMenu`) gives them, so the hover
 * buttons offer exactly what the menu offers for that row and act as its items do (the same write, the same toast and
 * Undo, focus following a row that leaves). One object for the whole list, the same for its life: a row reads it only
 * when its buttons mount (on hover or focus), so the rows are never drawn again for it.
 */
import { createContext } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';

export interface RowActs {
  /** Whether the row's menu offers Archive and Snooze for this row now. */
  offers: (row: InboxListRow) => { archive: boolean; snooze: boolean };
  /** The menu's Archive on this row. */
  archive: (row: InboxListRow) => void;
  /** The row's menu, opened at its Snooze times under `from` (H's menu): nothing is snoozed until a time is picked. */
  snooze: (row: InboxListRow, from: HTMLElement) => void;
}

export const RowActsContext = createContext<RowActs | null>(null);

/**
 * DRAFT: the three looks offered to the owner (PR "Inbox rows: icon actions on hover"), and today's pill to compare.
 * A: icons on the row's hover fill. B: icons on one floating pill. C: the primary action keeps its words, Archive
 * and Snooze as icons beside it. Picked by `?rowacts=a|b|c|today` when the window loads; the final change keeps one
 * look and drops this switch.
 */
export type RowActsLook = 'a' | 'b' | 'c' | 'today';

function askedLook(): RowActsLook {
  const asked = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('rowacts');
  return asked === 'b' || asked === 'c' || asked === 'today' ? asked : 'a';
}

/** The look this window draws (tests give their own through `RowActsLookContext`). */
export const RowActsLookContext = createContext<RowActsLook>(askedLook());
