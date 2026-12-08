/**
 * A spreadsheet (`.xlsx`, `.xlsm`) shown as a grid you comment on.
 *
 * The file is read by the host's reader (`utils/sheet.ts`, a worker running
 * `sheetModel.ts`); this component only draws plain data, as React text:
 * each cell's display text (a formula's cached value, never calculated), the
 * formula on hover, a hyperlink's target as text, merged cells, one tab per
 * sheet with hidden sheets marked, and a "Contains macros (not run)" badge.
 * Only the rows and columns in view are drawn (fixed row height).
 *
 * Click a cell, or drag over a range, and the composer opens beside it; a
 * comment becomes an `Annotation` with `sheetAnchor` (`@plannotator/core/sheet-anchor`),
 * `blockId: "sheet"` and offsets 0. Comments restored on the sheet show a
 * numbered badge on their cells; every comment's verdict goes to
 * `onRestoreReport`, so the host's "Unanchored" chip works as for text.
 *
 * A file that cannot be shown (too big, encrypted, a zip bomb, too many cells,
 * unreadable, no reader registered) renders the host's `renderFallback` (its
 * download card).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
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
import { SPREADSHEET_MAX_BYTES } from '@plannotator/core/spreadsheet-file';
import { cn } from '../../lib/utils';
import { AnnotationType, type Annotation } from '../../types';
import type { AnnotationRestoreReport } from '../../hooks/useAnnotationHighlighter';
import { holdsImeEscape, isCommentSubmitKey } from '../../utils/commentSubmitKey';
import { loadSheetParser, sheetsOn } from '../../utils/sheet';
import { Button } from '../ui/button';
import type { SheetCell, SheetData, SheetFallbackReason, SheetMerge, SheetParseResult } from './sheetModel';

export interface SheetViewerProps {
  /** The file's bytes. Never detached: the reader gets a copy. */
  data: ArrayBuffer | Uint8Array;
  /** The document's annotations; the viewer keeps the ones with a `sheetAnchor`. */
  annotations?: readonly Annotation[];
  selectedAnnotationId?: string | null;
  onSelectAnnotation?: (id: string | null) => void;
  /** A comment written on cells. Absent (or `readOnly`): cells select, no composer opens. */
  onAddAnnotation?: (annotation: Annotation) => void;
  /** Every sheet comment as `attempted`, the ones that land on no cell as `unanchored`. */
  onRestoreReport?: (report: AnnotationRestoreReport) => void;
  readOnly?: boolean;
  /** What to show when the file cannot be shown (the host's download card). */
  renderFallback?: (reason: SheetFallbackReason) => ReactNode;
  className?: string;
}

const ROW_H = 24;
const COL_W = 104;
const HEAD_H = 24;
const ROW_HEAD_W = 52;
const OVERSCAN = 4;
/** The most rows the grid scrolls through: past this a browser cannot size the page. */
const MAX_GRID_ROWS = 500_000;
const FALLBACK_VIEW = { width: 960, height: 480 };

const REASON_WORDS: Record<SheetFallbackReason, string> = {
  'too-large': 'The file is larger than 16 MB.',
  encrypted: 'The file is encrypted (or an old .xls).',
  'not-a-zip': 'The file is not an Excel workbook.',
  'not-a-workbook': 'The file is not an Excel workbook.',
  'too-many-entries': 'The file has too many parts to read safely.',
  'too-big': 'The file unpacks to more than can be read safely.',
  'too-many-cells': 'The sheet has too many cells to show.',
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
}

const keyOf = (r: number, c: number) => (r - 1) * 16_384 + (c - 1);

function indexSheet(data: SheetData): IndexedSheet {
  const cells = new Map<number, SheetCell>();
  for (const cell of data.cells) cells.set(keyOf(cell.r, cell.c), cell);
  const mergeAt = new Map<number, SheetMerge>();
  for (const m of data.merges) mergeAt.set(keyOf(m.top, m.left), m);
  return {
    data,
    cells,
    mergeAt,
    target: { name: data.name, rows: data.rows, cols: data.cols, text: (r, c) => cells.get(keyOf(r, c))?.text ?? '' },
    rows: Math.min(Math.max(data.rows, 1), MAX_GRID_ROWS),
    cols: Math.max(data.cols, 1),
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
  const row = headerText(sheet, 'row', range.top, range.left);
  const col = headerText(sheet, 'col', range.top, range.left);
  const anchor: SheetAnchor = {
    v: 1,
    sheet: name,
    range: ref,
    fingerprint: sheetFingerprint(top?.text ?? ''),
    ...(row !== undefined || col !== undefined ? { headers: { ...(row ? { row } : {}), ...(col ? { col } : {}) } } : {}),
    ...(top?.formula ? { formula: top.formula } : {}),
  };
  return { anchor, originalText: sheetOriginalText(name, ref, values) };
}

function newAnnotationId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function boxOf(range: SheetRange): { left: number; top: number; width: number; height: number } {
  return {
    left: ROW_HEAD_W + (range.left - 1) * COL_W,
    top: HEAD_H + (range.top - 1) * ROW_H,
    width: (range.right - range.left + 1) * COL_W,
    height: (range.bottom - range.top + 1) * ROW_H,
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
      <span className="italic text-muted-foreground" data-sheet-no-result="">
        {cell.formula}
      </span>
    );
  }
  return cell?.text ?? '';
}

/** The comment box's width and its height, for keeping it inside the grid's view. */
const COMPOSER_W = 288;
const COMPOSER_H = 148;
const COMPOSER_GAP = 4;

interface Selection {
  readonly sheet: number;
  readonly a: { r: number; c: number };
  readonly b: { r: number; c: number };
}

export function SheetViewer({
  data,
  annotations,
  selectedAnnotationId = null,
  onSelectAnnotation,
  onAddAnnotation,
  onRestoreReport,
  readOnly = false,
  renderFallback,
  className,
}: SheetViewerProps) {
  const [result, setResult] = useState<SheetParseResult | null>(null);

  useEffect(() => {
    let live = true;
    setResult(null);
    const settle = (next: SheetParseResult) => {
      if (live) setResult(next);
    };
    if (data.byteLength > SPREADSHEET_MAX_BYTES) settle({ ok: false, reason: 'too-large' });
    else if (!sheetsOn()) settle({ ok: false, reason: 'no-reader' });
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

  // The view: only the rows and columns in it are drawn.
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ top: 0, left: 0, ...FALLBACK_VIEW });
  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (el === null) return;
    setView({
      top: el.scrollTop,
      left: el.scrollLeft,
      width: el.clientWidth || FALLBACK_VIEW.width,
      height: el.clientHeight || FALLBACK_VIEW.height,
    });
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
    el.scrollTop = to.top;
    el.scrollLeft = to.left;
    measure();
  }, [measure, shownSheet]);
  useEffect(() => {
    const el = scrollerRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, sheet]);

  const [selection, setSelection] = useState<Selection | null>(null);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState('');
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
      if (canComment) {
        setDraft('');
        setComposing(true);
      }
    };
    document.addEventListener('mouseup', up);
    return () => document.removeEventListener('mouseup', up);
  }, [canComment]);

  const cancel = useCallback(() => {
    setComposing(false);
    setDraft('');
  }, []);

  const submit = useCallback(() => {
    if (sheet === undefined || range === null || onAddAnnotation === undefined) return;
    const text = draft.trim();
    if (text === '') return;
    const { anchor, originalText } = anchorFor(sheet, range);
    onAddAnnotation({
      id: newAnnotationId(),
      blockId: SHEET_BLOCK_ID,
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.COMMENT,
      text,
      originalText,
      createdA: Date.now(),
      sheetAnchor: anchor,
    });
    setComposing(false);
    setDraft('');
    setSelection(null);
  }, [draft, onAddAnnotation, range, sheet]);

  const onComposerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (holdsImeEscape(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    if (isCommentSubmitKey(event, true)) {
      event.preventDefault();
      submit();
    }
  };

  // A comment selected in the panel: its sheet comes up and its cells into view.
  useEffect(() => {
    if (selectedAnnotationId === null) return;
    const hit = restored.find((c) => c.ann.id === selectedAnnotationId);
    if (hit === undefined || hit.anchor === null) return;
    const index = sheets.findIndex((s) => s.data.name === hit.anchor!.sheet);
    if (index === -1) return;
    const bounds = rangeBounds(hit.anchor.range);
    const to = bounds === null ? null : { top: Math.max(0, (bounds.top - 3) * ROW_H), left: Math.max(0, (bounds.left - 2) * COL_W) };
    const el = scrollerRef.current;
    if (index !== active) {
      // The sheet changes first; its cells are scrolled to once it is drawn.
      pendingScroll.current = to;
      setActive(index);
    } else if (to !== null && el !== null) {
      el.scrollTop = to.top;
      el.scrollLeft = to.left;
      measure();
    }
    // Only a newly selected comment moves the view, not a tab the person picked after it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, restored, selectedAnnotationId, sheets]);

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

  const firstRow = Math.max(1, Math.floor(view.top / ROW_H) + 1 - OVERSCAN);
  const lastRow = Math.min(sheet.rows, Math.ceil((view.top + view.height) / ROW_H) + OVERSCAN);
  const firstCol = Math.max(1, Math.floor(view.left / COL_W) + 1 - OVERSCAN);
  const lastCol = Math.min(sheet.cols, Math.ceil((view.left + view.width) / COL_W) + OVERSCAN);

  // Merged ranges in view are drawn once, over the cells they cover.
  const merges = sheet.data.merges.filter((m) => m.top <= lastRow && m.bottom >= firstRow && m.left <= lastCol && m.right >= firstCol);
  const covered = new Set<number>();
  for (const m of merges) {
    for (let r = Math.max(m.top, firstRow); r <= Math.min(m.bottom, lastRow); r += 1) {
      for (let c = Math.max(m.left, firstCol); c <= Math.min(m.right, lastCol); c += 1) covered.add(keyOf(r, c));
    }
  }

  const cellNodes: ReactNode[] = [];
  for (let r = firstRow; r <= lastRow; r += 1) {
    for (let c = firstCol; c <= lastCol; c += 1) {
      if (covered.has(keyOf(r, c))) continue;
      const cell = sheet.cells.get(keyOf(r, c));
      cellNodes.push(
        <div
          key={`${r}:${c}`}
          data-sheet-r={r}
          data-sheet-c={c}
          data-sheet-cell={cellName(r, c)}
          title={cellTitle(cell)}
          className={cn('absolute overflow-hidden whitespace-nowrap border-b border-r border-border/60 px-1.5 text-xs leading-6', cell?.link && 'underline decoration-dotted')}
          style={{ left: ROW_HEAD_W + (c - 1) * COL_W, top: HEAD_H + (r - 1) * ROW_H, width: COL_W, height: ROW_H }}
        >
          {cellContent(cell)}
        </div>,
      );
    }
  }
  for (const m of merges) {
    const cell = sheet.cells.get(keyOf(m.top, m.left));
    const box = boxOf(m);
    cellNodes.push(
      <div
        key={`m${m.top}:${m.left}`}
        data-sheet-r={m.top}
        data-sheet-c={m.left}
        data-sheet-cell={formatRange(m)}
        data-sheet-merged=""
        title={cellTitle(cell)}
        className="absolute flex items-center justify-center overflow-hidden whitespace-nowrap border-b border-r border-border/60 bg-background px-1.5 text-xs"
        style={box}
      >
        {cellContent(cell)}
      </div>,
    );
  }

  const headers: ReactNode[] = [];
  for (let c = firstCol; c <= lastCol; c += 1) {
    headers.push(
      <div
        key={`h${c}`}
        className="absolute border-b border-r border-border bg-muted text-center text-[11px] leading-6 text-muted-foreground"
        style={{ left: ROW_HEAD_W + (c - 1) * COL_W, top: view.top, width: COL_W, height: HEAD_H }}
      >
        {cellName(1, c).replace(/\d+$/u, '')}
      </div>,
    );
  }
  for (let r = firstRow; r <= lastRow; r += 1) {
    headers.push(
      <div
        key={`r${r}`}
        className="absolute border-b border-r border-border bg-muted pr-1.5 text-right text-[11px] leading-6 text-muted-foreground"
        style={{ left: view.left, top: HEAD_H + (r - 1) * ROW_H, width: ROW_HEAD_W, height: ROW_H }}
      >
        {r}
      </div>,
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
          <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground" data-sheet-macros="">
            Contains macros (not run)
          </span>
        )}
      </div>
      <div ref={scrollerRef} className="relative min-h-0 flex-1 overflow-auto" onScroll={measure}>
        <div
          className="relative select-none"
          style={{ width: ROW_HEAD_W + sheet.cols * COL_W, height: HEAD_H + sheet.rows * ROW_H }}
          onMouseDown={onMouseDown}
          onMouseOver={onMouseOver}
        >
          {cellNodes}
          {onSheet.map(({ ann, anchor, number }) => {
            const bounds = rangeBounds(anchor!.range)!;
            const box = boxOf(bounds);
            const selected = ann.id === selectedAnnotationId;
            return (
              <div key={ann.id} className="pointer-events-none absolute" style={box}>
                <div className={cn('absolute inset-0 border-2', selected ? 'border-primary' : 'border-primary/40')} />
                <button
                  type="button"
                  data-sheet-badge={number}
                  aria-label={`Comment ${number}`}
                  className={cn(
                    'pointer-events-auto absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold',
                    selected ? 'bg-primary text-primary-foreground' : 'bg-primary/80 text-primary-foreground',
                  )}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={() => onSelectAnnotation?.(ann.id)}
                >
                  {number}
                </button>
              </div>
            );
          })}
          {range !== null && <div className="pointer-events-none absolute border-2 border-primary bg-primary/10" style={boxOf(range)} data-sheet-selection="" />}
          {headers}
          <div className="absolute border-b border-r border-border bg-muted" style={{ left: view.left, top: view.top, width: ROW_HEAD_W, height: HEAD_H }} />
          {composing && range !== null && (
            <div
              className="absolute z-10 rounded-md border border-border bg-popover p-2 text-popover-foreground shadow-lg"
              style={composerPlace(boxOf(range), view)}
              data-sheet-composer=""
              onMouseDown={(event) => event.stopPropagation()}
            >
              <div className="mb-1 truncate text-xs text-muted-foreground">{anchorFor(sheet, range).originalText}</div>
              <textarea
                autoFocus
                rows={3}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onComposerKey}
                placeholder="Comment on these cells"
                className="w-full resize-none rounded border border-border bg-background p-1.5 text-sm outline-none focus:border-primary"
              />
              <div className="mt-1.5 flex justify-end gap-1.5">
                <Button type="button" size="sm" variant="ghost" onClick={cancel}>
                  Cancel
                </Button>
                <Button type="button" size="sm" disabled={draft.trim() === ''} onClick={submit}>
                  Comment
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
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
}

/**
 * Where the comment box goes: under the selection, moved left so it ends inside the grid's view (a right-hand column),
 * and above the selection when below would leave the view and above has room. Never left of the view.
 */
function composerPlace(box: { left: number; top: number; width: number; height: number }, view: { left: number; top: number; width: number; height: number }) {
  const width = Math.min(COMPOSER_W, Math.max(160, view.width - 2 * COMPOSER_GAP));
  const left = Math.max(view.left + COMPOSER_GAP, Math.min(box.left, view.left + view.width - width - COMPOSER_GAP));
  const below = box.top + box.height + COMPOSER_GAP;
  const above = box.top - COMPOSER_H - COMPOSER_GAP;
  const top = below + COMPOSER_H > view.top + view.height && above >= view.top + HEAD_H ? above : below;
  return { left, top, width };
}
