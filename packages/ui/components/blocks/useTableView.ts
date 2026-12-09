import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { PHONE_QUERY } from '../inbox-thread/field/phone';
import { chooseTableView, tableNeed, type TableShape, type TableView } from './tableShape';

function matchesPhone(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches;
}

/** Whether the window is a phone (PHONE_QUERY), read before the first paint and kept current. */
export function usePhoneQuery(): boolean {
  const [phone, setPhone] = useState(matchesPhone);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(PHONE_QUERY);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return phone;
}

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
 * Which view a table takes: the grid off a phone; on a phone, from its shape and whether its grid fits the column.
 * Decided in a layout effect, so the first paint is already the right view, and again whenever the column's width
 * changes (rotation, a resized window, a pane opening) or the window stops or starts being a phone.
 * `key` is the table's source: a new table is measured anew.
 */
export function useTableView(
  frameRef: RefObject<HTMLElement | null>,
  tableRef: RefObject<HTMLTableElement | null>,
  shape: TableShape,
  key: string,
): TableView {
  const phone = usePhoneQuery();
  const [state, setState] = useState<{ key: string; view: TableView }>({ key, view: 'grid' });
  const view: TableView = phone && state.key === key ? state.view : 'grid';
  const viewRef = useRef(view);
  viewRef.current = view;
  const need = useRef<{ key: string; px: number } | null>(null);

  useLayoutEffect(() => {
    if (!phone) {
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
      const next = chooseTableView(need.current!.px, width, shape);
      if (next !== viewRef.current) setState({ key, view: next });
    };
    judge();
    const ro = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (frame.clientWidth !== lastWidth) judge();
        })
      : null;
    ro?.observe(frame);
    let live = true;
    // A web font that arrives after the first paint changes the grid's words' widths: judge once more.
    document.fonts?.ready.then(() => {
      if (live && viewRef.current === 'grid') judge();
    }).catch(() => {});
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [phone, key, view, shape, frameRef, tableRef]);

  return view;
}
