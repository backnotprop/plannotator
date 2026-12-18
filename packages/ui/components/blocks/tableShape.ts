/**
 * How a markdown table is drawn on a phone, decided from its shape (markdown says nothing about what kind of
 * table it is), the rule the owner approved on 2026-12-08 ("mobile-tables", candidate E):
 *
 * - it fits the column: the grid, exactly as everywhere else;
 * - it does not fit and a column holds sentences: blocks, one per row (the first cell its title, every other
 *   cell on a line under it as "Header: value"), nothing scrolls sideways;
 * - it does not fit otherwise (numbers, short cells): the grid scrolls sideways with its first column pinned,
 *   a shadow at the edge that has more, numbers right-aligned in tabular figures, the header kept in view on a
 *   long table, and "Open table" under it.
 *
 * The same rule holds on a tablet (below 1024 px, TABLE_QUERY in useTableView.ts). At 1024 px and wider a table is
 * always the grid: a wide window draws exactly what it drew before.
 */

export type TableView = 'grid' | 'blocks' | 'scroll';

/** A column reads as sentences when its cells average this many visible characters or more (about four words)… */
export const SENTENCE_MEAN_CHARS = 28;
/** …or when any one of its cells is this long (past a line of a phone's column at 14 px). */
export const SENTENCE_MAX_CHARS = 60;
/**
 * A sentence column narrower than this many em (about 24 characters a line) counts as not fitting: a grid can
 * "fit" a phone only by standing its sentences two or three words a line, which is the case blocks are for.
 */
export const SENTENCE_MIN_EM = 15;
/** A column is numbers (right-aligned, tabular figures) when at least this share of its filled cells is a number. */
export const NUMERIC_SHARE = 0.6;
/** Past this many body rows a scrolled table keeps its header in view. */
export const LONG_ROWS = 12;
/** In the scrolled grid a first column longer than this wraps (at 8–10 em) instead of standing on one line. */
export const FIRST_COLUMN_WRAP_CHARS = 14;
/** Rounding slack, in px, when comparing what the table needs with the width it has. */
export const FIT_TOLERANCE_PX = 1;

export interface TableShape {
  columns: number;
  rows: number;
  /** Columns whose cells read as sentences. */
  sentenceColumns: number[];
  /** Columns (never the first: it names the row) whose cells are numbers. */
  numericColumns: number[];
  /** The longest cell of each column, in visible characters. */
  colMax: number[];
}

/** The words a cell shows, roughly: links and pictures keep their text, marks, code ticks and tags drop. */
export function visibleText(cell: string): string {
  return cell
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/<[^>]+>/g, '')
    .trim();
}

const NUMBER = /^[~≈<>≤≥±+\-−]?\s*[$€£]?\s*\d[\d,.\s]*\s*(%|ms|s|m|h|x|×|k|kb|mb|gb|tb|px|rpm|req\/s|\/s)?\s*$/i;
const EMPTY = /^(|—|–|-|n\/a)$/i;

export function tableShape(headers: string[], rows: string[][]): TableShape {
  const columns = headers.length;
  const colMax = new Array<number>(columns).fill(0);
  const sum = new Array<number>(columns).fill(0);
  const filled = new Array<number>(columns).fill(0);
  const numbers = new Array<number>(columns).fill(0);
  for (const row of rows) {
    for (let j = 0; j < columns; j++) {
      const text = visibleText(row[j] ?? '');
      const n = [...text].length;
      colMax[j] = Math.max(colMax[j]!, n);
      if (EMPTY.test(text)) continue;
      sum[j]! += n;
      filled[j]! += 1;
      if (NUMBER.test(text)) numbers[j]! += 1;
    }
  }
  const sentenceColumns: number[] = [];
  const numericColumns: number[] = [];
  for (let j = 0; j < columns; j++) {
    const mean = filled[j] ? sum[j]! / filled[j]! : 0;
    if (mean >= SENTENCE_MEAN_CHARS || colMax[j]! >= SENTENCE_MAX_CHARS) sentenceColumns.push(j);
    else if (j > 0 && filled[j]! > 0 && numbers[j]! / filled[j]! >= NUMERIC_SHARE) numericColumns.push(j);
  }
  return { columns, rows: rows.length, sentenceColumns, numericColumns, colMax };
}

/**
 * The width the grid needs, in px: its narrowest width (every column at its longest word), plus what each
 * sentence column lacks of SENTENCE_MIN_EM there.
 */
export function tableNeed(minContentPx: number, sentenceColumnPx: number[], emPx: number): number {
  let need = minContentPx;
  for (const w of sentenceColumnPx) need += Math.max(0, SENTENCE_MIN_EM * emPx - w);
  return need;
}

/**
 * A table drawn as blocks or scrolled goes back to the grid only when the grid fits with this much to spare: the
 * switch itself changes the page's height, so a classic scrollbar can come or go and move the column's width by
 * about 15 px, which would land the next decision on the other side, again and again.
 */
export const BACK_TO_GRID_MARGIN_PX = 24;

/** The view for a table below 1024 px that needs `needPx` in a column `widthPx` wide, drawn as `current` now. */
export function chooseTableView(needPx: number, widthPx: number, shape: TableShape, current: TableView = 'grid'): TableView {
  const room = current === 'grid' ? widthPx + FIT_TOLERANCE_PX : widthPx - BACK_TO_GRID_MARGIN_PX;
  if (needPx <= room) return 'grid';
  return shape.sentenceColumns.length > 0 ? 'blocks' : 'scroll';
}
