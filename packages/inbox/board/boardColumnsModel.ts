/**
 * The Board's columns in the window (core/inbox-board-columns.ts has the model): which column a card shows in, and the
 * editor's changes, pure. A Board that never changed its columns reads the five defaults, so every surface draws as
 * it did before columns could change.
 */
import {
  INBOX_BOARD_COLUMN_STATES,
  INBOX_BOARD_STATE_COLOURS,
  defaultInboxBoardColumns,
  inboxBoardColumnIsLast,
  inboxBoardLaneOf,
  type InboxBoardColumn,
  type InboxBoardColumnColour,
  type InboxBoardColumnState,
  type InboxBoardColumnsWire,
  type InboxCardWire,
} from '@plannotator/core/inbox-types';

export interface BoardColumnsLayout {
  /** The person's columns, in their order. */
  columns: readonly InboxBoardColumn[];
  /** The column a card shows in; null for a card off the lanes (Cancelled). */
  laneOf: (card: Pick<InboxCardWire, 'id' | 'column' | 'moved_at'>) => InboxBoardColumn | null;
}

/** The layout of a read (`board_columns`); absent (an older Inbox) or none: the five defaults. */
export function boardColumnsLayout(wire: Pick<InboxBoardColumnsWire, 'columns' | 'placed'> | null | undefined): BoardColumnsLayout {
  const columns = wire?.columns?.length ? wire.columns : defaultInboxBoardColumns();
  const placed = wire?.placed ?? null;
  return { columns, laneOf: (card) => inboxBoardLaneOf(card, columns, placed) };
}

export const DEFAULT_BOARD_LAYOUT: BoardColumnsLayout = boardColumnsLayout(null);

/** The newer of a write's answer and a read: a read that started before a write never puts the old columns back. */
export function newerColumns(a: InboxBoardColumnsWire | null | undefined, b: InboxBoardColumnsWire | null | undefined): InboxBoardColumnsWire | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return b.rev > a.rev ? b : a;
}

/** Whether a column is the first, in order, that counts as its state: where a card of that state lands. */
export function isFirstOfState(columns: readonly InboxBoardColumn[], id: string): boolean {
  const column = columns.find((c) => c.id === id);
  return !!column && columns.find((c) => c.counts_as === column.counts_as)?.id === id;
}

/** Why a column cannot be deleted or count as another, in one plain line; null when it can. */
export function lastOfStateReason(columns: readonly InboxBoardColumn[], id: string, stateLabel: string): string | null {
  return inboxBoardColumnIsLast(columns, id) ? `The only column that counts as ${stateLabel}.` : null;
}

const newId = () => `col_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** The editor's changes: each answers the next list (the same list when the change is not allowed). */
export const columnEdits = {
  rename: (columns: readonly InboxBoardColumn[], id: string, name: string) => columns.map((c) => (c.id === id ? { ...c, name } : c)),
  recolour: (columns: readonly InboxBoardColumn[], id: string, color: InboxBoardColumnColour) => columns.map((c) => (c.id === id ? { ...c, color } : c)),
  /**
   * `follow`: the person has not picked this column's colour, so while it is its state's own it follows the new
   * state's (a new column pointed at In review turns amber); a colour they picked stays.
   */
  countsAs: (columns: readonly InboxBoardColumn[], id: string, state: InboxBoardColumnState, follow = false) =>
    inboxBoardColumnIsLast(columns, id)
      ? [...columns]
      : columns.map((c) =>
          c.id === id ? { ...c, counts_as: state, color: follow && c.color === INBOX_BOARD_STATE_COLOURS[c.counts_as] ? INBOX_BOARD_STATE_COLOURS[state] : c.color } : c,
        ),
  move: (columns: readonly InboxBoardColumn[], id: string, by: -1 | 1) => {
    const at = columns.findIndex((c) => c.id === id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= columns.length) return [...columns];
    const next = [...columns];
    [next[at], next[to]] = [next[to]!, next[at]!];
    return next;
  },
  remove: (columns: readonly InboxBoardColumn[], id: string) => (inboxBoardColumnIsLast(columns, id) ? [...columns] : columns.filter((c) => c.id !== id)),
  /** A new column at the end: "New column", counting as In progress, in its colour. */
  add: (columns: readonly InboxBoardColumn[]): InboxBoardColumn[] => [...columns, { id: newId(), name: 'New column', color: INBOX_BOARD_STATE_COLOURS.in_progress, counts_as: 'in_progress' }],
};

export { INBOX_BOARD_COLUMN_STATES };
