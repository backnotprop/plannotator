/**
 * The keys of compose's panels (approval `.product/approved/new-message-launcher-v3/`, V3 · Panel): the where panel
 * (projects) and the who panel (agents) turn the dialog body into columns, and one walk moves through them. No new key:
 * ↓ ↑ within a column (wrapping, as the To and folder menus always did), → ← into the column beside it (the menus'
 * side-list key), Enter picks, Escape closes.
 *
 * Pure, so the walk is tested without a DOM (`panelKeys.test.ts`).
 */

/** One column the keys walk: its rows' keys in order, the row To names now (where → lands), and rows never picked. */
export interface PanelColumn {
  id: string;
  keys: readonly string[];
  /** The column's current choice: → or ← into this column lands here first. */
  current?: string | null;
  /** A row that is shown but never picked (a drive that isn't plugged in, an agent that can't start there). */
  skip?: (key: string) => boolean;
}

/** Where the keys are: a column and one of its rows (null: none highlighted yet). */
export interface PanelCursor {
  col: string;
  key: string | null;
}

export type PanelArrow = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

const pickableIn = (column: PanelColumn) => column.keys.filter((key) => !column.skip?.(key));

/** The cursor after one arrow. A column with nothing to pick is stepped over; nothing to go to keeps the cursor. */
export function panelMove(columns: readonly PanelColumn[], cursor: PanelCursor, arrow: PanelArrow): PanelCursor {
  const at = Math.max(0, columns.findIndex((column) => column.id === cursor.col));
  const column = columns[at];
  if (!column) return cursor;
  if (arrow === 'ArrowDown' || arrow === 'ArrowUp') {
    const keys = column.keys;
    if (keys.length === 0 || pickableIn(column).length === 0) return cursor;
    const step = arrow === 'ArrowDown' ? 1 : -1;
    const from = cursor.key === null ? -1 : keys.indexOf(cursor.key);
    // Nothing highlighted yet: ↓ lands on the first row, ↑ on the last.
    let next = from < 0 ? (step > 0 ? -1 : keys.length) : from;
    for (let n = 0; n < keys.length; n++) {
      next = (next + step + keys.length) % keys.length;
      if (!column.skip?.(keys[next]!)) break;
    }
    return { col: column.id, key: keys[next]! };
  }
  const step = arrow === 'ArrowRight' ? 1 : -1;
  for (let i = at + step; i >= 0 && i < columns.length; i += step) {
    const side = columns[i]!;
    const keys = pickableIn(side);
    if (keys.length === 0) continue;
    // The column's current choice, else the row level with the one left, else its first.
    const level = cursor.key === null ? -1 : column.keys.indexOf(cursor.key);
    const key = side.current && keys.includes(side.current) ? side.current : (keys[Math.min(Math.max(level, 0), keys.length - 1)] ?? keys[0]!);
    return { col: side.id, key };
  }
  return cursor;
}

/** The cursor kept on a row that is still there; else the column's current, else its first pickable row, else none. */
export function panelSettle(columns: readonly PanelColumn[], cursor: PanelCursor): PanelCursor {
  const column = columns.find((c) => c.id === cursor.col) ?? columns.find((c) => pickableIn(c).length > 0) ?? columns[0];
  if (!column) return cursor;
  if (cursor.col === column.id && cursor.key !== null && column.keys.includes(cursor.key) && !column.skip?.(cursor.key)) return cursor;
  const keys = pickableIn(column);
  const key = column.current && keys.includes(column.current) ? column.current : (keys[0] ?? null);
  return { col: column.id, key };
}

/**
 * Whether ← or → in the filter moves between columns: always while the filter is empty; with words in it, only from
 * the caret's end that way (→ at the end, ← at the start), so the arrows still move the caret inside the words.
 */
export function arrowLeavesFilter(arrow: 'ArrowLeft' | 'ArrowRight', input: { value: string; selectionStart: number | null; selectionEnd: number | null }): boolean {
  if (input.value === '') return true;
  if (input.selectionStart !== input.selectionEnd) return false;
  return arrow === 'ArrowRight' ? input.selectionEnd === input.value.length : input.selectionStart === 0;
}
