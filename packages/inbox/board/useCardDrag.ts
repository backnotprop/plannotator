import { useState, type DragEvent } from 'react';
import type { InboxCardColumn, InboxCardWire } from '@plannotator/core/inbox-types';

export function useCardDrag(onMove: (card: InboxCardWire, column: InboxCardColumn) => void) {
  const [dragging, setDragging] = useState<InboxCardWire | null>(null);
  const [over, setOver] = useState<InboxCardColumn | null>(null);
  const zone = (column: InboxCardColumn) => {
    const target = dragging !== null && dragging.column !== column;
    const dragOver = (event: DragEvent) => {
      if (!target) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (over !== column) setOver(column);
    };
    return {
      'data-drop': target ? '' : undefined,
      'data-over': target && over === column ? '' : undefined,
      onDragOver: dragOver,
      onDragEnter: dragOver,
      onDragLeave: (event: DragEvent) => {
        if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) setOver((current) => (current === column ? null : current));
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        const card = dragging;
        setDragging(null);
        setOver(null);
        if (card && card.column !== column) onMove(card, column);
      },
    };
  };
  const card = (of: InboxCardWire) => ({
    draggable: true,
    dragging: dragging?.id === of.id,
    onDragStart: () => setDragging(of),
    onDragEnd: () => {
      setDragging(null);
      setOver(null);
    },
  });
  return { dragging, zone, card };
}
