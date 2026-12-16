// The Threads panel's resize edge (the person, 2026-12-14: "this sidebar needs to be the dragable plannotator
// sidebar. no click to collapse though"). The Inbox sidebar's and list column's own pieces: the same resize hook,
// CollapsibleEdge separator (arrow keys, Home/End, announced range) and ResizeHandle. Dragging resizes; a click does
// nothing (no `onCollapse`), so the panel's own ✕ stays the way to close it. The width persists as the sidebar's does.

import { useCallback, useLayoutEffect, useRef } from 'react';
import { CollapsibleEdge, ResizeHandle, useResizablePanel } from '@plannotator/ui/components/shell';
import { paneGutters } from '../stack';

/** The panel's narrowest: COORDINATOR_SPLIT's 360 px Threads pane. */
export const COORDINATOR_DOCK_MIN = 360;
/** Wide enough that a row's title and its status both show on a laptop window. */
export const COORDINATOR_DOCK_DEFAULT = 480;
/** The chat keeps this much beside the panel (COORDINATOR_SPLIT's 480 px of chat). */
export const COORDINATOR_CHAT_MIN = 480;
export const COORDINATOR_DOCK_WIDTH_KEY = 'plannotator-inbox-coordinator-threads-width';
/** The custom property the dock's stylesheet reads (coordinator.css). */
export const DOCK_WIDTH_VAR = '--co-dock-user-w';

/**
 * Draws the edge on the dock's left side and sets the dock's width (render it inside the dock: its parent element is
 * the dock). Mounted only while the panel sits beside the chat; unmounting hands the width back to the stylesheet.
 */
export function CoordinatorDockEdge({ controls }: { controls?: string }) {
  // The edge's own element, not a ref from the dock: a child's ref is set before its layout effects run, a parent's only after them.
  const edge = useRef<HTMLDivElement>(null);
  const dockOf = () => edge.current?.parentElement ?? null;
  // The dock shares `.ib-main` (or split view's `.ib-panedock`) with the chat: that is the room.
  const container = useCallback(() => edge.current?.parentElement?.parentElement, []);
  const resize = useResizablePanel({
    storageKey: COORDINATOR_DOCK_WIDTH_KEY,
    defaultWidth: COORDINATOR_DOCK_DEFAULT,
    minWidth: COORDINATOR_DOCK_MIN,
    maxWidth: Number.POSITIVE_INFINITY,
    // The room is measured with the floating panes' gutter (Soft panes), which the dock is not drawn over.
    reserveViewport: COORDINATOR_CHAT_MIN + paneGutters(),
    container,
    side: 'right',
    // Drag frames write straight to the dock's style: no render per frame.
    apply: (w) => dockOf()?.style.setProperty(DOCK_WIDTH_VAR, `${w}px`),
  });
  useLayoutEffect(() => {
    dockOf()?.style.setProperty(DOCK_WIDTH_VAR, `${resize.width}px`);
  }, [resize.width]);
  useLayoutEffect(() => {
    const dock = dockOf();
    return () => {
      dock?.style.removeProperty(DOCK_WIDTH_VAR);
    };
  }, []);
  const value = Math.min(resize.width, resize.maxWidth);
  // No room to widen into: no separator that cannot move. The wrapper stays, so the edge comes back with the room.
  return (
    <div ref={edge} className="ib-co-dockedge" data-co-dockedge=""
      onPointerDownCapture={(event) => {
        // Keep moves and the release in this window even across a busy HTML iframe.
        if (event.button === 0) event.currentTarget.setPointerCapture?.(event.pointerId);
      }}>
      {resize.maxWidth > resize.minWidth && (
        <CollapsibleEdge
          side="right"
          label="Threads width"
          controls={controls}
          isDragging={resize.isDragging}
          resize={{ value, min: resize.minWidth, max: resize.maxWidth, resizeTo: resize.resizeTo }}
        >
          <ResizeHandle {...resize.handleProps} />
        </CollapsibleEdge>
      )}
    </div>
  );
}
