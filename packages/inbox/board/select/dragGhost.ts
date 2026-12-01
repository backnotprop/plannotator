import type { DragEvent } from 'react';

/** The picture that follows the pointer while several selected cards are dragged: one small chip with their count. */
export function dragGhost(event: DragEvent, count: number): void {
  const ghost = document.createElement('div');
  ghost.className = 'ib-bdragghost';
  ghost.textContent = `${count} cards`;
  document.body.appendChild(ghost);
  event.dataTransfer.setDragImage(ghost, 16, 16);
  // The browser has taken its picture by the next frame.
  requestAnimationFrame(() => ghost.remove());
}
