/**
 * The Threads panel's resize edge, on its left side beside the coordinator's chat (the owner, 2026-12-14: "this
 * sidebar needs to be the dragable plannotator sidebar. no click to collapse though"). The list column's edge
 * (shell/ListColumnEdge.tsx) with the panel on the right: the same resize hook, the same CollapsibleEdge separator
 * (arrow keys, Home/End, announced range) and the same ResizeHandle. No `onClick` and no `onCollapse`: a click or
 * Enter on it does nothing, only a drag or a key resizes. The width persists under its own key.
 *
 * Render it inside the dock (`.ib-co-dock`, its parent element): it writes `--co-threads-w` there, which
 * coordinator.css draws while the edge is in the dock, so the dock's other widths (a file open, full screen, the
 * narrow layout) are the stylesheet's as before. Mounted only on a wide window's plain dock; unmounting hands the
 * width back to the stylesheet.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import { CollapsibleEdge, ResizeHandle, useResizablePanel } from '@plannotator/ui/components/shell';
import { COORDINATOR_CHAT_MIN, THREADS_PANEL_MIN } from './coordinatorRoom';

/** Wide enough for a typical worker title beside its mark and steps. */
export const THREADS_PANEL_WIDTH = 480;
export const THREADS_PANEL_MAX = 960;
export const THREADS_PANEL_WIDTH_KEY = 'plannotator-inbox-coordinator-threads-width';

export function CoordinatorDockEdge({ controls }: { controls?: string }) {
  const edge = useRef<HTMLDivElement>(null);
  const dockOf = () => edge.current?.parentElement ?? null;
  // The dock shares its parent (`.ib-main` or a split's `.ib-panedock`) with the chat: that is the room.
  const container = useCallback(() => edge.current?.parentElement?.parentElement, []);
  const resize = useResizablePanel({
    storageKey: THREADS_PANEL_WIDTH_KEY,
    defaultWidth: THREADS_PANEL_WIDTH,
    minWidth: THREADS_PANEL_MIN,
    maxWidth: THREADS_PANEL_MAX,
    reserveViewport: COORDINATOR_CHAT_MIN,
    container,
    side: 'right',
    apply: (w) => dockOf()?.style.setProperty('--co-threads-w', `${w}px`),
  });
  useLayoutEffect(() => {
    dockOf()?.style.setProperty('--co-threads-w', `${resize.width}px`);
  }, [resize.width]);
  useLayoutEffect(() => {
    const dock = dockOf();
    return () => {
      dock?.style.removeProperty('--co-threads-w');
    };
  }, []);
  // The stylesheet keeps the chat's room after the window narrows; the separator announces the width drawn.
  const value = Math.min(resize.width, resize.maxWidth);
  const room = resize.maxWidth > resize.minWidth;
  return (
    <div ref={edge} className="ib-co-edge">
      {room && (
        <CollapsibleEdge label="Threads width" side="right" controls={controls} isDragging={resize.isDragging}
          resize={{ value, min: resize.minWidth, max: resize.maxWidth, resizeTo: resize.resizeTo }}>
          <ResizeHandle {...resize.handleProps} />
        </CollapsibleEdge>
      )}
    </div>
  );
}
