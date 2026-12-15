import { useGridSize } from './ArtifactSize';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';

interface Layout {
  columns: number;
  stride: number;
  top: number;
  height: number;
  previousEnd: number | null;
  scroll: number;
}

/** Keep one extra row for arrows and for a scroll between paints. */
export function gridRange(count: number, columns: number, stride: number, offset: number, view: number) {
  const first = Math.max(0, Math.floor(offset / stride) - 1);
  const last = Math.max(0, Math.ceil((offset + view) / stride) + 1);
  return { start: Math.min(count, first * columns), end: Math.min(count, last * columns) };
}

/** Reflow around the first fully visible row. Leave the heading in place at the top. */
export function gridPlace(old: Layout, next: Layout, count: number): number | null {
  const offset = old.scroll - old.top;
  if (offset >= old.height) return null;
  if (offset <= 0) {
    // In the gap or heading between groups, keep the next file at the same inset.
    return old.previousEnd !== null && old.scroll >= old.previousEnd ? next.top + offset : null;
  }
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
  render: (item: T) => ReactNode;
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
  const grid = useRef<HTMLUListElement>(null);
  const layout = useRef<Layout | null>(null);
  const count = items.length;
  const wall = kind === 'wall';
  const [range, setRange] = useState({ start: 0, end: 0, columns: 0, stride: 0 });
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
      setRange({ start: 0, end: count, columns: 0, stride: 0 });
      return;
    }
    if (!view.clientHeight && count <= 12) setRange({ start: 0, end: count, columns: 0, stride: 0 });
    const update = () => {
      const box = layout.current;
      if (!box || !view.clientHeight) return;
      box.scroll = view.scrollTop;
      const { columns, stride } = box;
      const { start, end } = !wall && count <= 12 ? { start: 0, end: count } : gridRange(count, columns, stride, box.scroll - box.top, view.clientHeight);
      setRange(old => old.start === start && old.end === end && old.columns === columns && old.stride === stride ? old : { start, end, columns, stride });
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
      const next = { columns, stride, top, height, previousEnd, scroll: view.scrollTop };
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
    view.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      view.removeEventListener('scroll', update);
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

  const { start, end, columns, stride } = range;
  const indices = Array.from({ length: Math.max(0, Math.min(end, count) - start) }, (_, i) => i + start);
  // Keep focus alive even if a wheel scroll leaves it far behind.
  if (focused !== null && focused < count) {
    if (focused < start) indices.unshift(focused);
    if (focused >= end) indices.push(focused);
  }
  return (
    <>
      {start > 0 && <button type="button" className="ib-sr" tabIndex={-1} onClick={() => focus(start - 1)}>Previous artifacts</button>}
      <ul className={wall ? 'ib-wall-grid' : kind === 'pinned' ? 'ib-art-grid ib-art-pinned' : 'ib-art-grid'} ref={grid} aria-label={label}>
        <MeasureCard wall={wall} />
        {indices.map(index => {
          const item = items[index]!;
          const key = keyOf(item);
          return (
            <li key={key} className={wall ? 'ib-wall-cell' : 'ib-art-cell'} data-wall-artifact={wall ? key : undefined}
              aria-posinset={index + 1} aria-setsize={count}
              onFocus={() => setFocused(index)} onBlur={() => setFocused(null)}
              style={columns ? { position: 'absolute', insetInline: 0, gridColumn: `${index % columns + 1} / ${index % columns + 2}`, top: Math.floor(index / columns) * stride } : undefined}>
              {render(item)}
            </li>
          );
        })}
      </ul>
      {end < count && <button type="button" className="ib-sr" tabIndex={-1} onClick={() => focus(end)}>Next artifacts</button>}
    </>
  );
}

/** The dimensions of one card in the person's font, even for a completely offscreen day.
 * No media, listeners or controls. The same caption selectors collapse pinned details. */
function MeasureCard({ wall }: { wall: boolean }) {
  return (
    <li aria-hidden="true" style={{ position: 'absolute', visibility: 'hidden', insetInline: 0, gridColumn: '1 / 2', top: 0 }}>
      {wall ? (
        <div className="ib-wall-tile"><span className="ib-wall-stage" /><span className="ib-wall-cap"><span className="ib-wall-cap-nm">M</span><span className="ib-wall-cap-sub">M</span></span></div>
      ) : (
        <div className="ib-art-tile"><span className="ib-art-prev" /><span className="ib-art-cap"><span className="ib-art-nm">M</span><span className="ib-art-kd">M</span><span className="ib-art-from">M</span></span></div>
      )}
    </li>
  );
}
