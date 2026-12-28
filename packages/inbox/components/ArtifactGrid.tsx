import { useGridSize } from './ArtifactSize';
import { memo, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';

interface Layout {
  columns: number;
  stride: number;
  top: number;
  height: number;
  previousEnd: number | null;
  scroll: number;
  view: number;
  /** Nothing but the scroller's padding below it. */
  last: boolean;
}

/** Keep one extra row for arrows and for a scroll between paints. */
export function gridRange(count: number, columns: number, stride: number, offset: number, view: number) {
  const first = Math.max(0, Math.floor(offset / stride) - 1);
  const last = Math.max(0, Math.ceil((offset + view) / stride) + 1);
  return { start: Math.min(count, first * columns), end: Math.min(count, last * columns) };
}

/** Reflow around the first fully visible row; at the end, around the last. Leave the heading in place at the top. */
export function gridPlace(old: Layout, next: Layout, count: number): number | null {
  const offset = old.scroll - old.top;
  if (offset >= old.height) return null;
  if (offset <= 0) {
    // In the gap or heading between groups, keep the next file at the same inset.
    return old.previousEnd !== null && old.scroll >= old.previousEnd ? next.top + offset : null;
  }
  const below = old.scroll + old.view - old.top - old.height;
  if (old.last && below >= -0.5) return next.top + next.height + below - next.view;
  const row = Math.min(Math.ceil(count / old.columns) - 1, Math.ceil((offset - 0.5) / old.stride));
  // Preserve the inset in pixels. Scaling it by the change in row height can
  // move the anchor a whole viewport when going to a taller row.
  const inset = Math.max(0, row * old.stride - offset);
  return next.top + Math.floor(row * old.columns / next.columns) * next.stride - Math.min(inset, next.stride - 1);
}

export interface ArtifactGridHandle {
  focus(index: number): void;
  columns(): number;
}

interface GridProps<T> {
  items: readonly T[];
  label: string;
  kind: 'thread' | 'pinned' | 'wall';
  keyOf: (item: T) => string;
  render: (item: T, defer: boolean) => ReactNode;
  ref?: Ref<ArtifactGridHandle>;
  /** A viewer step or a deep link can land well beyond the rows drawn. */
  current?: number;
  /** The wall restores a file after its day has measured and mounted the row. */
  restore?: { index: number; top: number; ready: (tile: HTMLElement) => void };
}

/** One list per thread section or wall day. CSS still lays out columns. Absolute grid
 * children use those exact tracks, with no DOM or CSS grid rows for the skipped cards. */
export function ArtifactGrid<T>({ items, label, kind, render, keyOf, ref, current = -1, restore }: GridProps<T>) {
  const size = useGridSize();
  const mini = size === 'mini';
  const grid = useRef<HTMLUListElement>(null);
  const layout = useRef<Layout | null>(null);
  const count = items.length;
  const wall = kind === 'wall';
  const [range, setRange] = useState({ start: 0, end: 0, columns: 0, stride: 0, slots: 0, readyStart: 0, readyEnd: 0 });
  const [focused, setFocused] = useState<number | null>(null);
  const previous = useRef(-1);
  const pending = useRef<number | null>(null);
  const reveal = useRef<(index: number) => void>(() => {});
  const button = (index: number) => grid.current?.querySelector<HTMLElement>(`[aria-posinset="${index + 1}"] :is(.ib-art-tile,.ib-wall-tile)`);
  const focus = (index: number) => {
    if (index < 0 || index >= count) return;
    const tile = button(index);
    if (tile) {
      tile.focus({ preventScroll: true });
      tile.scrollIntoView?.({ block: 'nearest' });
    } else {
      pending.current = index;
      reveal.current(index);
    }
  };
  useImperativeHandle(ref, () => ({ focus, columns: () => layout.current?.columns ?? 0 }));

  useLayoutEffect(() => {
    const list = grid.current!;
    const view = list.closest<HTMLElement>('.ib-artbody, .ib-wall');
    if (!view || typeof ResizeObserver === 'undefined') {
      setRange({ start: 0, end: count, columns: 0, stride: 0, slots: 0, readyStart: 0, readyEnd: count });
      return;
    }
    if (!view.clientHeight && count <= 12) setRange({ start: 0, end: count, columns: 0, stride: 0, slots: 0, readyStart: 0, readyEnd: count });
    let last = performance.now();
    let settle: ReturnType<typeof setTimeout> | undefined;
    const update = (scrolling = false) => {
      const box = layout.current;
      if (!box || !view.clientHeight) return;
      const now = performance.now();
      const fast = mini && scrolling && Math.abs(view.scrollTop - box.scroll) > Math.max(12, now - last);
      last = now;
      box.scroll = view.scrollTop;
      const { columns, stride } = box;
      const offset = box.scroll - box.top;
      // A fixed number of slots lets each outgoing row become the next incoming
      // row. The extra row covers a partial row at both viewport edges.
      const slots = mini ? (Math.ceil(view.clientHeight / stride) + 1) * columns : 0;
      let { start, end } = gridRange(count, columns, stride, offset, view.clientHeight);
      if (mini) {
        const first = Math.floor(offset / stride) * columns;
        start = Math.min(count, Math.max(0, first));
        end = Math.min(count, Math.max(0, first + slots));
      } else if (!wall && count <= 12) {
        start = 0;
        end = count;
      }
      if (settle) clearTimeout(settle);
      if (fast && end > start) settle = setTimeout(() => update(), 110);
      setRange(old => {
        // Leave already visible images alone. Fill only the new placeholders on settle.
        const readyStart = fast ? Math.max(start, old.readyStart) : start;
        const readyEnd = fast ? Math.min(end, old.readyEnd) : end;
        if (old.start === start && old.end === end && old.columns === columns && old.stride === stride &&
            old.slots === slots && old.readyStart === readyStart && old.readyEnd === readyEnd) return old;
        return { start, end, columns, stride, slots, readyStart, readyEnd };
      });
    };
    reveal.current = (index) => {
      const box = layout.current;
      if (!box || index < 0 || index >= count) return;
      const y = box.top + Math.floor(index / box.columns) * box.stride;
      if (y < view.scrollTop || y + box.stride > view.scrollTop + view.clientHeight) view.scrollTop = y;
      update();
    };
    const measure = () => {
      if (!view.clientHeight) return; // Hidden behind Links or a file.
      const h = list.firstElementChild!.getBoundingClientRect().height;
      if (!h) return;
      const style = getComputedStyle(list);
      const columns = style.gridTemplateColumns.split(' ').length;
      const gap = parseFloat(style.rowGap) || 0;
      const stride = h + gap;
      const origin = view.getBoundingClientRect().top - view.scrollTop;
      const top = list.getBoundingClientRect().top - origin;
      const sibling = list.parentElement?.previousElementSibling;
      const previousEnd = sibling?.matches('.ib-wall-day, .ib-art-part') ? sibling.getBoundingClientRect().bottom - origin : null;
      const height = Math.ceil(count / columns) * stride - gap;
      const last = [...view.querySelectorAll('.ib-art-grid, .ib-wall-grid')].at(-1) === list;
      const next = { columns, stride, top, height, previousEnd, scroll: view.scrollTop, view: view.clientHeight, last };
      const old = layout.current;
      layout.current = next;
      list.style.height = height + 'px';
      if (old && (old.columns !== columns || old.stride !== stride || old.top !== top)) {
        // A preceding grid can already have repositioned this same scroller.
        // Only the group that owned the original viewport should move it.
        const place = gridPlace(previousEnd === null ? { ...old, scroll: next.scroll } : old, next, count);
        if (place !== null) view.scrollTop = place;
      }
      update();
    };
    const first = !layout.current;
    measure();
    if (restore && restore.index >= 0) {
      view.scrollTop = restore.top;
      reveal.current(restore.index);
    } else if (current >= 0 && (first || current !== previous.current)) reveal.current(current);
    previous.current = current;
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    observer.observe(list.firstElementChild!);
    const onScroll = () => update(true);
    view.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      view.removeEventListener('scroll', onScroll);
      clearTimeout(settle);
    };
  }, [count, size, kind, current]);

  useLayoutEffect(() => {
    if (pending.current !== null && button(pending.current)) {
      focus(pending.current);
      pending.current = null;
    }
    if (restore && restore.index >= 0) {
      const tile = button(restore.index);
      if (tile) restore.ready(tile);
    }
  }, [range]);

  const { start, end, columns, stride, slots, readyStart, readyEnd } = range;
  const indices = Array.from({ length: Math.max(0, Math.min(end, count) - start) }, (_, i) => i + start);
  // Keep focus alive even if a wheel scroll leaves it far behind.
  if (focused !== null && focused < count) {
    if (focused < start) indices.unshift(focused);
    if (focused >= end) indices.push(focused);
  }
  // Give incoming Mini files only the slots that actually left the window.
  // A focused file keeps its node even well outside the visible rows.
  const committed = useRef({ keys: new Map<string, number>(), serial: 0, cells: [] as ReactNode[] });
  const previousWindow = committed.current;
  const keys = new Map<string, number>();
  const spare = mini ? new Map(previousWindow.keys) : null;
  const ids = indices.map(index => keyOf(items[index]!));
  for (const id of ids) spare?.delete(id);
  const pool = spare?.values();
  let serial = previousWindow.serial;
  // Wait for the new measurement before mounting full cards in Mini's old rows.
  const reflow = columns > 0 && mini !== (slots > 0);
  const cells = reflow ? previousWindow.cells : indices.map((index, i) => {
    const id = ids[i]!;
    const key = previousWindow.keys.get(id) ?? pool?.next().value ?? serial++;
    keys.set(id, key);
    return <GridCell key={key} item={items[index]!} index={index} count={count} mini={mini}
      columns={columns} stride={stride} wall={wall} keyOf={keyOf} render={render} focus={setFocused}
      defer={focused !== index && (index < readyStart || index >= readyEnd)} />;
  });
  useLayoutEffect(() => {
    if (!reflow) committed.current = { keys, serial, cells };
  });
  return (
    <>
      {start > 0 && <button type="button" className="ib-sr" tabIndex={-1} onClick={() => focus(start - 1)}>Previous artifacts</button>}
      <ul className={wall ? 'ib-wall-grid' : kind === 'pinned' ? 'ib-art-grid ib-art-pinned' : 'ib-art-grid'} ref={grid} aria-label={label}>
        <MeasureCard wall={wall} mini={mini} />
        {cells}
      </ul>
      {end < count && <button type="button" className="ib-sr" tabIndex={-1} onClick={() => focus(end)}>Next artifacts</button>}
    </>
  );
}

// Skip the rest of the viewport when only one row has changed.
function Slot<T>({ mini, item, index, count, columns, stride, wall, keyOf, render, focus, defer }: Pick<GridProps<T>, 'keyOf' | 'render'> & {
  mini: boolean; item: T; index: number; count: number; columns: number; stride: number; wall: boolean;
  focus: (index: number | null) => void; defer: boolean;
}) {
  return (
    <li className={wall ? 'ib-wall-cell' : mini ? 'ib-art-cell ib-art-w ib-art-w-more' : 'ib-art-cell'} data-wall-artifact={wall ? keyOf(item) : undefined}
      aria-posinset={index + 1} aria-setsize={count}
      onFocus={() => focus(index)} onBlur={() => focus(null)}
      style={columns ? { position: 'absolute', insetInline: 0, gridColumn: `${index % columns + 1} / ${index % columns + 2}`, top: Math.floor(index / columns) * stride } : undefined}>
      {render(item, defer)}
    </li>
  );
}
const GridCell = memo(Slot) as typeof Slot;

/** The dimensions of one card in the person's font, even for a completely offscreen day.
 * No media, listeners or controls. The same caption selectors collapse pinned details. */
function MeasureCard({ wall, mini }: { wall: boolean; mini: boolean }) {
  return (
    <li aria-hidden="true" style={{ position: 'absolute', visibility: 'hidden', insetInline: 0, gridColumn: '1 / 2', top: 0 }}>
      {mini ? (
        <div className="ib-art-tile ib-art-mini"><i /><span>M</span></div>
      ) : wall ? (
        <div className="ib-wall-tile"><span className="ib-wall-stage" /><span className="ib-wall-cap"><span className="ib-wall-cap-nm">M</span><span className="ib-wall-cap-sub">M</span></span></div>
      ) : (
        <div className="ib-art-tile"><span className="ib-art-prev" /><span className="ib-art-cap"><span className="ib-art-nm">M</span><span className="ib-art-kd">M</span><span className="ib-art-from">M</span></span></div>
      )}
    </li>
  );
}
