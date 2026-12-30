/**
 * A block that is one big link (a link's card, a pull request's row) whose words a drag selects: by default the drag
 * carries the link away and nothing in it can be selected. The click that ends such a drag opens nothing; every other
 * click does, one on words selected before included.
 */
import type { MouseEvent, PointerEvent } from 'react';

const DRAG_PX = 4;
let pressed: { x: number; y: number } | null = null;

export const selectableLink = {
  draggable: false,
  onPointerDown: (e: PointerEvent) => {
    pressed = { x: e.clientX, y: e.clientY };
  },
  onClick: (e: MouseEvent) => {
    // `detail` 0: Enter on the link.
    if (e.detail === 0 || !pressed || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < DRAG_PX) return;
    if (window.getSelection()?.isCollapsed === false) e.preventDefault();
  },
};
