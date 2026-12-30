import { useState, type DragEvent } from 'react';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { farMachine } from './farCards';
import { DEFAULT_BOARD_LAYOUT, type BoardColumnsLayout } from './boardColumnsModel';

/**
 * Drag a card onto another of the person's columns (a lane, or a List group). A linked computer's card takes only a
 * state there, so a column of the state it is already in is no target for it.
 */
export function useCardDrag(onMove: (card: InboxCardWire, lane: string) => void, layout: BoardColumnsLayout = DEFAULT_BOARD_LAYOUT) {
  const [dragging, setDragging] = useState<InboxCardWire | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const takes = (card: InboxCardWire, lane: string) => {
    const column = layout.columns.find((c) => c.id === lane);
    if (!column || layout.laneOf(card)?.id === lane) return false;
    return column.counts_as !== card.column || farMachine(card) === null;
  };
  const zone = (lane: string) => {
    const target = dragging !== null && takes(dragging, lane);
    const dragOver = (event: DragEvent) => {
      if (!target) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (over !== lane) setOver(lane);
    };
    return {
      'data-drop': target ? '' : undefined,
      'data-over': target && over === lane ? '' : undefined,
      onDragOver: dragOver,
      onDragEnter: dragOver,
      onDragLeave: (event: DragEvent) => {
        if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) setOver((current) => (current === lane ? null : current));
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        const card = dragging;
        setDragging(null);
        setOver(null);
        if (card && takes(card, lane)) onMove(card, lane);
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
