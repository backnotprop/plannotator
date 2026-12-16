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
 * and text that runs over into empty neighbours. Conditional formatting is not evaluated. Only the rows and columns
 * in view are drawn.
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
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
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
import { loadSheetParser, sheetsOn } from '../../utils/sheet';
import { CommentPopover, restoreCommentDraft } from '../CommentPopover';
import { cellAlign, cellCss, GRID_HEIGHT_MAX, numberFillText, scrollScale, SheetAxis, textCss } from './sheetGrid';
import type { SheetCell, SheetData, SheetFallbackReason, SheetMerge, SheetParseResult, SheetStyle } from './sheetModel';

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
const OVERSCAN = 4;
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
  readonly cells: Map<number, SheetCell>;
  readonly mergeAt: Map<number, SheetMerge>;
  readonly target: SheetAnchorTarget;
  readonly rows: number;
  readonly cols: number;
  readonly rowAxis: SheetAxis;
  readonly colAxis: SheetAxis;
  readonly freezeRows: number;
  readonly freezeCols: number;
}

const keyOf = (r: number, c: number) => (r - 1) * 16_384 + (c - 1);

function indexSheet(data: SheetData): IndexedSheet {
  const cells = new Map<number, SheetCell>();
  for (const cell of data.cells) cells.set(keyOf(cell.r, cell.c), cell);
  const mergeAt = new Map<number, SheetMerge>();
  for (const m of data.merges) mergeAt.set(keyOf(m.top, m.left), m);
  const rows = Math.max(data.rows, 1);
  const cols = Math.max(data.cols, 1);
  const layout = data.layout;
  return {
    data,
    cells,
    mergeAt,
    target: { name: data.name, rows: data.rows, cols: data.cols, text: (r, c) => cells.get(keyOf(r, c))?.text ?? '' },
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
  const top = sheet.cells.get(keyOf(range.top, range.left));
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
  return { anchor, originalText: sheetOriginalText(name, ref, values) };
}

function newAnnotationId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

type View = { top: number; left: number; width: number; height: number };

/** Where a range is drawn, in the grid's scrolled content: frozen rows and columns move with the view. */
function boxOf(sheet: IndexedSheet, range: SheetRange, view: View): { left: number; top: number; width: number; height: number } {
  const { rowAxis, colAxis } = sheet;
  return {
    left: ROW_HEAD_W + colAxis.start(range.left) + (range.left <= sheet.freezeCols ? view.left : 0),
    top: HEAD_H + rowAxis.start(range.top) + (range.top <= sheet.freezeRows ? view.top : 0),
    width: colAxis.start(range.right + 1) - colAxis.start(range.left),
    height: rowAxis.start(range.bottom + 1) - rowAxis.start(range.top),
  };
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

  useEffect(() => {
    let live = true;
    setResult(null);
    const settle = (next: SheetParseResult) => {
      if (live) setResult(next);
    };
    if (!sheetsOn()) settle({ ok: false, reason: 'no-reader' });
    else {
      loadSheetParser()
        .then((parse) => parse(data))
        .then(settle, () => settle({ ok: false, reason: 'no-reader' }));
    }
    return () => {
      live = false;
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

  // The view: only the rows and columns in it are drawn. `top` is where the view is in the sheet; `shift` is how far
  // that is past the scroller's own scrollTop, when a sheet too tall for a browser to size scrolls scaled (`scrollScale`).
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ top: 0, left: 0, shift: 0, ...FALLBACK_VIEW });
  const fullHeight = useRef(0);
  fullHeight.current = sheet === undefined ? 0 : HEAD_H + sheet.rowAxis.total;
  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (el === null) return;
    const height = el.clientHeight || FALLBACK_VIEW.height;
    const top = el.scrollTop * scrollScale(fullHeight.current, height);
    setView({
      top,
      left: el.scrollLeft,
      shift: top - el.scrollTop,
      width: el.clientWidth || FALLBACK_VIEW.width,
      height,
    });
  }, []);
  /** Scroll the grid so the sheet's `top` px is at the top of the view (scaled on a sheet past `GRID_HEIGHT_MAX`). */
  const scrollGridTo = useCallback((el: HTMLElement, to: { top: number; left: number }) => {
    el.scrollTop = to.top / scrollScale(fullHeight.current, el.clientHeight || FALLBACK_VIEW.height);
    el.scrollLeft = to.left;
  }, []);
  // A workbook opens, and a tab shows its sheet, at the top left (row numbers and column A in view), unless a
  // selected comment on that sheet asked for its cells (`pendingScroll`).
  const pendingScroll = useRef<{ top: number; left: number } | null>(null);
  const shownSheet = sheet?.data;
  useEffect(() => {
    const el = scrollerRef.current;
    if (el === null) return;
    const to = pendingScroll.current ?? { top: 0, left: 0 };
    pendingScroll.current = null;
    scrollGridTo(el, to);
    measure();
  }, [measure, scrollGridTo, shownSheet]);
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

  const range = useMemo(() => {
    if (selection === null || sheet === undefined || selection.sheet !== active) return null;
    const raw = {
      top: Math.min(selection.a.r, selection.b.r),
      left: Math.min(selection.a.c, selection.b.c),
      bottom: Math.max(selection.a.r, selection.b.r),
      right: Math.max(selection.a.c, selection.b.c),
    };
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
    setSelection(null);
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
  const drawn = result?.ok === true && sheet !== undefined;
  useEffect(() => {
    if (drawn) onReadyRef.current?.();
  }, [drawn, result]);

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
    return <div className={cn('p-4 text-sm text-muted-foreground', className)}>Reading spreadsheet…</div>;
  }
  if (!result.ok || sheet === undefined) {
    const reason: SheetFallbackReason = 'reason' in result ? result.reason : 'unreadable';
    if (renderFallback) return <>{renderFallback(reason)}</>;
    return (
      <div className={cn('p-4 text-sm text-muted-foreground', className)} data-sheet-fallback={reason}>
        This spreadsheet can’t be shown here. {REASON_WORDS[reason]}
      </div>
    );
  }

  const { rowAxis, colAxis, freezeRows, freezeCols } = sheet;
  const { styles, base } = result.model;
  const gridLines = sheet.data.layout.gridLines;
  const frozenH = rowAxis.start(freezeRows + 1);
  const frozenW = colAxis.start(freezeCols + 1);
  // Frozen rows and columns always; then the ones scrolled into the rest of the view.
  const rowList: number[] = [];
  for (let r = 1; r <= freezeRows; r += 1) rowList.push(r);
  const firstRow = Math.max(freezeRows + 1, rowAxis.indexAt(view.top + frozenH) - OVERSCAN);
  const lastRow = Math.min(sheet.rows, rowAxis.indexAt(view.top + view.height) + OVERSCAN);
  for (let r = firstRow; r <= lastRow; r += 1) rowList.push(r);
  const colList: number[] = [];
  for (let c = 1; c <= freezeCols; c += 1) colList.push(c);
  const firstCol = Math.max(freezeCols + 1, colAxis.indexAt(view.left + frozenW) - OVERSCAN);
  const lastCol = Math.min(sheet.cols, colAxis.indexAt(view.left + view.width) + OVERSCAN);
  for (let c = firstCol; c <= lastCol; c += 1) colList.push(c);
  const minRow = rowList[0] ?? 1;
  const maxRow = rowList[rowList.length - 1] ?? 1;
  const minCol = colList[0] ?? 1;
  const maxCol = colList[colList.length - 1] ?? 1;
  // On a sheet scrolling scaled, the layer's own top is the view's: what is drawn sits within a few thousand px of it,
  // never at the sheet's full px (millions), past which a browser stops placing boxes (Firefox: about 17.9 million).
  const origin = view.shift === 0 ? 0 : Math.floor(view.top);
  const y = (sheetPx: number) => sheetPx - origin;
  const box = (range: SheetRange) => {
    const at = boxOf(sheet, range, view);
    return { ...at, top: y(at.top) };
  };
  // A mark on cells that scroll is cut where the frozen rows and columns (and the headings) begin, so it passes under
  // them as Excel's selection does, never over the frozen pane.
  const hiddenOf = (range: SheetRange, at: { left: number; top: number }) => {
    const minX = view.left + ROW_HEAD_W + (range.left > freezeCols ? frozenW : 0);
    const minY = y(view.top + HEAD_H + (range.top > freezeRows ? frozenH : 0));
    return { left: Math.max(0, minX - at.left), top: Math.max(0, minY - at.top) };
  };
  const clipOf = (range: SheetRange, at: { left: number; top: number }): string | undefined => {
    const { left, top } = hiddenOf(range, at);
    return left > 0 || top > 0 ? `inset(${top}px 0 0 ${left}px)` : undefined;
  };
  const styleOf = (cell: SheetCell | undefined): SheetStyle | undefined => (cell?.s !== undefined ? styles[cell.s] : undefined);
  const layer = (r: number, c: number) => (r <= freezeRows && c <= freezeCols ? 4 : r <= freezeRows || c <= freezeCols ? 3 : undefined);

  // Merged ranges in view are drawn once, over the cells they cover.
  const merges = sheet.data.merges.filter((m) => m.top <= maxRow && m.bottom >= minRow && m.left <= maxCol && m.right >= minCol);
  const covered = new Set<number>();
  for (const m of merges) {
    for (const r of rowList) {
      if (r < m.top || r > m.bottom) continue;
      for (const c of colList) if (c >= m.left && c <= m.right) covered.add(keyOf(r, c));
    }
  }

  // Text that is not wrapped runs over into empty neighbours, as far as it is estimated to reach; the gridlines it
  // crosses are not drawn.
  const isEmpty = (r: number, c: number) => {
    const cell = sheet.cells.get(keyOf(r, c));
    return (cell === undefined || (cell.text === '' && !cell.noResult)) && !covered.has(keyOf(r, c)) && sheet.mergeAt.get(keyOf(r, c)) === undefined;
  };
  const spills = new Map<number, { left: number; right: number }>();
  const noRightLine = new Set<number>();
  for (const r of rowList) {
    if (rowAxis.hidden(r)) continue;
    for (const c of colList) {
      const cell = sheet.cells.get(keyOf(r, c));
      if (cell === undefined || cell.text === '' || cell.kind === 'n' || covered.has(keyOf(r, c))) continue;
      const style = styleOf(cell);
      if (style?.align?.wrap || style?.align?.shrink || style?.align?.rotation !== undefined) continue;
      const h = cellCss(cell, style, base).textAlign;
      const sizePx = style?.font?.sizePx ?? base.sizePx;
      const need = cell.text.length * sizePx * 0.55 + 2 * 3 - colAxis.size(c);
      if (need <= 0) continue;
      const toRight = h === 'left' ? need : h === 'center' ? need / 2 : 0;
      const toLeft = h === 'right' ? need : h === 'center' ? need / 2 : 0;
      let right = 0;
      for (let n = c + 1, got = 0; got < toRight && n <= Math.min(sheet.cols, c + SPILL_MAX) && isEmpty(r, n); n += 1) {
        got += colAxis.size(n);
        right += colAxis.size(n);
        noRightLine.add(keyOf(r, n - 1));
      }
      let left = 0;
      for (let n = c - 1, got = 0; got < toLeft && n >= Math.max(1, c - SPILL_MAX) && isEmpty(r, n); n -= 1) {
        got += colAxis.size(n);
        left += colAxis.size(n);
        noRightLine.add(keyOf(r, n));
      }
      if (left > 0 || right > 0) spills.set(keyOf(r, c), { left, right });
    }
  }

  const drawCell = (r: number, c: number, range: SheetRange | null, key: string) => {
    const cell = sheet.cells.get(keyOf(r, c));
    const style = styleOf(cell);
    const at = box(range ?? { top: r, left: c, bottom: r, right: c });
    const css = cellCss(cell, style, base);
    const spill = range === null ? spills.get(keyOf(r, c)) : undefined;
    const z = spill ? (layer(r, c) ?? 1) : layer(r, c);
    const lineRight = gridLines && !noRightLine.has(keyOf(r, c)) ? GRIDLINE : undefined;
    const lineBottom = gridLines ? GRIDLINE : undefined;
    // A number or a date wider than its cell shows "####" across it, as Excel does; never a cut-off value.
    const hashes = cell?.kind === 'n' && !style?.align?.wrap && !style?.align?.shrink && style?.align?.rotation === undefined ? numberFillText(cell.text, css, at.width) : null;
    const content = hashes ?? cellContent(cell);
    const turned = textCss(style, at.width, cell?.text ?? '', style?.font?.sizePx ?? base.sizePx);
    const text = turned ? <span style={turned}>{content}</span> : content;
    return (
      <div
        key={key}
        data-sheet-r={r}
        data-sheet-c={c}
        data-sheet-cell={range === null ? cellName(r, c) : formatRange(range)}
        {...(range !== null ? { 'data-sheet-merged': '' } : {})}
        title={cellTitle(cell)}
        className={cn('absolute box-border', spill ? 'overflow-visible' : 'overflow-hidden', cell?.link && 'underline decoration-dotted')}
        style={{
          borderRight: lineRight,
          borderBottom: lineBottom,
          ...css,
          ...(z !== undefined && css.backgroundColor === undefined ? { backgroundColor: PAPER } : {}),
          ...(range !== null && css.backgroundColor === undefined ? { backgroundColor: PAPER } : {}),
          position: 'absolute',
          ...at,
          zIndex: z,
        }}
      >
        {spill ? (
          <span
            className="pointer-events-none absolute overflow-hidden"
            style={{
              top: 0,
              bottom: 0,
              left: -spill.left,
              right: -spill.right,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: css.justifyContent,
              paddingLeft: css.paddingLeft,
              paddingRight: css.paddingRight,
            }}
            data-sheet-spill=""
          >
            {text}
          </span>
        ) : (
          text
        )}
      </div>
    );
  };

  // A cell whose text runs over its neighbours is drawn after them: in a frozen pane every cell has the same layer
  // and an opaque paper, so a neighbour drawn later would cover the text.
  const cellNodes: ReactNode[] = [];
  const spillNodes: ReactNode[] = [];
  for (const r of rowList) {
    if (rowAxis.hidden(r)) continue;
    for (const c of colList) {
      if (colAxis.hidden(c) || covered.has(keyOf(r, c))) continue;
      (spills.has(keyOf(r, c)) ? spillNodes : cellNodes).push(drawCell(r, c, null, `${r}:${c}`));
    }
  }
  cellNodes.push(...spillNodes);
  for (const m of merges) cellNodes.push(drawCell(m.top, m.left, m, `m${m.top}:${m.left}`));

  const heading = { backgroundColor: HEADING_BG, color: HEADING_TEXT, borderRight: '1px solid #D4D4D4', borderBottom: '1px solid #D4D4D4' } as const;
  const headers: ReactNode[] = [];
  for (const c of colList) {
    const letter = cellName(1, c).replace(/\d+$/u, '');
    const left = ROW_HEAD_W + colAxis.start(c) + (c <= freezeCols ? view.left : 0);
    if (colAxis.hidden(c)) {
      // A hidden column: a thin double line where it would be, as Excel draws it.
      headers.push(
        <div
          key={`hc${c}`}
          data-sheet-hidden-col={letter}
          title={`Column ${letter} is hidden`}
          className="absolute box-border"
          style={{ left: left - 2, top: y(view.top), width: 4, height: HEAD_H, borderLeft: '1px solid #7F7F7F', borderRight: '1px solid #7F7F7F', backgroundColor: HEADING_BG, zIndex: 6 }}
        />,
      );
      continue;
    }
    headers.push(
      <div
        key={`h${c}`}
        data-sheet-col-head={letter}
        className="absolute box-border text-center text-[11px]"
        style={{ ...heading, left, top: y(view.top), width: colAxis.size(c), height: HEAD_H, lineHeight: `${HEAD_H - 1}px`, zIndex: c <= freezeCols ? 6 : 5 }}
      >
        {letter}
      </div>,
    );
  }
  for (const r of rowList) {
    const top = y(HEAD_H + rowAxis.start(r) + (r <= freezeRows ? view.top : 0));
    if (rowAxis.hidden(r)) {
      headers.push(
        <div
          key={`hr${r}`}
          data-sheet-hidden-row={r}
          title={`Row ${r} is hidden`}
          className="absolute box-border"
          style={{ left: view.left, top: top - 2, width: ROW_HEAD_W, height: 4, borderTop: '1px solid #7F7F7F', borderBottom: '1px solid #7F7F7F', backgroundColor: HEADING_BG, zIndex: 6 }}
        />,
      );
      continue;
    }
    headers.push(
      <div
        key={`r${r}`}
        data-sheet-row-head={r}
        className="absolute box-border flex items-center justify-end pr-1.5 text-[11px]"
        style={{ ...heading, left: view.left, top, width: ROW_HEAD_W, height: rowAxis.size(r), zIndex: r <= freezeRows ? 6 : 5 }}
      >
        {r}
      </div>,
    );
  }
  if (freezeRows > 0) {
    headers.push(
      <div key="fr" data-sheet-freeze-line="rows" className="pointer-events-none absolute" style={{ left: view.left, top: y(view.top + HEAD_H + frozenH - 1), width: Math.max(view.width, ROW_HEAD_W + colAxis.total), height: 1, backgroundColor: FREEZE_LINE, zIndex: 5 }} />,
    );
  }
  if (freezeCols > 0) {
    headers.push(
      <div key="fc" data-sheet-freeze-line="cols" className="pointer-events-none absolute" style={{ left: view.left + ROW_HEAD_W + frozenW - 1, top: y(view.top), width: 1, height: Math.min(view.height, HEAD_H + rowAxis.total), backgroundColor: FREEZE_LINE, zIndex: 5 }} />,
    );
  }

  const onSheet = restored.filter((c) => c.anchor!.sheet === sheet.data.name);
  const focus = range !== null ? sheet.cells.get(keyOf(range.top, range.left)) : undefined;

  return (
    <div className={cn('flex h-full min-h-[240px] w-full min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background', className)} data-sheet-viewer="">
      <div className="flex min-h-8 items-center gap-2 border-b border-border px-2 text-xs">
        <span className="min-w-[4rem] font-mono text-muted-foreground">{range !== null ? formatRange(range) : ''}</span>
        <span className="min-w-0 flex-1 truncate font-mono" data-sheet-formula-bar="">
          {focus?.formula ?? focus?.text ?? ''}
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
          {/* Everything is placed in the sheet's own px less `origin`; on a sheet scrolling scaled, this layer moves it into the scroller's. */}
          <div className="absolute left-0 w-full" style={{ top: origin - view.shift }} data-sheet-layer="">
          {cellNodes}
          {onSheet.map(({ ann, anchor, number }) => {
            const bounds = rangeBounds(anchor!.range)!;
            const mark = box(bounds);
            const selected = ann.id === selectedAnnotationId;
            // The badge goes inside the range, in the top corner its text leaves free: the left one over a number (right
            // aligned) or an empty cell, the right one over text. It never covers a neighbour or another mark.
            const first = sheet.cells.get(keyOf(bounds.top, bounds.left));
            const badgeLeft = !first?.text || cellAlign(first, styleOf(first)) !== 'left';
            // Part of the range scrolled under a frozen pane: the badge moves to the corner still in view.
            const hidden = hiddenOf(bounds, mark);
            return (
              <div key={ann.id} className="pointer-events-none absolute" style={{ ...mark, zIndex: 4, clipPath: clipOf(bounds, mark) }} data-sheet-mark={number}>
                <div
                  className="absolute inset-0 box-border"
                  style={{ border: `${selected ? 3 : 2}px solid ${MARK}`, backgroundColor: selected ? MARK_SELECTED_FILL : MARK_SOFT }}
                />
                <button
                  type="button"
                  data-sheet-badge={number}
                  data-sheet-badge-at={badgeLeft ? 'left' : 'right'}
                  aria-label={`Comment ${number}`}
                  className={cn(
                    'pointer-events-auto absolute top-0 flex h-3 min-w-3 items-center justify-center px-0.5 text-[8px] font-semibold leading-none text-white',
                    badgeLeft ? 'left-0 rounded-br' : 'right-0 rounded-bl',
                  )}
                  style={{ backgroundColor: MARK, top: hidden.top, left: badgeLeft ? hidden.left : undefined }}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={() => onSelectAnnotation?.(ann.id)}
                >
                  {number}
                </button>
              </div>
            );
          })}
          {range !== null && (
            <div
              ref={setSelectionEl}
              className="pointer-events-none absolute border-2 border-primary bg-primary/10"
              style={{ ...box(range), zIndex: 4, clipPath: clipOf(range, box(range)) }}
              data-sheet-selection=""
            />
          )}
          {headers}
          <div className="absolute box-border" style={{ ...heading, left: view.left, top: y(view.top), width: ROW_HEAD_W, height: HEAD_H, zIndex: 7 }} />
          </div>
        </div>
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

