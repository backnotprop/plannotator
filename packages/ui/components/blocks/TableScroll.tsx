import React, { useCallback, useLayoutEffect, useState, type RefObject } from 'react';
import type { TableEdges } from './tableLook';
import { surfaceColor, watchTheme } from './tableFill';

const NONE: TableEdges = { start: false, end: false, bottom: false };

/**
 * The scrolled table's edges (which side has more), read on scroll and whenever its size changes, and the
 * opaque colour behind it (tableFill.ts) for the pinned cells, set as --pn-table-bg on the frame.
 * Off (another view) it holds nothing and leaves nothing on the frame.
 */
export function useScrollEdges(
  on: boolean,
  frameRef: RefObject<HTMLElement | null>,
  scrollerRef: RefObject<HTMLElement | null>,
): TableEdges & { read: () => void } {
  const [edges, setEdges] = useState<TableEdges>(NONE);
  const read = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxX = el.scrollWidth - el.clientWidth;
    const maxY = el.scrollHeight - el.clientHeight;
    const next = { start: el.scrollLeft > 1, end: el.scrollLeft < maxX - 1, bottom: maxY > 1 && el.scrollTop < maxY - 1 };
    setEdges((prev) => (prev.start === next.start && prev.end === next.end && prev.bottom === next.bottom ? prev : next));
  }, [scrollerRef]);

  useLayoutEffect(() => {
    if (!on) {
      setEdges(NONE);
      return;
    }
    const frame = frameRef.current;
    const el = scrollerRef.current;
    // Read again when the theme changes, or the pinned column keeps the old theme's colour.
    const fill = () => {
      if (!frame) return;
      const bg = surfaceColor(frame);
      if (bg) frame.style.setProperty('--pn-table-bg', bg);
      else frame.style.removeProperty('--pn-table-bg');
    };
    fill();
    const unwatch = watchTheme(fill);
    read();
    const ro = el && typeof ResizeObserver === 'function' ? new ResizeObserver(read) : null;
    if (el) ro?.observe(el);
    return () => {
      unwatch();
      ro?.disconnect();
      frame?.style.removeProperty('--pn-table-bg');
    };
  }, [on, frameRef, scrollerRef, read]);

  return { ...edges, read };
}

/**
 * "Open table" under a scrolled table: the full-screen table (TablePopout). Its word is drawn from `data-label`,
 * so the document's text stays what its author wrote; a 44 px touch area around a 28 px button.
 */
export const OpenTableButton: React.FC<{ onOpen: () => void }> = ({ onOpen }) => (
  <button
    type="button"
    onClick={onOpen}
    aria-label="Open table"
    data-label="Open table"
    data-table-open=""
    className="relative mt-1.5 inline-flex h-7 select-none items-center gap-1.5 rounded-md px-1.5 text-[13px] font-medium text-muted-foreground transition-colors before:absolute before:-inset-x-1 before:-inset-y-2 before:content-[''] after:content-[attr(data-label)] hover:bg-muted hover:text-foreground"
  >
    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </svg>
  </button>
);
