/**
 * The Board's columns in the page (boardColumnsModel.ts has the rules): one context the lanes, the List, a phone's
 * Board, the card menu, the opened card's Move menu and select mode's Move to all read, so each lists the person's
 * columns in their order. Default: the five, as before columns could change.
 */
import { createContext, useContext, useMemo, useState } from 'react';
import type { InboxBoardColumn, InboxBoardColumnsWire, InboxBoardPlace } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { DEFAULT_BOARD_LAYOUT, boardColumnsLayout, newerColumns, type BoardColumnsLayout } from './boardColumnsModel';

export const BoardColumnsContext = createContext<BoardColumnsLayout>(DEFAULT_BOARD_LAYOUT);

export const useBoardLayout = () => useContext(BoardColumnsContext);

/** The editor's save (the whole list; `placed` with Restore default columns and an Undo). */
export const saveBoardColumns = (columns: readonly InboxBoardColumn[], placed?: Record<string, InboxBoardPlace>) =>
  post<{ board_columns: InboxBoardColumnsWire }>(inboxUrl('/board/columns'), { columns, ...(placed ? { placed } : {}) });

/** The person put these cards (this Inbox's, already in the state the column counts as) in a column. */
export const placeBoardCards = (cards: readonly string[], lane: string) => post<{ board_columns: InboxBoardColumnsWire }>(inboxUrl('/board/columns/place'), { cards: [...cards], lane });

export interface BoardColumnsState {
  wire: InboxBoardColumnsWire | null;
  layout: BoardColumnsLayout;
  /** A write's answer: kept until a read as new or newer arrives. */
  took: (wire: InboxBoardColumnsWire) => void;
  /** The window toast's Undo after the editor closed: the columns (and placements) as they were. False: not saved. */
  save: (back: Pick<InboxBoardColumnsWire, 'columns' | 'placed'>) => Promise<boolean>;
  /** Put this Inbox's cards in a column. False: not saved (they show in the first column of their state). */
  place: (ids: readonly string[], lane: string) => Promise<boolean>;
}

/** The columns as the Board's read has them, or as the person's last write answered, whichever is newer. */
export function useBoardColumns(read: InboxBoardColumnsWire | null | undefined): BoardColumnsState {
  const [written, setWritten] = useState<InboxBoardColumnsWire | null>(null);
  const wire = newerColumns(read ?? null, written);
  const layout = useMemo(() => boardColumnsLayout(wire), [wire]);
  const took = (next: InboxBoardColumnsWire) => setWritten((was) => newerColumns(was, next));
  const run = async (write: Promise<{ board_columns: InboxBoardColumnsWire }>) => {
    try {
      took((await write).board_columns);
      return true;
    } catch {
      return false;
    }
  };
  return {
    wire,
    layout,
    took,
    save: (back) => run(saveBoardColumns(back.columns, back.placed)),
    place: (ids, lane) => run(placeBoardCards(ids, lane)),
  };
}
