/**
 * A block that is one big link (a link's card, a pull request's row) whose words a drag selects. Chromium and WebKit
 * start no selection on a link, dragged away or not, so the drag makes it here, for a mouse or a pen; a finger keeps
 * the system's own hold. The click that ends such a drag opens nothing; every other click does, one on words selected
 * before included.
 */
import type { MouseEvent, PointerEvent } from 'react';
import { caretAtPoint } from '@plannotator/ui/utils/caretAtPoint';

const DRAG_PX = 4;
/** The last press selected words: its click is the drag's end. Kept here, since the comment tools take the selection at the release. */
let selected = false;

function selectFrom(event: PointerEvent<HTMLElement>) {
  selected = false;
  if (event.button !== 0 || event.pointerType === 'touch' || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
  const link = event.currentTarget;
  const { clientX: x, clientY: y } = event;
  const from = caretAtPoint(x, y);
  if (!from || !link.contains(from.node)) return;
  let moved = false;
  const move = (e: globalThis.PointerEvent) => {
    if (!(e.buttons & 1)) return end();
    moved ||= Math.hypot(e.clientX - x, e.clientY - y) >= DRAG_PX;
    if (!moved || !from.node.isConnected) return;
    const to = caretAtPoint(e.clientX, e.clientY);
    const selection = window.getSelection();
    if (!to || !selection) return;
    selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    selected = !selection.isCollapsed;
  };
  // Words selected under a held pointer are the browser's to carry off: it would end the moves here after a letter or
  // two. Stopped too, so the reply box never waits for the end of a drag that did not start.
  const stay = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const end = () => {
    window.removeEventListener('dragstart', stay, true);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  };
  window.addEventListener('dragstart', stay, true);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

export const selectableLink = {
  draggable: false,
  onPointerDown: selectFrom,
  onClick: (event: MouseEvent) => {
    // `detail` 0: Enter on the link.
    if (selected && event.detail !== 0) event.preventDefault();
    selected = false;
  },
};
