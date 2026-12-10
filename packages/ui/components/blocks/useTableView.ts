import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { PHONE_QUERY } from '../inbox-thread/field/phone';
import { chooseTableView, tableNeed, FIT_TOLERANCE_PX, type TableShape, type TableView } from './tableShape';

/**
 * Where a table that does not fit takes another view (scroll or blocks): below 1024 px, a phone and a tablet. The
 * Inbox keeps a table cell's inline code whole at every width (inbox.css, "Inline code in a table cell"), so a
 * column of paths can no longer shrink to fit: below this width the table changes view, above it the grid scrolls
 * in its own scroller with a fade (TableScroll's useGridEdges); tableCodeWrap.test.ts holds the two together.
 */
export const TABLE_QUERY = '(max-width: 1023px)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/** Whether the window matches `query`, read before the first paint and kept current. */
export function useMediaQuery(query: string): boolean {
  const [on, setOn] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const read = () => setOn(mq.matches);
    read();
    mq.addEventListener?.('change', read);
    return () => mq.removeEventListener?.('change', read);
  }, [query]);
  return on;
}

/** Whether the window is a phone (PHONE_QUERY): the opened table takes the whole screen. */
export const usePhoneQuery = () => useMediaQuery(PHONE_QUERY);

/**
 * The grid's need, in px, measured on the drawn grid: shrunk for one synchronous layout to its narrowest
 * (width 0 gives a table its min-content width: every column at its longest word), then put back. Nothing is
 * painted in between. The number does not depend on the column's width, so it holds after a rotation.
 */
export function measureTableNeed(table: HTMLTableElement, sentenceColumns: number[]): number {
  return measureTableNeeds([{ table, sentenceColumns }])[0]!;
}

/**
 * Many grids' needs in one synchronous layout: every grid is shrunk first, then all are read, then all are put
 * back. Shrinking and reading one table at a time forced a style and layout pass per table.
 */
function measureTableNeeds(grids: { table: HTMLTableElement; sentenceColumns: number[] }[]): number[] {
  const kept = grids.map(({ table }) => [table.style.width, table.style.minWidth] as const);
  for (const { table } of grids) {
    table.style.width = '0px';
    table.style.minWidth = '0px';
  }
  try {
    return grids.map(({ table, sentenceColumns }) => {
      const min = table.getBoundingClientRect().width;
      const head = table.rows[0];
      const em = parseFloat(getComputedStyle(table).fontSize) || 14;
      const cols = sentenceColumns.map((j) => head?.cells[j]?.getBoundingClientRect().width ?? 0);
      return tableNeed(min, cols, em);
    });
  } finally {
    grids.forEach(({ table }, i) => {
      table.style.width = kept[i]![0];
      table.style.minWidth = kept[i]![1];
    });
  }
}

interface Judgement {
  frame: HTMLElement;
  table: HTMLTableElement;
  sentenceColumns: number[];
  /** Whether the grid is drawn now, so its need can be measured. */
  grid: () => boolean;
  /** The column's width and, when the grid was measured, its need. */
  done: (width: number, need: number | null) => void;
}

const asked = new Set<Judgement>();
let judging = false;

/**
 * Every table that asks in the same task is judged together, in a microtask (still before the paint): all the
 * columns' widths are read, then all the grids measured, then every view is set in one synchronous render. A
 * document with thirty tables forces two layouts instead of about sixty.
 */
function askJudgement(j: Judgement): () => void {
  if (!judging) queueMicrotask(judgeAll);
  judging = true;
  asked.add(j);
  return () => asked.delete(j);
}

function judgeAll(): void {
  judging = false;
  const all = [...asked];
  if (!all.length) return;
  asked.clear();
  const widths = all.map((j) => j.frame.clientWidth);
  const grids = all.filter((j, i) => widths[i]! > 0 && j.grid());
  const needs = new Map<Judgement, number>();
  if (grids.length) measureTableNeeds(grids).forEach((px, i) => needs.set(grids[i]!, px));
  flushSync(() => all.forEach((j, i) => j.done(widths[i]!, needs.get(j) ?? null)));
}

/**
 * Which view a table takes: the grid on a wide window; below 1024 px (TABLE_QUERY), from its shape and whether its
 * grid fits the column. Asked for in a layout effect and decided in the microtask after it, together with every
 * other table (askJudgement), so the first paint is already the right view; and again
 * whenever the column's width changes (rotation, a resized window, a pane opening), the grid itself grows past the
 * column (a picture in a cell that loads late), or the window crosses 1024 px.
 * `key` is the table's source: a new table is measured anew.
 */
export function useTableView(
  frameRef: RefObject<HTMLElement | null>,
  tableRef: RefObject<HTMLTableElement | null>,
  shape: TableShape,
  key: string,
): TableView {
  const narrow = useMediaQuery(TABLE_QUERY);
  const [state, setState] = useState<{ key: string; view: TableView }>({ key, view: 'grid' });
  const view: TableView = narrow && state.key === key ? state.view : 'grid';
  const viewRef = useRef(view);
  viewRef.current = view;
  const need = useRef<{ key: string; px: number } | null>(null);
  // Fonts are waited for once per table (its source), not on every run of the effect.
  const fontsFor = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!narrow) {
      if (state.view !== 'grid') setState({ key, view: 'grid' });
      return;
    }
    const frame = frameRef.current;
    const table = tableRef.current;
    if (!frame || !table) return;
    let lastWidth = -1;
    let live = true;
    let cancel = () => {};
    // Judged with every other table that asks in this task (askJudgement), before the paint.
    const judge = () => {
      cancel();
      cancel = askJudgement({
        frame,
        table,
        sentenceColumns: shape.sentenceColumns,
        grid: () => viewRef.current === 'grid',
        done: (width, px) => {
          if (!live || width <= 0) return;
          // The grid is drawn: it was measured (cheap, and fonts may have changed it). Not drawn and not yet
          // measured (a new table): draw the grid first; this effect runs again and measures it before the paint.
          if (px !== null) need.current = { key, px };
          else if (need.current?.key !== key) {
            setState({ key, view: 'grid' });
            return;
          }
          lastWidth = width;
          const next = chooseTableView(need.current!.px, width, shape, viewRef.current);
          if (next !== viewRef.current) setState({ key, view: next });
        },
      });
    };
    judge();
    const ro = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (frame.clientWidth !== lastWidth) judge();
          // The grid grew past its column on its own (a picture in a cell loaded): judge it again.
          else if (viewRef.current === 'grid' && table.getBoundingClientRect().width > frame.clientWidth + FIT_TOLERANCE_PX) judge();
        })
      : null;
    ro?.observe(frame);
    ro?.observe(table);
    // A web font that arrives after the first paint changes the grid's words' widths: judge once more.
    if (fontsFor.current !== key && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!live) return;
        fontsFor.current = key;
        if (viewRef.current === 'grid') judge();
      }).catch(() => {});
    }
    return () => {
      live = false;
      cancel();
      ro?.disconnect();
    };
  }, [narrow, key, view, shape, frameRef, tableRef]);

  return view;
}
