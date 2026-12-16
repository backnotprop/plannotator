/**
 * The Board's columns as the person names them (owner's pick, 2026-12-09: "Full: rename, add, delete, reorder and
 * colour columns; each one 'counts as' one of the five states, which is all agents ever see"; the "counts as" idea
 * from contributor PR #4342, rebuilt).
 *
 * A card's state stays the store's `column` (Backlog, Todo, In progress, In review, Done, and Cancelled off the
 * lanes): agents, tools, the wire and every word an agent reads know only those. A Board column is the window's:
 * a name, a colour from a small fixed palette and the state it counts as. Several columns may count as one state;
 * every state keeps at least one. Kept per Inbox, outside the event log (`inbox/board-columns.json`,
 * shared/inbox/board-columns.ts); a Board that never changed them has none on disk and shows the five defaults.
 *
 * Where a card shows (`inboxBoardLaneOf`): in the column the person last put it in, while that placement still holds
 * (the column is still there, still counts as the card's state, and the card has not moved since: the placement
 * keeps the card's `moved_at`), else in the first column, in the person's order, that counts as its state. So an
 * agent's move, a send, a restore or any other move lands a card in the first column of its state.
 */
import type { InboxCardColumn } from "./inbox-cards";

/** The states a Board column can count as: the lanes' (Cancelled is a page of its own). */
export const INBOX_BOARD_COLUMN_STATES = ["backlog", "todo", "in_progress", "in_review", "done"] as const satisfies readonly InboxCardColumn[];
export type InboxBoardColumnState = (typeof INBOX_BOARD_COLUMN_STATES)[number];

/** The colours a column can take: the status marks' own (grey, blue, amber, green) and red. */
export const INBOX_BOARD_COLUMN_COLOURS = ["grey", "blue", "amber", "green", "red"] as const;
export type InboxBoardColumnColour = (typeof INBOX_BOARD_COLUMN_COLOURS)[number];
export const INBOX_BOARD_COLUMN_COLOUR_LABELS: Readonly<Record<InboxBoardColumnColour, string>> = { grey: "Grey", blue: "Indigo", amber: "Amber", green: "Green", red: "Red" };

export const INBOX_BOARD_COLUMN_NAME_MAX = 40;
export const INBOX_BOARD_COLUMNS_MAX = 20;
/** Placements kept at most (the newest); an older one only lands its card in the first column of its state. */
export const INBOX_BOARD_PLACED_MAX = 5000;

export interface InboxBoardColumn {
  /** `col_…`, or a state's own id for the five defaults. */
  id: string;
  name: string;
  color: InboxBoardColumnColour;
  counts_as: InboxBoardColumnState;
}

/** Where the person last put a card: its column, and the card's `moved_at` then. */
export interface InboxBoardPlace {
  lane: string;
  at: string;
}

/** What the window reads (`board_columns` on the cards model) and every columns write answers. */
export interface InboxBoardColumnsWire {
  /** Counts the writes, so a window keeps the newest of a write's answer and a read. 0: never written. */
  rev: number;
  columns: InboxBoardColumn[];
  placed: Record<string, InboxBoardPlace>;
  /** A newer Plannotator wrote the file: these are the defaults, and this Inbox cannot change them. */
  newer?: true;
}

const DEFAULT_NAMES: Readonly<Record<InboxBoardColumnState, string>> = { backlog: "Backlog", todo: "Todo", in_progress: "In progress", in_review: "In review", done: "Done" };
/** Each state's own colour (its status mark's): a default column's, and a column's until the person picks one. */
export const INBOX_BOARD_STATE_COLOURS: Readonly<Record<InboxBoardColumnState, InboxBoardColumnColour>> = { backlog: "grey", todo: "blue", in_progress: "blue", in_review: "amber", done: "green" };
const DEFAULT_COLOURS = INBOX_BOARD_STATE_COLOURS;

/** The five columns every Board starts with: today's lanes, each its own state. */
export function defaultInboxBoardColumns(): InboxBoardColumn[] {
  return INBOX_BOARD_COLUMN_STATES.map((state) => ({ id: state, name: DEFAULT_NAMES[state], color: DEFAULT_COLOURS[state], counts_as: state }));
}

export const isInboxBoardColumnState = (value: unknown): value is InboxBoardColumnState => typeof value === "string" && (INBOX_BOARD_COLUMN_STATES as readonly string[]).includes(value);
const isColour = (value: unknown): value is InboxBoardColumnColour => typeof value === "string" && (INBOX_BOARD_COLUMN_COLOURS as readonly string[]).includes(value);
const isColumnId = (value: unknown): value is string => typeof value === "string" && (/^col_[A-Za-z0-9]{1,40}$/.test(value) || isInboxBoardColumnState(value));

/** A column's name as kept: spaces folded, trimmed. */
export const inboxBoardColumnName = (name: string): string => name.replace(/\s+/g, " ").trim();

/**
 * The columns a write asks for, checked: a list of 1 to 20, ids unique, names 1 to 40 characters, a palette colour,
 * a state each, and every state counted by at least one. Answers the columns, or why not (one line, plain).
 */
export function inboxBoardColumnsChecked(value: unknown): InboxBoardColumn[] | string {
  if (!Array.isArray(value) || value.length === 0 || value.length > INBOX_BOARD_COLUMNS_MAX) return `columns: a list of 1 to ${INBOX_BOARD_COLUMNS_MAX} columns.`;
  const out: InboxBoardColumn[] = [];
  for (const raw of value) {
    const column = raw as Partial<Record<keyof InboxBoardColumn, unknown>> | null;
    if (!column || typeof column !== "object") return "columns: each column is { id, name, color, counts_as }.";
    if (!isColumnId(column.id) || out.some((c) => c.id === column.id)) return "columns: each column has its own id (col_…, or a state's for a default column).";
    const name = typeof column.name === "string" ? inboxBoardColumnName(column.name) : "";
    if (!name || [...name].length > INBOX_BOARD_COLUMN_NAME_MAX) return `columns: a column's name is 1 to ${INBOX_BOARD_COLUMN_NAME_MAX} characters.`;
    if (!isColour(column.color)) return `columns: a column's color is one of ${INBOX_BOARD_COLUMN_COLOURS.join(", ")}.`;
    if (!isInboxBoardColumnState(column.counts_as)) return `columns: counts_as is one of ${INBOX_BOARD_COLUMN_STATES.join(", ")}.`;
    out.push({ id: column.id, name, color: column.color, counts_as: column.counts_as });
  }
  const missing = INBOX_BOARD_COLUMN_STATES.filter((state) => !out.some((c) => c.counts_as === state));
  if (missing.length > 0) return `columns: every state keeps a column (none counts as ${missing.join(", ")}).`;
  return out;
}

/** Whether a column is the only one that counts as its state: it cannot be deleted or count as another. */
export function inboxBoardColumnIsLast(columns: readonly InboxBoardColumn[], id: string): boolean {
  const column = columns.find((c) => c.id === id);
  return !!column && columns.filter((c) => c.counts_as === column.counts_as).length === 1;
}

/** Whether the columns are the five defaults, as they came. */
export function inboxBoardColumnsAreDefault(columns: readonly InboxBoardColumn[]): boolean {
  const defaults = defaultInboxBoardColumns();
  return columns.length === defaults.length && columns.every((c, i) => JSON.stringify(c) === JSON.stringify(defaults[i]));
}

/**
 * The column a card shows in: the one it was put in while that still holds, else the first that counts as its state.
 * Null for a card off the lanes (Cancelled).
 */
export function inboxBoardLaneOf(
  card: { id: string; column: InboxCardColumn; moved_at: string },
  columns: readonly InboxBoardColumn[],
  placed: Readonly<Record<string, InboxBoardPlace>> | null,
): InboxBoardColumn | null {
  const place = placed?.[card.id];
  if (place && place.at === card.moved_at) {
    const put = columns.find((c) => c.id === place.lane);
    if (put && put.counts_as === card.column) return put;
  }
  return columns.find((c) => c.counts_as === card.column) ?? null;
}
