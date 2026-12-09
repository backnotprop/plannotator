import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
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
  const s = table.style;
  const width = s.width;
  const minWidth = s.minWidth;
  s.width = '0px';
  s.minWidth = '0px';
  try {
    const min = table.getBoundingClientRect().width;
    const head = table.rows[0];
    const em = parseFloat(getComputedStyle(table).fontSize) || 14;
    const cols = sentenceColumns.map((j) => head?.cells[j]?.getBoundingClientRect().width ?? 0);
    return tableNeed(min, cols, em);
  } finally {
    s.width = width;
    s.minWidth = minWidth;
  }
}

/**
 * Which view a table takes: the grid on a wide window; below 1024 px (TABLE_QUERY), from its shape and whether its
 * grid fits the column. Decided in a layout effect, so the first paint is already the right view, and again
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
    const judge = () => {
      const width = frame.clientWidth;
      if (width <= 0) return;
      // The grid is drawn: measure it (cheap, and fonts may have changed it). Not drawn and not yet measured
      // (a new table): draw the grid first; this effect runs again and measures it before the paint.
      if (viewRef.current === 'grid') need.current = { key, px: measureTableNeed(table, shape.sentenceColumns) };
      else if (need.current?.key !== key) {
        setState({ key, view: 'grid' });
        return;
      }
      lastWidth = width;
      const next = chooseTableView(need.current!.px, width, shape, viewRef.current);
      if (next !== viewRef.current) setState({ key, view: next });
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
    let live = true;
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
      ro?.disconnect();
    };
  }, [narrow, key, view, shape, frameRef, tableRef]);

  return view;
}
