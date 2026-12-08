/**
 * Sheet anchors: a comment on a cell or a range of a spreadsheet (`.xlsx`,
 * `.xlsm`), the pure, browser-safe half (the grid that draws the sheet and
 * restores the anchor lives in `@plannotator/ui/components/sheet`).
 *
 * A comment on cells is stored as ONE additive field on the annotation,
 * `sheetAnchor`, beside `blockId: "sheet"` and offsets 0:
 *
 *   { v: 1, sheet: "Revenue", range: "C7", fingerprint: "1,350,000",
 *     headers: { row: "EMEA", col: "Q3" }, formula: "=SUM(C2:C6)" }
 *
 * The range is A1 notation, upper case, without `$`, the top-left corner
 * first, a single cell written once ("C7", never "C7:C7"), inside Excel's
 * grid (XFD1048576). The fingerprint is the text the top-left cell showed
 * when the comment was written (at most 200 characters): the comment
 * restores only on a sheet of that name where the range is still inside the
 * sheet and the top-left cell still shows that text. Anything else (a renamed
 * sheet, inserted rows that moved the value, an edited cell) leaves the
 * comment unanchored but listed, the standing rule for every anchor.
 *
 * Same contract as `diagram-anchor.ts`: `parseSheetAnchor` is the one
 * fail-closed validator every ingest (external-annotation POST and PATCH, the
 * feedback archive, the export, the grid) runs.
 */

/** Excel's last row (1048576) and last column (XFD). */
export const SHEET_MAX_ROW = 1_048_576;
export const SHEET_MAX_COL = 16_384;
/** The longest fingerprint (the top-left cell's text) an anchor keeps. */
export const SHEET_FINGERPRINT_MAX = 200;
/** The longest formula an anchor keeps. */
export const SHEET_FORMULA_MAX = 500;
/** The longest row or column header an anchor keeps. */
export const SHEET_HEADER_MAX = 200;
/** The longest sheet name an anchor keeps (Excel allows 31; other writers more). */
export const SHEET_NAME_MAX = 255;
/** The longest `originalText` a sheet comment carries. */
export const SHEET_ORIGINAL_TEXT_MAX = 200;
/** The `blockId` every sheet comment carries. */
export const SHEET_BLOCK_ID = 'sheet';

export interface SheetAnchor {
  readonly v: 1;
  /** The sheet's name, as its tab shows it. */
  readonly sheet: string;
  /** "C7" or "B4:D9": upper case, no `$`, top-left first. */
  readonly range: string;
  /** The text the top-left cell showed, at most 200 characters. */
  readonly fingerprint: string;
  /** The row's and the column's label at write time, for the reader. */
  readonly headers?: { readonly row?: string; readonly col?: string };
  /** The top-left cell's formula, as `=SUM(C2:C6)`. */
  readonly formula?: string;
}

/** A range's corners, 1-based and inclusive. */
export interface SheetRange {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export const SHEET_ANCHOR_EXPECTATION =
  'expected { v: 1, sheet, range ("C7" or "B4:D9", inside XFD1048576), fingerprint (the top-left cell\'s text, at most 200 characters), headers?: { row?, col? } (at most 200 characters each), formula? (at most 500 characters) }';

/** The column's letters: 1 is A, 27 is AA, 16384 is XFD. */
export function columnLetters(col: number): string {
  let n = col;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function columnNumber(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n;
}

const CELL = /^\$?([A-Z]{1,3})\$?([1-9][0-9]{0,6})$/u;

function parseCell(ref: string): { row: number; col: number } | null {
  const m = CELL.exec(ref);
  if (m === null) return null;
  const col = columnNumber(m[1]!);
  const row = Number(m[2]);
  if (col < 1 || col > SHEET_MAX_COL || row < 1 || row > SHEET_MAX_ROW) return null;
  return { row, col };
}

/** One cell's A1 name. */
export function cellName(row: number, col: number): string {
  return `${columnLetters(col)}${row}`;
}

/** The range's A1 form: one cell written once, else top-left and bottom-right. */
export function formatRange(range: SheetRange): string {
  const first = cellName(range.top, range.left);
  return range.top === range.bottom && range.left === range.right ? first : `${first}:${cellName(range.bottom, range.right)}`;
}

/**
 * The canonical form of an A1 cell or range ("c7" → "C7", "$D$9:B4" →
 * "B4:D9", "C7:C7" → "C7"), or null when it is not one inside XFD1048576.
 * Whole rows or columns ("A:A", "3:3") are not cell ranges and are null.
 */
export function normalizeRange(input: unknown): string | null {
  const bounds = rangeBounds(input);
  return bounds === null ? null : formatRange(bounds);
}

/** The corners of an A1 cell or range (any case, `$` allowed), or null. */
export function rangeBounds(input: unknown): SheetRange | null {
  if (typeof input !== 'string') return null;
  const text = input.trim().toUpperCase();
  if (text === '' || text.length > 21) return null;
  const parts = text.split(':');
  if (parts.length > 2) return null;
  const a = parseCell(parts[0]!);
  const b = parts.length === 2 ? parseCell(parts[1]!) : a;
  if (a === null || b === null) return null;
  return {
    top: Math.min(a.row, b.row),
    left: Math.min(a.col, b.col),
    bottom: Math.max(a.row, b.row),
    right: Math.max(a.col, b.col),
  };
}

function boundedText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length <= max ? value : null;
}

/**
 * Read an anchor fail-closed: anything foreign, partial, unversioned or past a
 * cap is null, never a throw and never cut (a cut fingerprint would never
 * match again). The range is stored in its canonical form; unknown keys are
 * dropped.
 */
export function parseSheetAnchor(value: unknown): SheetAnchor | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw['v'] !== 1) return null;
  const sheet = boundedText(raw['sheet'], SHEET_NAME_MAX);
  if (sheet === null || sheet.trim() === '') return null;
  const range = normalizeRange(raw['range']);
  if (range === null) return null;
  const fingerprint = boundedText(raw['fingerprint'], SHEET_FINGERPRINT_MAX);
  if (fingerprint === null) return null;
  let headers: { row?: string; col?: string } | undefined;
  if (raw['headers'] !== undefined) {
    const h = raw['headers'];
    if (typeof h !== 'object' || h === null || Array.isArray(h)) return null;
    const hr = h as Record<string, unknown>;
    const row = hr['row'] === undefined ? undefined : boundedText(hr['row'], SHEET_HEADER_MAX);
    const col = hr['col'] === undefined ? undefined : boundedText(hr['col'], SHEET_HEADER_MAX);
    if (row === null || col === null) return null;
    if ((row !== undefined && row !== '') || (col !== undefined && col !== '')) {
      headers = { ...(row ? { row } : {}), ...(col ? { col } : {}) };
    }
  }
  let formula: string | undefined;
  if (raw['formula'] !== undefined) {
    const f = boundedText(raw['formula'], SHEET_FORMULA_MAX);
    if (f === null) return null;
    if (f !== '') formula = f;
  }
  return {
    v: 1,
    sheet,
    range,
    fingerprint,
    ...(headers !== undefined ? { headers } : {}),
    ...(formula !== undefined ? { formula } : {}),
  };
}

/** A sheet name as Excel writes it in a reference: bare when it is a plain word, else quoted with `'` doubled. */
export function quoteSheetName(sheet: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/u.test(sheet) && rangeBounds(sheet) === null ? sheet : `'${sheet.replace(/'/g, "''")}'`;
}

/** `Revenue!C7`, `'Q1 Data'!B4:D9`. */
export function sheetRef(sheet: string, range: string): string {
  return `${quoteSheetName(sheet)}!${range}`;
}

/** Text cut to `max` characters, the cut marked with "…". */
export function cutSheetText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** The fingerprint of a cell's text: its first 200 characters. */
export function sheetFingerprint(text: string): string {
  return text.slice(0, SHEET_FINGERPRINT_MAX);
}

/**
 * A sheet comment's `originalText`: `Revenue!C7 = 1,350,000`, or for a range
 * its cells' texts joined with ", ", the whole cut to 200 characters.
 */
export function sheetOriginalText(sheet: string, range: string, values: readonly string[]): string {
  const shown = values.filter((v) => v !== '').join(', ');
  const ref = sheetRef(sheet, range);
  return cutSheetText(shown === '' ? ref : `${ref} = ${shown}`, SHEET_ORIGINAL_TEXT_MAX);
}

/** A formula as a person reads it: with its leading `=`. */
export function formulaText(formula: string): string {
  return formula.startsWith('=') ? formula : `=${formula}`;
}

/**
 * The one-line location an export prints under a sheet comment:
 * `Sheet Revenue, cell C7 (row "EMEA", column "Q3"), formula =SUM(C2:C6)`.
 * A range says `cells`; absent headers and formula print nothing.
 */
export function sheetAnchorLocationLine(anchor: SheetAnchor): string {
  const single = !anchor.range.includes(':');
  let line = `Sheet ${anchor.sheet}, ${single ? 'cell' : 'cells'} ${anchor.range}`;
  const labels: string[] = [];
  if (anchor.headers?.row) labels.push(`row "${anchor.headers.row}"`);
  if (anchor.headers?.col) labels.push(`column "${anchor.headers.col}"`);
  if (labels.length > 0) line += ` (${labels.join(', ')})`;
  if (anchor.formula) line += `, formula ${formulaText(anchor.formula)}`;
  return line;
}

/** What restore needs of one sheet: its name, its extent and a cell's shown text. */
export interface SheetAnchorTarget {
  readonly name: string;
  /** The last row and column that hold anything (cells or merges). */
  readonly rows: number;
  readonly cols: number;
  /** The text the cell at (row, col), 1-based, shows; '' when empty. */
  text(row: number, col: number): string;
}

/**
 * Whether the anchor lands on this workbook: a sheet with its name exists,
 * the range is inside that sheet, and the top-left cell shows the
 * fingerprint. Otherwise the comment is unanchored.
 */
export function sheetAnchorRestores(anchor: SheetAnchor, sheets: readonly SheetAnchorTarget[]): boolean {
  const sheet = sheets.find((s) => s.name === anchor.sheet);
  if (sheet === undefined) return false;
  const bounds = rangeBounds(anchor.range);
  if (bounds === null || bounds.bottom > sheet.rows || bounds.right > sheet.cols) return false;
  return sheetFingerprint(sheet.text(bounds.top, bounds.left)) === anchor.fingerprint;
}
