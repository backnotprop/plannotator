/**
 * The Board's Select mode, pure: a set of card ids (never titles or positions), what a column's "select all" shows,
 * a Shift-click range, and which columns a Move can offer. The page's state and the server call are in
 * `useBoardSelect.tsx`; this file holds no React and no routes.
 */
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import type { BoardLane } from '../model';

export type SelectionState = 'none' | 'some' | 'all';

/** The set with `id` in it (on) or out of it (off); the same set when nothing changes. */
export function toggleId(selected: ReadonlySet<string>, id: string, on = !selected.has(id)): ReadonlySet<string> {
  if (selected.has(id) === on) return selected;
  const next = new Set(selected);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/** Every id of `ids` in (on) or out of (off) the set. */
export function toggleMany(selected: ReadonlySet<string>, ids: readonly string[], on: boolean): ReadonlySet<string> {
  const next = new Set(selected);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** What a column's checkbox shows: none, some (indeterminate) or all of the cards it draws are selected. */
export function columnState(selected: ReadonlySet<string>, ids: readonly string[]): SelectionState {
  if (ids.length === 0) return 'none';
  const count = ids.filter((id) => selected.has(id)).length;
  return count === 0 ? 'none' : count === ids.length ? 'all' : 'some';
}

/** The selected ids that are still drawn, in the order the Board draws them. A filter or a move elsewhere takes a card out of the count. */
export function visibleSelection(selected: ReadonlySet<string>, drawn: readonly string[]): string[] {
  return drawn.filter((id) => selected.has(id));
}

/** Shift-click: the cards between the anchor and `id` in one column's order, both ends included; just `id` when the anchor is not in it. */
export function rangeIds(column: readonly string[], anchor: string | null, id: string): string[] {
  const to = column.indexOf(id);
  const from = anchor === null ? -1 : column.indexOf(anchor);
  if (to < 0) return [];
  if (from < 0) return [id];
  return column.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export interface Destination {
  lane: BoardLane;
  /** Selected cards that would move there. */
  moving: number;
  /** Selected cards already there. */
  already: number;
  /** Nothing would move: every selected card is already in it. */
  disabled: boolean;
}

/** The Board's own columns as destinations for these cards: how many would move and how many are already there. */
export function destinations(lanes: readonly BoardLane[], cards: readonly InboxCardWire[], laneOf: (card: InboxCardWire) => string): Destination[] {
  return lanes.map((lane) => {
    const already = cards.filter((card) => laneOf(card) === lane.id).length;
    return { lane, moving: cards.length - already, already, disabled: cards.length - already === 0 };
  });
}

/** The one line said after a move: "3 cards moved to Staging." */
export function movedLine(count: number, laneLabel: string): string {
  return `${count === 1 ? '1 card' : `${count} cards`} moved to ${laneLabel}.`;
}
