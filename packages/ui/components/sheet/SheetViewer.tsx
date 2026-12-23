/**
 * A spreadsheet (`.xlsx`, `.xlsm`) shown as a grid you comment on.
 *
 * The file is read by the host's reader (`utils/sheet.ts`, a worker running
 * `sheetModel.ts`); this component only draws plain data, as React text:
 * each cell's display text (a formula's cached value, never calculated), the
 * formula on hover, a hyperlink's target as text, merged cells, one tab per
 * sheet with hidden sheets marked, and "Contains macros (not run)" in the
 * formula bar.
 * It looks as Excel draws it, from the reader's plain style model: column widths and row heights, hidden rows and
 * columns left out (a thin mark in the headings), frozen panes that stay while the rest scrolls, gridlines unless the
 * sheet turns them off, each cell's font, fill, borders and alignment (Excel's defaults: numbers right, text left),
 * and text that runs over into empty neighbours. Conditional formatting is not evaluated.
 *
 * Only the rows and columns near the view are drawn, in steps of a few rows, so a scroll adds rows and never draws
 * the others again. The headings and the frozen panes are `position: sticky`: the browser moves them with the scroll.
 *
 * Click a cell, or drag over a range, and the shared comment box
 * (`CommentPopover`, as on every other file: `@` mentions, pasted pictures, and
 * words kept when it closes, under `draftScope`) opens beside it; a comment
 * becomes an `Annotation` with `sheetAnchor` (`@plannotator/core/sheet-anchor`),
 * `blockId: "sheet"` and offsets 0. Comments restored on the sheet show a
 * numbered badge on their cells; every comment's verdict goes to
 * `onRestoreReport`, so the host's "Unanchored" chip works as for text.
 *
 * A file that cannot be shown (encrypted, unpacking past the reader's memory
 * limits, too slow to read, unreadable, no reader registered) renders the host's `renderFallback` (its
 * download card).
 */
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import {
  cellName,
  cutSheetText,
  formatRange,
  parseSheetAnchor,
  rangeBounds,
  sheetAnchorRestores,
  sheetFingerprint,
  sheetOriginalText,
  SHEET_BLOCK_ID,
  SHEET_HEADER_MAX,
  type SheetAnchor,
  type SheetAnchorTarget,
  type SheetRange,
} from '@plannotator/core/sheet-anchor';
import { cn } from '../../lib/utils';
import { AnnotationType, type Annotation, type ImageAttachment } from '../../types';
import type { AnnotationRestoreReport } from '../../hooks/useAnnotationHighlighter';
import type { MentionSource } from '../../utils/mentions';
import { hasPrimaryCoarsePointer } from '../../hooks/useViewportEnvironment';
import { loadSheetParser, sheetsOn } from '../../utils/sheet';
import { CommentPopover, restoreCommentDraft } from '../CommentPopover';
import { cellAlign, cellCss, GRID_HEIGHT_MAX, numberFillText, scrollScale, SheetAxis, textCss } from './sheetGrid';
import { cellBlank, cellKey, cellText, readCell } from './sheetCells';
import type { SheetCell, SheetData, SheetFallbackReason, SheetMerge, SheetParseResult, SheetWorkbookModel } from './sheetModel';

export interface SheetViewerProps {
  /** The file's bytes. Never detached: the reader gets a copy. */
  data: ArrayBuffer | Uint8Array;
  /** The document's annotations; the viewer keeps the ones with a `sheetAnchor`. */
  annotations?: readonly Annotation[];
  selectedAnnotationId?: string | null;
  onSelectAnnotation?: (id: string | null) => void;
  /**
   * A comment written on cells. Absent (or `readOnly`): cells select, no comment box opens. A host whose save can fail
   * answers false (or a promise of false), and the words go back in the box.
   */
  onAddAnnotation?: (annotation: Annotation) => void | boolean | Promise<boolean>;
  /** The host's `@` mention source for the comment box (`CommentPopover`'s). */
  mentionSource?: MentionSource;
  /** Pictures may be pasted or attached to a comment. */
  allowImages?: boolean;
  /** What the comment box's unsent words are kept under, one per file: `sheet:<draftScope>:<sheet>!<range>`. */
  draftScope?: string;
  /** The workbook is drawn: a comment the host kept can open on it now (`SheetViewerHandle.reopenComment`). */
  onReady?: () => void;
  /** Every sheet comment as `attempted`, the ones that land on no cell as `unanchored`. */
  onRestoreReport?: (report: AnnotationRestoreReport) => void;
  readOnly?: boolean;
  /** What to show when the file cannot be shown (the host's download card). */
  renderFallback?: (reason: SheetFallbackReason) => ReactNode;
  className?: string;
}

const HEAD_H = 20;
const ROW_HEAD_W = 52;
/** Drawn past each edge of the view, and the steps the drawn window moves in. */
const OVERSCAN_ROWS = 8;
const OVERSCAN_COLS = 2;
const ROW_STEP = 8;
const COL_STEP = 4;
/** Frozen rows or columns that would leave less than this share of the view to scroll are not frozen (a phone). */
const FREEZE_VIEW_MAX = 0.6;
const FALLBACK_VIEW = { width: 960, height: 480 };
/** Excel's look: white paper, light grey gridlines and headings, whatever the app's theme. */
const PAPER = '#FFFFFF';
const GRIDLINE = '1px solid #D4D4D4';
const HEADING_BG = '#F3F3F3';
const HEADING_TEXT = '#595959';
const FREEZE_LINE = '#9E9E9E';
/**
 * A comment's mark and badge: one strong violet in both themes, since the paper is white in both (the theme's
 * primary is a pale lilac in the dark theme, near invisible on white).
 */
const MARK = '#5B3FE0';
const MARK_SOFT = 'rgba(91, 63, 224, 0.07)';
const MARK_SELECTED_FILL = 'rgba(91, 63, 224, 0.14)';
/** The most columns a cell's text runs over into empty neighbours. */
const SPILL_MAX = 32;

const REASON_WORDS: Record<SheetFallbackReason, string> = {
  encrypted: 'The file is encrypted (or an old .xls).',
  'not-a-zip': 'The file is not an Excel workbook.',
  'not-a-workbook': 'The file is not an Excel workbook.',
  'too-big': 'The file unpacks to more than can be read safely.',
  unreadable: 'The file could not be read.',
  timeout: 'Reading the file took too long.',
  'no-reader': 'Spreadsheets are not shown here.',
};

interface IndexedSheet {
  readonly data: SheetData;
  readonly mergeAt: Map<number, SheetMerge>;
  readonly target: SheetAnchorTarget;
  readonly rows: number;
  readonly cols: number;
  readonly rowAxis: SheetAxis;
  readonly colAxis: SheetAxis;
  readonly freezeRows: number;
  readonly freezeCols: number;
}

function indexSheet(data: SheetData): IndexedSheet {
  const mergeAt = new Map<number, SheetMerge>();
  for (const m of data.merges) mergeAt.set(cellKey(m.top, m.left), m);
  const rows = Math.max(data.rows, 1);
  const cols = Math.max(data.cols, 1);
  const layout = data.layout;
  return {
    data,
    mergeAt,
    target: { name: data.name, rows: data.rows, cols: data.cols, text: (r, c) => cellText(data.cells, r, c) },
    rows,
    cols,
    rowAxis: new SheetAxis(rows, layout.rowPx, layout.rowSizes),
    colAxis: new SheetAxis(cols, layout.colPx, layout.colSizes),
    freezeRows: Math.min(layout.freezeRows, rows),
    freezeCols: Math.min(layout.freezeCols, cols),
  };
}

/** The range grown until no merge crosses its edge. */
function coverMerges(range: SheetRange, merges: readonly SheetMerge[]): SheetRange {
  let r = range;
  for (let pass = 0; pass < 8; pass += 1) {
    let grown = false;
    for (const m of merges) {
      const overlaps = m.top <= r.bottom && m.bottom >= r.top && m.left <= r.right && m.right >= r.left;
      const inside = m.top >= r.top && m.bottom <= r.bottom && m.left >= r.left && m.right <= r.right;
      if (overlaps && !inside) {
        r = { top: Math.min(r.top, m.top), left: Math.min(r.left, m.left), bottom: Math.max(r.bottom, m.bottom), right: Math.max(r.right, m.right) };
        grown = true;
      }
    }
    if (!grown) break;
  }
  return r;
}

const NUMERIC = /^[\s\-+(]*[$€£¥]?[\d.,\s]+%?\)?$/u;

/** The label of the row (its first word cell left of `col`) or the column (its first word cell above `row`). */
function headerText(sheet: IndexedSheet, along: 'row' | 'col', row: number, col: number): string | undefined {
  const end = along === 'row' ? col : row;
  for (let i = 1; i < end && i <= 1_000; i += 1) {
    const text = (along === 'row' ? sheet.target.text(row, i) : sheet.target.text(i, col)).trim();
    if (text !== '' && !NUMERIC.test(text)) return cutSheetText(text, SHEET_HEADER_MAX);
  }
  return undefined;
}

/** The anchor and quote of a comment on `range`. */
function anchorFor(sheet: IndexedSheet, range: SheetRange): { anchor: SheetAnchor; originalText: string } {
  const name = sheet.data.name;
  const ref = formatRange(range);
  const values: string[] = [];
  let length = 0;
  for (let r = range.top; r <= range.bottom && length <= 400; r += 1) {
    for (let c = range.left; c <= range.right && length <= 400; c += 1) {
      const text = sheet.target.text(r, c);
      if (text !== '') {
        values.push(text);
        length += text.length + 2;
      }
    }
  }
  const top = readCell(sheet.data.cells, range.top, range.left);
  // A range over several rows or columns also names its last row's and last column's labels (a span).
  const labels = {
    row: headerText(sheet, 'row', range.top, range.left),
    col: headerText(sheet, 'col', range.top, range.left),
    lastRow: range.bottom > range.top ? headerText(sheet, 'row', range.bottom, range.left) : undefined,
    lastCol: range.right > range.left ? headerText(sheet, 'col', range.top, range.right) : undefined,
  };
  const headers = Object.fromEntries(Object.entries(labels).filter(([, text]) => text !== undefined)) as SheetAnchor['headers'];
  const anchor: SheetAnchor = {
    v: 1,
    sheet: name,
    range: ref,
    fingerprint: sheetFingerprint(top?.text ?? ''),
    ...(Object.keys(headers ?? {}).length > 0 ? { headers } : {}),
    ...(top?.formula ? { formula: top.formula } : {}),
  };
  // Copied: a string cut from the sheet's text keeps the whole sheet in memory, and a comment outlives the viewer.
  return JSON.parse(JSON.stringify({ anchor, originalText: sheetOriginalText(name, ref, values) })) as { anchor: SheetAnchor; originalText: string };
}

function newAnnotationId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The rows and columns drawn, and how many of the first ones are frozen in this view. */
interface Drawn {
  readonly sheet: IndexedSheet;
  readonly firstRow: number;
  readonly lastRow: number;
  readonly firstCol: number;
  readonly lastCol: number;
  readonly freezeRows: number;
  readonly freezeCols: number;
  /**
   * A sheet too tall for a browser to size (`GRID_HEIGHT_MAX`) scrolls scaled, and what is drawn is placed from
   * `origin`, never at the sheet's full px (millions), where a browser stops placing boxes (Firefox: about 17.9 million).
   */
  readonly scaled: boolean;
  readonly origin: number;
}

function drawnFor(sheet: IndexedSheet, view: { top: number; left: number; width: number; height: number }): Drawn {
  const { rowAxis, colAxis } = sheet;
  const freezeRows = HEAD_H + rowAxis.start(sheet.freezeRows + 1) > view.height * FREEZE_VIEW_MAX ? 0 : sheet.freezeRows;
  const freezeCols = ROW_HEAD_W + colAxis.start(sheet.freezeCols + 1) > view.width * FREEZE_VIEW_MAX ? 0 : sheet.freezeCols;
  const down = (index: number, step: number) => Math.floor((index - 1) / step) * step + 1;
  const up = (index: number, step: number) => Math.ceil(index / step) * step;
  const firstRow = Math.max(freezeRows + 1, down(Math.max(1, rowAxis.indexAt(view.top) - OVERSCAN_ROWS), ROW_STEP));
  const firstCol = Math.max(freezeCols + 1, down(Math.max(1, colAxis.indexAt(view.left) - OVERSCAN_COLS), COL_STEP));
  const scaled = HEAD_H + rowAxis.total > GRID_HEIGHT_MAX;
  return {
    sheet,
    firstRow,
    lastRow: Math.min(sheet.rows, up(rowAxis.indexAt(view.top + view.height) + OVERSCAN_ROWS, ROW_STEP)),
    firstCol,
    lastCol: Math.min(sheet.cols, up(colAxis.indexAt(view.left + view.width) + OVERSCAN_COLS, COL_STEP)),
    freezeRows,
    freezeCols,
    scaled,
    origin: scaled ? Math.floor(rowAxis.start(firstRow)) : 0,
  };
}

const sameDrawn = (a: Drawn, b: Drawn) =>
  a.sheet === b.sheet && a.firstRow === b.firstRow && a.lastRow === b.lastRow && a.firstCol === b.firstCol && a.lastCol === b.lastCol && a.freezeRows === b.freezeRows && a.freezeCols === b.freezeCols;

type Pane = 'body' | 'rows' | 'cols' | 'corner';

/** The parts of a range, one for each pane it is in, so a mark is cut where the frozen rows and columns end. */
function paneParts(drawn: Drawn, range: SheetRange): { pane: Pane; range: SheetRange; cut: { top: boolean; left: boolean; bottom: boolean; right: boolean } }[] {
  const { freezeRows, freezeCols } = drawn;
  // Only near the view on a scaled sheet.
  const top = drawn.scaled ? Math.max(range.top, drawn.firstRow) : range.top;
  const bottom = drawn.scaled ? Math.min(range.bottom, drawn.lastRow) : range.bottom;
  const parts: ReturnType<typeof paneParts> = [];
  for (const frozenRow of [false, true]) {
    for (const frozenCol of [false, true]) {
      const part = {
        top: frozenRow ? range.top : Math.max(top, freezeRows + 1),
        bottom: frozenRow ? Math.min(range.bottom, freezeRows) : bottom,
        left: frozenCol ? range.left : Math.max(range.left, freezeCols + 1),
        right: frozenCol ? Math.min(range.right, freezeCols) : range.right,
      };
      if (part.top > part.bottom || part.left > part.right) continue;
      parts.push({
        pane: frozenRow ? (frozenCol ? 'corner' : 'rows') : frozenCol ? 'cols' : 'body',
        range: part,
        cut: { top: part.top > range.top, left: part.left > range.left, bottom: part.bottom < range.bottom, right: part.right < range.right },
      });
    }
  }
  return parts;
}

/** The words a formula with no saved result carries on hover: it is shown as written, never calculated. */
export const SHEET_NO_RESULT_NOTE = 'no saved result; formulas are not calculated';

function cellTitle(cell: SheetCell | undefined): string | undefined {
  if (cell === undefined) return undefined;
  const formula = cell.noResult && cell.formula ? `${cell.formula} (${SHEET_NO_RESULT_NOTE})` : cell.formula;
  const lines = [formula, cell.link ? `Link: ${cell.link}` : undefined].filter((line): line is string => !!line);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** A cell's content: its text, or, for a formula the file saved no result for, the formula itself, dimmed. */
function cellContent(cell: SheetCell | undefined): ReactNode {
  if (cell?.noResult && cell.formula) {
    return (
      <span className="italic" style={{ color: '#808080' }} data-sheet-no-result="">
        {cell.formula}
      </span>
    );
  }
  return cell?.text ?? '';
}

type Box = { left: number; top: number; width: number; height: number };
/** How far a cell's text runs over its neighbours. `edge`: on past the frozen columns, so their line is not drawn through it. */
type Spill = { left: number; right: number; edge?: boolean };
type Workbook = Pick<SheetWorkbookModel, 'styles' | 'base'>;

/** One cell (or a merged range, `range`). `spill`: how far its text runs over its neighbours. `ghost`: its text alone, for a cell outside the pane. */
function drawCell(sheet: IndexedSheet, book: Workbook, r: number, c: number, at: Box, options: { paper: boolean; line: boolean; spill?: Spill; range?: SheetMerge; clip?: string; ghost?: boolean }): ReactNode {
  const { spill, range, ghost } = options;
  const cell = readCell(sheet.data.cells, r, c);
  const style = cell?.s !== undefined ? book.styles[cell.s] : undefined;
  const css = cellCss(cell, style, book.base);
  const gridLines = sheet.data.layout.gridLines;
  const lines: CSSProperties = { borderRight: gridLines && options.line ? GRIDLINE : undefined, borderBottom: gridLines ? GRIDLINE : undefined };
  // A number or a date wider than its cell shows "####" across it, as Excel does; never a cut-off value.
  const hashes = cell?.kind === 'n' && !style?.align?.wrap && !style?.align?.shrink && style?.align?.rotation === undefined ? numberFillText(cell.text, css, at.width) : null;
  const content = hashes ?? cellContent(cell);
  const turned = textCss(style, at.width, cell?.text ?? '', style?.font?.sizePx ?? book.base.sizePx);
  const text = turned ? <span style={turned}>{content}</span> : content;
  const over = spill && (
    <span
      className="pointer-events-none absolute overflow-hidden"
      style={{ top: 0, bottom: 0, left: -spill.left, right: -spill.right, display: 'flex', flexDirection: 'column', justifyContent: css.justifyContent, paddingLeft: css.paddingLeft, paddingRight: css.paddingRight }}
      data-sheet-spill=""
    >
      {text}
    </span>
  );
  if (ghost) {
    return (
      <div key={`g${r}:${c}`} aria-hidden="true" className="pointer-events-none absolute box-border overflow-visible" style={{ ...lines, ...css, backgroundColor: undefined, position: 'absolute', ...at }}>
        {over}
      </div>
    );
  }
  return (
    <div
      key={range ? `m${r}:${c}` : `${r}:${c}`}
      data-sheet-r={r}
      data-sheet-c={c}
      data-sheet-cell={range ? formatRange(range) : cellName(r, c)}
      {...(range ? { 'data-sheet-merged': '' } : {})}
      title={cellTitle(cell)}
      className={cn('absolute box-border', spill ? 'overflow-visible' : 'overflow-hidden', cell?.link && 'underline decoration-dotted')}
      style={{
        ...lines,
        ...css,
        ...((options.paper || range) && css.backgroundColor === undefined ? { backgroundColor: PAPER } : {}),
        position: 'absolute',
        clipPath: options.clip,
        // Over the frozen panes' line, which is not drawn through words, as the gridlines are not.
        zIndex: spill?.edge || options.clip ? 1 : undefined,
        ...at,
      }}
    >
      {over ?? text}
    </div>
  );
}

const headingCss: CSSProperties = { backgroundColor: HEADING_BG, color: HEADING_TEXT, borderRight: GRIDLINE, borderBottom: GRIDLINE };

/** One row's cells in one pane (columns `from` to `to`), with its number where `head`. Drawn again only when one of these changes. */
const SheetRow = memo(function SheetRow({ sheet, book, r, top, from, to, paper, head }: { sheet: IndexedSheet; book: Workbook; r: number; top: number; from: number; to: number; paper: boolean; head: boolean }) {
  const { rowAxis, colAxis } = sheet;
  if (rowAxis.hidden(r)) {
    if (!head) return null;
    return (
      <div
        data-sheet-hidden-row={r}
        title={`Row ${r} is hidden`}
        className="absolute box-border"
        style={{ left: 0, top: top - 2, width: ROW_HEAD_W, height: 4, borderTop: '1px solid #7F7F7F', borderBottom: '1px solid #7F7F7F', backgroundColor: HEADING_BG, zIndex: 1 }}
      />
    );
  }
  const cells = sheet.data.cells;
  const height = rowAxis.size(r);
  const merges = sheet.data.merges.filter((m) => m.top <= r && m.bottom >= r);
  const covered = (c: number) => merges.some((m) => m.left <= c && m.right >= c);
  const empty = (c: number) => cellBlank(cells, r, c) && !covered(c);
  // Text that is not wrapped runs over into empty neighbours, as far as it is estimated to reach; the gridlines it
  // crosses are not drawn.
  const spillOf = (c: number): Spill | undefined => {
    const cell = readCell(cells, r, c);
    if (cell === undefined || cell.text === '' || cell.kind === 'n' || covered(c)) return undefined;
    const style = cell.s !== undefined ? book.styles[cell.s] : undefined;
    if (style?.align?.wrap || style?.align?.shrink || style?.align?.rotation !== undefined) return undefined;
    const h = cellAlign(cell, style);
    const need = cell.text.length * (style?.font?.sizePx ?? book.base.sizePx) * 0.55 + 2 * 3 - colAxis.size(c);
    if (need <= 0) return undefined;
    const toRight = h === 'left' ? need : h === 'center' ? need / 2 : 0;
    const toLeft = h === 'right' ? need : h === 'center' ? need / 2 : 0;
    let right = 0;
    let edge = false;
    for (let n = c + 1; right < toRight && n <= Math.min(sheet.cols, c + SPILL_MAX) && empty(n); n += 1) {
      crossed.add(n - 1);
      // Past the frozen columns, the scrolling pane draws the rest (`ghost`), so it scrolls under them.
      if (head && n > to) {
        edge = true;
        break;
      }
      right += colAxis.size(n);
    }
    let left = 0;
    for (let n = c - 1; left < toLeft && n >= Math.max(1, c - SPILL_MAX) && empty(n); n -= 1) {
      left += colAxis.size(n);
      crossed.add(n);
    }
    return left > 0 || right > 0 || edge ? { left, right, edge } : undefined;
  };
  const crossed = new Set<number>();
  const spills = new Map<number, Spill>();
  // The text of a cell before this pane (scrolled out, or in the frozen columns) that runs into it.
  let before = from - 1;
  while (before >= 1 && before >= from - SPILL_MAX && empty(before)) before -= 1;
  const ghost = before >= 1 && before >= from - SPILL_MAX ? spillOf(before) : undefined;
  for (let c = from; c <= to; c += 1) {
    const spill = spillOf(c);
    if (spill) spills.set(c, spill);
  }
  const boxAt = (c: number): Box => ({ left: ROW_HEAD_W + colAxis.start(c), top, width: colAxis.size(c), height });
  // A cell whose text runs over its neighbours comes after them, so none covers it.
  const plain: ReactNode[] = [];
  const over: ReactNode[] = [];
  if (ghost && colAxis.start(before + 1) + ghost.right > colAxis.start(from)) over.push(drawCell(sheet, book, r, before, boxAt(before), { paper: false, line: false, spill: ghost, ghost: true }));
  for (let c = from; c <= to; c += 1) {
    if (colAxis.hidden(c) || covered(c)) continue;
    const spill = spills.get(c);
    (spill ? over : plain).push(drawCell(sheet, book, r, c, boxAt(c), { paper, line: !crossed.has(c), spill }));
  }
  return (
    <>
      {plain}
      {over}
      {head && (
        <div data-sheet-row-head={r} className="absolute box-border flex items-center justify-end pr-1.5 text-[11px]" style={{ ...headingCss, left: 0, top, width: ROW_HEAD_W, height }}>
          {r}
        </div>
      )}
    </>
  );
});

/** A column's letters, or the thin double line where a hidden one would be, as Excel draws it. */
function columnHead(sheet: IndexedSheet, c: number): ReactNode {
  const { colAxis } = sheet;
  const letter = cellName(1, c).replace(/\d+$/u, '');
  const left = ROW_HEAD_W + colAxis.start(c);
  if (colAxis.hidden(c)) {
    return (
      <div
        key={`hc${c}`}
        data-sheet-hidden-col={letter}
        title={`Column ${letter} is hidden`}
        className="absolute box-border"
        style={{ left: left - 2, top: 0, width: 4, height: HEAD_H, borderLeft: '1px solid #7F7F7F', borderRight: '1px solid #7F7F7F', backgroundColor: HEADING_BG, zIndex: 1 }}
      />
    );
  }
  return (
    <div key={`h${c}`} data-sheet-col-head={letter} className="absolute box-border text-center text-[11px]" style={{ ...headingCss, left, top: 0, width: colAxis.size(c), height: HEAD_H, lineHeight: `${HEAD_H - 1}px` }}>
      {letter}
    </div>
  );
}

/** What a host keeping a file's unsent comments asks the viewer (as ui's `ViewerHandle` answers it for a document). */
export interface SheetViewerHandle {
  /** The comment being written, as its submit would add it, with empty words; null when no comment box is open. */
  peekComment(): Annotation | null;
  /** Open the comment box on a kept comment's cells, with its words; false (and `onMissing`) when its sheet is gone. */
  reopenComment(annotation: Annotation, onMissing?: () => void): boolean;
}

interface Selection {
  readonly sheet: number;
  readonly a: { r: number; c: number };
  readonly b: { r: number; c: number };
}

export const SheetViewer = forwardRef<SheetViewerHandle, SheetViewerProps>(function SheetViewer({
  data,
  annotations,
  selectedAnnotationId = null,
  onSelectAnnotation,
  onAddAnnotation,
  onRestoreReport,
  readOnly = false,
  renderFallback,
  className,
  mentionSource,
  allowImages = false,
  draftScope = 'file',
  onReady,
}, ref) {
  const [result, setResult] = useState<SheetParseResult | null>(null);
  /** The read is taking long enough to say so: most are done before words could be read. */
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let live = true;
    const stop = new AbortController();
    setResult(null);
    setSlow(false);
    const slowly = setTimeout(() => setSlow(true), 300);
    const settle = (next: SheetParseResult) => {
      if (live) setResult(next);
    };
    if (!sheetsOn()) settle({ ok: false, reason: 'no-reader' });
    else {
      loadSheetParser()
        .then((parse) => parse(data, stop.signal))
        .then(settle, () => settle({ ok: false, reason: 'no-reader' }));
    }
    return () => {
      live = false;
      stop.abort();
      clearTimeout(slowly);
    };
  }, [data]);

  const sheets = useMemo(() => (result?.ok ? result.model.sheets.map(indexSheet) : []), [result]);
  const [active, setActive] = useState(0);
  useEffect(() => {
    if (result?.ok) setActive(result.model.active);
  }, [result]);
  const sheet = sheets[active] ?? sheets[0];

  // The sheet comments, numbered in the annotations' order.
  const sheetComments = useMemo(() => {
    const out: Array<{ ann: Annotation; anchor: SheetAnchor | null; number: number }> = [];
    for (const ann of annotations ?? []) {
      if (ann.sheetAnchor == null) continue;
      out.push({ ann, anchor: parseSheetAnchor(ann.sheetAnchor), number: out.length + 1 });
    }
    return out;
  }, [annotations]);
  const targets = useMemo(() => sheets.map((s) => s.target), [sheets]);
  const restored = useMemo(
    () => sheetComments.filter((c) => c.anchor !== null && sheetAnchorRestores(c.anchor, targets)),
    [sheetComments, targets],
  );

  // The restore verdict, read through a ref as the highlighter does (a host passing a new function each render must
  // not re-run it without end).
  const onRestoreReportRef = useRef(onRestoreReport);
  onRestoreReportRef.current = onRestoreReport;
  useEffect(() => {
    const report = onRestoreReportRef.current;
    if (report === undefined || result === null || sheetComments.length === 0) return;
    const landed = new Set(restored.map((c) => c.ann.id));
    report({ attempted: sheetComments.map((c) => c.ann.id), unanchored: sheetComments.filter((c) => !landed.has(c.ann.id)).map((c) => c.ann.id) });
  }, [result, restored, sheetComments]);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  /** The two layers that scroll down with the rows: the cells, and the frozen columns with the row numbers. */
  const bodyLayer = useRef<HTMLDivElement | null>(null);
  const colsLayer = useRef<HTMLDivElement | null>(null);
  const [measured, setDrawn] = useState<Drawn | null>(null);
  const drawn = sheet === undefined ? null : measured?.sheet === sheet ? measured : drawnFor(sheet, { top: 0, left: 0, ...FALLBACK_VIEW });
  const shown = useRef<{ sheet: IndexedSheet | undefined; drawn: Drawn | null }>({ sheet: undefined, drawn: null });
  shown.current = { sheet, drawn };
  /** How many px of the sheet the scroller's scroll is, for its present height. */
  const scaleOf = (el: HTMLElement) => scrollScale(HEAD_H + (shown.current.sheet?.rowAxis.total ?? 0), el.clientHeight || FALLBACK_VIEW.height);
  /** On a scaled sheet the layers follow every scroll, placed for the rows now drawn. */
  const placeLayers = useCallback(() => {
    const el = scrollerRef.current;
    const now = shown.current.drawn;
    if (el === null || now === null) return;
    const top = now.scaled ? now.origin - el.scrollTop * (scaleOf(el) - 1) : 0;
    for (const layer of [bodyLayer.current, colsLayer.current]) if (layer) layer.style.top = `${top}px`;
  }, []);
  const measure = useCallback(() => {
    const el = scrollerRef.current;
    const on = shown.current.sheet;
    if (el === null || on === undefined) return;
    const next = drawnFor(on, { top: el.scrollTop * scaleOf(el), left: el.scrollLeft, width: el.clientWidth || FALLBACK_VIEW.width, height: el.clientHeight || FALLBACK_VIEW.height });
    if (next.scaled) placeLayers();
    setDrawn((was) => (was !== null && sameDrawn(was, next) ? was : next));
  }, [placeLayers]);
  useLayoutEffect(placeLayers, [placeLayers, drawn]);
  /** Scroll the grid so the sheet's `top` px is at the top of the view (scaled on a sheet past `GRID_HEIGHT_MAX`). */
  const scrollGridTo = useCallback((el: HTMLElement, to: { top: number; left: number }) => {
    el.scrollTop = to.top / scaleOf(el);
    el.scrollLeft = to.left;
  }, []);
  // A workbook opens, and a tab shows its sheet, at the top left (row numbers and column A in view), unless a
  // selected comment on that sheet asked for its cells (`pendingScroll`).
  const pendingScroll = useRef<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el === null) return;
    const to = pendingScroll.current ?? { top: 0, left: 0 };
    pendingScroll.current = null;
    scrollGridTo(el, to);
    measure();
  }, [measure, scrollGridTo, sheet]);
  useEffect(() => {
    const el = scrollerRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, sheet]);

  const [selection, setSelection] = useState<Selection | null>(null);
  const [composing, setComposing] = useState(false);
  /** The selection's mark: what the comment box is placed by. */
  const [selectionEl, setSelectionEl] = useState<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const canComment = !readOnly && onAddAnnotation !== undefined;

  // With nothing picked yet, the sheet's first cell is, as in Excel.
  const range = useMemo(() => {
    if (sheet === undefined) return null;
    const first = { r: 1, c: 1 };
    while (first.r < sheet.rows && sheet.rowAxis.hidden(first.r)) first.r += 1;
    while (first.c < sheet.cols && sheet.colAxis.hidden(first.c)) first.c += 1;
    const { a, b } = selection?.sheet === active ? selection : { a: first, b: first };
    const raw = { top: Math.min(a.r, b.r), left: Math.min(a.c, b.c), bottom: Math.max(a.r, b.r), right: Math.max(a.c, b.c) };
    return coverMerges(raw, sheet.data.merges);
  }, [active, selection, sheet]);

  const cellFrom = (target: EventTarget | null): { r: number; c: number } | null => {
    const el = (target as Element | null)?.closest?.('[data-sheet-r]');
    if (!el) return null;
    const r = Number(el.getAttribute('data-sheet-r'));
    const c = Number(el.getAttribute('data-sheet-c'));
    return Number.isInteger(r) && Number.isInteger(c) && r > 0 && c > 0 ? { r, c } : null;
  };

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const at = cellFrom(event.target);
    if (at === null) return;
    event.preventDefault();
    dragging.current = true;
    setComposing(false);
    setSelection({ sheet: active, a: at, b: at });
  };
  const onMouseOver = (event: MouseEvent) => {
    if (!dragging.current) return;
    const at = cellFrom(event.target);
    if (at !== null) setSelection((s) => (s === null ? s : { ...s, b: at }));
  };
  useEffect(() => {
    const up = () => {
      if (!dragging.current) return;
      dragging.current = false;
      if (canComment) setComposing(true);
    };
    document.addEventListener('mouseup', up);
    return () => document.removeEventListener('mouseup', up);
  }, [canComment]);

  const cancel = useCallback(() => setComposing(false), []);

  /** Where the box's unsent words on `range` of the sheet named `name` are kept. */
  const draftKeyOf = useCallback((name: string, on: SheetRange) => `sheet:${draftScope}:${name}!${formatRange(on)}`, [draftScope]);

  /** The comment on `range` of `on`, as the box adds it. */
  const commentOn = (on: IndexedSheet, at: SheetRange, text: string, images?: ImageAttachment[], mentions?: readonly string[]): Annotation => {
    const { anchor, originalText } = anchorFor(on, at);
    return {
      id: newAnnotationId(),
      blockId: SHEET_BLOCK_ID,
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.COMMENT,
      text,
      originalText,
      createdA: Date.now(),
      sheetAnchor: anchor,
      ...(images && images.length > 0 ? { images } : {}),
      ...(mentions && mentions.length > 0 ? { mentions } : {}),
    };
  };

  const composingRef = useRef(false);
  composingRef.current = composing;
  const submit = (text: string, images?: ImageAttachment[], mentions?: readonly string[]) => {
    if (sheet === undefined || range === null || onAddAnnotation === undefined) return;
    const words = text.trim();
    if (words === '' && (images?.length ?? 0) === 0) return;
    const was = selection;
    const key = draftKeyOf(sheet.data.name, range);
    setComposing(false);
    const answer = onAddAnnotation(commentOn(sheet, range, words, images, mentions));
    // Not saved (the host said why): the words go back in the box, open again on the same cells unless another is.
    void Promise.resolve(answer).then((saved) => {
      if (saved !== false) return;
      restoreCommentDraft(key, text, images ?? []);
      if (composingRef.current || was === null) return;
      setSelection(was);
      setComposing(true);
    });
  };

  // What a host keeping a file's unsent comments asks: the comment being written, and to open a kept one again.
  const latest = useRef({ sheet, range, composing, sheets, active });
  latest.current = { sheet, range, composing, sheets, active };
  useImperativeHandle(
    ref,
    () => ({
      peekComment: () => {
        const now = latest.current;
        return now.composing && now.sheet !== undefined && now.range !== null ? commentOn(now.sheet, now.range, '') : null;
      },
      reopenComment: (annotation, onMissing) => {
        const now = latest.current;
        const anchor = parseSheetAnchor(annotation.sheetAnchor);
        const index = anchor === null ? -1 : now.sheets.findIndex((s) => s.data.name === anchor.sheet);
        const bounds = anchor === null ? null : rangeBounds(anchor.range);
        if (index === -1 || bounds === null) {
          onMissing?.();
          return false;
        }
        const at = now.sheets[index]!;
        const cells = coverMerges(bounds, at.data.merges);
        restoreCommentDraft(draftKeyOf(at.data.name, cells), annotation.text ?? '', annotation.images ?? []);
        const to = { top: at.rowAxis.start(Math.max(1, cells.top - 3)), left: at.colAxis.start(Math.max(1, cells.left - 2)) };
        if (index !== now.active) {
          pendingScroll.current = to;
          setActive(index);
        } else if (scrollerRef.current !== null) {
          scrollGridTo(scrollerRef.current, to);
          measure();
        }
        setSelection({ sheet: index, a: { r: cells.top, c: cells.left }, b: { r: cells.bottom, c: cells.right } });
        setComposing(true);
        return true;
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draftKeyOf, measure, scrollGridTo],
  );

  // The workbook drawn: the host may open a kept comment on it.
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const ready = result?.ok === true && sheet !== undefined;
  useEffect(() => {
    if (ready) onReadyRef.current?.();
  }, [ready, result]);

  // A comment selected in the panel: its sheet comes up and its cells into view.
  useEffect(() => {
    if (selectedAnnotationId === null) return;
    const hit = restored.find((c) => c.ann.id === selectedAnnotationId);
    if (hit === undefined || hit.anchor === null) return;
    const index = sheets.findIndex((s) => s.data.name === hit.anchor!.sheet);
    if (index === -1) return;
    const bounds = rangeBounds(hit.anchor.range);
    const at = sheets[index]!;
    const to = bounds === null ? null : { top: at.rowAxis.start(Math.max(1, bounds.top - 3)), left: at.colAxis.start(Math.max(1, bounds.left - 2)) };
    const el = scrollerRef.current;
    if (index !== active) {
      // The sheet changes first; its cells are scrolled to once it is drawn.
      pendingScroll.current = to;
      setActive(index);
    } else if (to !== null && el !== null) {
      scrollGridTo(el, to);
      measure();
    }
    // Only a newly selected comment moves the view, not a tab the person picked after it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, restored, scrollGridTo, selectedAnnotationId, sheets]);

  if (result === null) {
    return <div className={cn('p-4 text-sm text-muted-foreground', className)}>{slow && 'Reading spreadsheet…'}</div>;
  }
  if (!result.ok || sheet === undefined || drawn === null) {
    const reason: SheetFallbackReason = 'reason' in result ? result.reason : 'unreadable';
    if (renderFallback) return <>{renderFallback(reason)}</>;
    return (
      <div className={cn('p-4 text-sm text-muted-foreground', className)} data-sheet-fallback={reason}>
        This spreadsheet can’t be shown here. {REASON_WORDS[reason]}
      </div>
    );
  }

  const { rowAxis, colAxis } = sheet;
  const { firstRow, lastRow, firstCol, lastCol, freezeRows, freezeCols, origin } = drawn;
  const book = result.model;
  const frozenH = rowAxis.start(freezeRows + 1);
  const frozenW = colAxis.start(freezeCols + 1);
  const span = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
  const isFrozenRow = (pane: Pane) => pane === 'rows' || pane === 'corner';
  const boxOf = (pane: Pane, at: SheetRange): Box => ({
    left: ROW_HEAD_W + colAxis.start(at.left),
    top: HEAD_H + rowAxis.start(at.top) - (isFrozenRow(pane) ? 0 : origin),
    width: colAxis.start(at.right + 1) - colAxis.start(at.left),
    height: rowAxis.start(at.bottom + 1) - rowAxis.start(at.top),
  });
  const onSheet = restored.filter((c) => c.anchor!.sheet === sheet.data.name);
  const focus = range !== null ? readCell(sheet.data.cells, range.top, range.left) : undefined;
  const focusText = focus?.formula ?? focus?.text ?? '';
  const edges = (width: string, cut: { top: boolean; left: boolean; bottom: boolean; right: boolean }): CSSProperties => ({
    borderStyle: 'solid',
    borderWidth: [cut.top, cut.right, cut.bottom, cut.left].map((no) => (no ? '0' : width)).join(' '),
  });
  const selectionParts = range === null ? [] : paneParts(drawn, range);

  /** One pane: its rows, its merged ranges over the cells they cover, then the selection and the comments' marks. */
  const pane = (name: Pane) => {
    const rows = isFrozenRow(name) ? span(1, freezeRows) : span(firstRow, lastRow);
    const frozenCols = name === 'cols' || name === 'corner';
    const [from, to] = frozenCols ? [1, freezeCols] : [firstCol, lastCol];
    const merges = sheet.data.merges.filter((m) => rows.length > 0 && m.top <= rows[rows.length - 1]! && m.bottom >= rows[0]! && m.left <= to && m.right >= from);
    return (
      <>
        {rows.map((r) => (
          <SheetRow key={r} sheet={sheet} book={book} r={r} top={HEAD_H + rowAxis.start(r) - (isFrozenRow(name) ? 0 : origin)} from={from} to={to} paper={name !== 'body'} head={frozenCols} />
        ))}
        {merges.map((m) => {
          // A merge that leaves the frozen pane is cut at its edge; the scrolling pane draws the rest.
          const right = frozenCols ? Math.max(0, colAxis.start(m.right + 1) - frozenW) : 0;
          const bottom = isFrozenRow(name) ? Math.max(0, rowAxis.start(m.bottom + 1) - frozenH) : 0;
          return drawCell(sheet, book, m.top, m.left, boxOf(name, m), { paper: true, line: true, range: m, clip: right > 0 || bottom > 0 ? `inset(0 ${right}px ${bottom}px 0)` : undefined });
        })}
        {selectionParts.map((part, index) =>
          part.pane !== name ? null : (
            // The first part is the one that scrolls, where there is one: the comment box is placed by it.
            <div key="selection" ref={index === 0 ? setSelectionEl : undefined} className="pointer-events-none absolute border-primary bg-primary/10" style={{ ...boxOf(name, part.range), ...edges('2px', part.cut), zIndex: 1 }} data-sheet-selection="" />
          ),
        )}
        {onSheet.map(({ ann, anchor, number }) => {
          const bounds = rangeBounds(anchor!.range)!;
          const parts = paneParts(drawn, bounds);
          const part = parts.find((p) => p.pane === name);
          if (part === undefined) return null;
          const selected = ann.id === selectedAnnotationId;
          // The badge goes in the top corner the first cell's text leaves free, and stays in view while its cells are.
          const first = readCell(sheet.data.cells, bounds.top, bounds.left);
          const badgeLeft = !first?.text || cellAlign(first, first.s !== undefined ? book.styles[first.s] : undefined) !== 'left';
          return (
            <div key={ann.id} className={cn('pointer-events-none absolute flex items-start', badgeLeft ? 'justify-start' : 'justify-end')} style={{ ...boxOf(name, part.range), zIndex: 1 }} data-sheet-mark={number}>
              <div className="absolute inset-0 box-border" style={{ ...edges(selected ? '3px' : '2px', part.cut), borderColor: MARK, backgroundColor: selected ? MARK_SELECTED_FILL : MARK_SOFT }} />
              {part === parts[parts.length - 1] && (
                <button
                  type="button"
                  data-sheet-badge={number}
                  data-sheet-badge-at={badgeLeft ? 'left' : 'right'}
                  aria-label={`Comment ${number}`}
                  className={cn('pointer-events-auto sticky flex h-3 min-w-3 items-center justify-center px-0.5 text-[8px] font-semibold leading-none text-white', badgeLeft ? 'rounded-br' : 'rounded-bl')}
                  style={{ backgroundColor: MARK, top: HEAD_H + (isFrozenRow(name) ? 0 : frozenH), left: ROW_HEAD_W + (frozenCols ? 0 : frozenW) }}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={() => onSelectAnnotation?.(ann.id)}
                >
                  {number}
                </button>
              )}
            </div>
          );
        })}
      </>
    );
  };

  return (
    <div className={cn('flex h-full min-h-[240px] w-full min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background', className)} data-sheet-viewer="" data-sheet-composing={composing ? '' : undefined}>
      <div className="flex min-h-8 items-center gap-2 border-b border-border px-2 text-xs">
        <span className="min-w-[4rem] font-mono text-muted-foreground">{range !== null ? formatRange(range) : ''}</span>
        <span className="min-w-0 flex-1 truncate font-mono" title={focusText || undefined} data-sheet-formula-bar="">
          {focusText}
        </span>
        {result.model.macros && (
          <span className="shrink-0 text-[11px] text-muted-foreground" data-sheet-macros="">
            Contains macros (not run)
          </span>
        )}
      </div>
      <div ref={scrollerRef} className="relative min-h-0 flex-1 overflow-auto" onScroll={measure}>
        <div
          className="relative select-none"
          style={{ width: ROW_HEAD_W + colAxis.total, height: Math.min(HEAD_H + rowAxis.total, GRID_HEIGHT_MAX), backgroundColor: PAPER }}
          onMouseDown={onMouseDown}
          onMouseOver={onMouseOver}
        >
          <div ref={bodyLayer} className="absolute left-0 w-full" style={{ top: 0 }} data-sheet-layer="">
            {pane('body')}
          </div>
          <div className="sticky left-0 h-0 w-0" style={{ zIndex: 1 }} data-sheet-pane="cols">
            <div ref={colsLayer} className="absolute left-0" style={{ top: 0 }}>
              {pane('cols')}
              {freezeCols > 0 && (
                <div data-sheet-freeze-line="cols" className="pointer-events-none absolute" style={{ left: ROW_HEAD_W + frozenW - 1, top: HEAD_H + rowAxis.start(firstRow) - origin, width: 1, height: rowAxis.start(lastRow + 1) - rowAxis.start(firstRow), backgroundColor: FREEZE_LINE }} />
              )}
            </div>
          </div>
          <div className="sticky top-0 h-0" style={{ zIndex: 2 }} data-sheet-pane="rows">
            {pane('rows')}
            {span(firstCol, lastCol).map((c) => columnHead(sheet, c))}
            {freezeRows > 0 && <div data-sheet-freeze-line="rows" className="pointer-events-none absolute left-0 w-full" style={{ top: HEAD_H + frozenH - 1, height: 1, backgroundColor: FREEZE_LINE }} />}
          </div>
          <div className="sticky left-0 top-0 h-0 w-0" style={{ zIndex: 3 }} data-sheet-pane="corner">
            {pane('corner')}
            {span(1, freezeCols).map((c) => columnHead(sheet, c))}
            {freezeRows > 0 && <div className="pointer-events-none absolute left-0" style={{ top: HEAD_H + frozenH - 1, width: ROW_HEAD_W + frozenW, height: 1, backgroundColor: FREEZE_LINE }} />}
            {freezeCols > 0 && <div className="pointer-events-none absolute" style={{ left: ROW_HEAD_W + frozenW - 1, top: 0, width: 1, height: HEAD_H + frozenH, backgroundColor: FREEZE_LINE }} />}
            <div className="absolute box-border" style={{ ...headingCss, left: 0, top: 0, width: ROW_HEAD_W, height: HEAD_H }} />
          </div>
        </div>
        {/* A phone's comment box covers the foot of the sheet: room for its last rows to scroll clear of it. */}
        {composing && hasPrimaryCoarsePointer() && <div aria-hidden="true" style={{ height: '60vh' }} data-sheet-foot-room="" />}
      </div>
      {composing && range !== null && selectionEl !== null && (
        <CommentPopover
          key={draftKeyOf(sheet.data.name, range)}
          anchorEl={selectionEl}
          contextText={anchorFor(sheet, range).originalText}
          isGlobal={false}
          draftKey={draftKeyOf(sheet.data.name, range)}
          onSubmit={submit}
          onClose={cancel}
          within={scrollerRef.current}
          mentionSource={mentionSource}
          allowImages={allowImages}
        />
      )}
      {sheets.length > 0 && (
        <div className="flex shrink-0 gap-0.5 overflow-x-auto border-t border-border bg-muted/50 px-1" role="tablist">
          {sheets.map((s, index) => (
            <button
              key={`${index}:${s.data.name}`}
              type="button"
              role="tab"
              aria-selected={index === active}
              data-sheet-tab={s.data.name}
              data-sheet-state={s.data.state}
              className={cn(
                'shrink-0 border-x border-b border-transparent px-3 py-1 text-xs',
                index === active ? 'border-border bg-background font-medium' : 'text-muted-foreground hover:text-foreground',
                s.data.state !== 'visible' && 'italic',
              )}
              onClick={() => {
                setActive(index);
                setSelection(null);
                setComposing(false);
              }}
            >
              {s.data.name}
              {s.data.state === 'hidden' && ' (hidden)'}
              {s.data.state === 'veryHidden' && ' (very hidden)'}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

