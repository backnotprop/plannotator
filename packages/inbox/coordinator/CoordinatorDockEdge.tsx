// The Threads panel's resize edge (the person, 2026-12-14: "this sidebar needs to be the dragable plannotator
// sidebar. no click to collapse though"). The Inbox sidebar's and list column's own pieces: the same resize hook,
// CollapsibleEdge separator (arrow keys, Home/End, announced range) and ResizeHandle. Dragging resizes; a click does
// nothing (no `onCollapse`), so the panel's own ✕ stays the way to close it. The width persists as the sidebar's does,
// one for Threads and one for open files (the person, 2026-12-16: "I love the smaller width when I'm looking at the
// threads, but when I open a document or video I need to make the panel wider ... I don't want the width to change every
// time I change a thread"). A thread opened from the list keeps Threads' width.

import { useCallback, useLayoutEffect, useRef } from 'react';
import { CollapsibleEdge, ResizeHandle, useResizablePanel } from '@plannotator/ui/components/shell';
import { storage } from '@plannotator/ui/utils/storage';
import { paneGutters } from '../stack';

/** The panel's narrowest: COORDINATOR_SPLIT's 360 px Threads pane. */
export const COORDINATOR_DOCK_MIN = 360;
/** Wide enough that a row's title and its status both show on a laptop window. */
export const COORDINATOR_DOCK_DEFAULT = 480;
/** The chat keeps this much beside the panel (COORDINATOR_SPLIT's 480 px of chat). */
export const COORDINATOR_CHAT_MIN = 480;
export const COORDINATOR_DOCK_WIDTH_KEY = 'plannotator-inbox-coordinator-threads-width';
/** The width while a file (document, video, picture) is the open tab. Until first set, Threads' width. */
export const COORDINATOR_DOCK_FILE_WIDTH_KEY = 'plannotator-inbox-coordinator-file-width';
/** The custom property the dock's stylesheet reads (coordinator.css). */
export const DOCK_WIDTH_VAR = '--co-dock-user-w';

/**
 * Draws the edge on the dock's left side and sets the dock's width (render it inside the dock: its parent element is
 * the dock). Mounted only while the panel sits beside the chat; unmounting hands the width back to the stylesheet.
 * Key it by `file`: the hook reads its stored width once, on mount.
 */
export function CoordinatorDockEdge({ controls, file = false }: { controls?: string; file?: boolean }) {
  // The edge's own element, not a ref from the dock: a child's ref is set before its layout effects run, a parent's only after them.
  const edge = useRef<HTMLDivElement>(null);
  const dockOf = () => edge.current?.parentElement ?? null;
  // The dock shares `.ib-main` (or split view's `.ib-panedock`) with the chat: that is the room.
  const container = useCallback(() => edge.current?.parentElement?.parentElement, []);
  const resize = useResizablePanel({
    storageKey: file ? COORDINATOR_DOCK_FILE_WIDTH_KEY : COORDINATOR_DOCK_WIDTH_KEY,
    defaultWidth: (file && Number(storage.getItem(COORDINATOR_DOCK_WIDTH_KEY))) || COORDINATOR_DOCK_DEFAULT,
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
    // A new edge is a switch between Threads and a file: the panel eases to the other width (coordinator.css), then
    // follows drags and keys at once again. On the dock's first frame there is nothing to ease from.
    dock?.setAttribute('data-co-ease', '');
    const done = window.setTimeout(() => dock?.removeAttribute('data-co-ease'), 260);
    return () => {
      window.clearTimeout(done);
      dock?.removeAttribute('data-co-ease');
      // Only when no edge takes over in the same commit (Threads to a file and back remounts it): dropping the width in
      // between would draw the stylesheet's default for a moment, and the panel would ease back from it.
      queueMicrotask(() => {
        if (dock && !dock.querySelector(':scope > .ib-co-dockedge')) dock.style.removeProperty(DOCK_WIDTH_VAR);
      });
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
