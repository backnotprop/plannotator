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

/**
 * The editor's save (the whole list; `placed` with Restore default columns and an Undo). `rev`: the columns it
 * changed; another window changed them since, so nothing was saved and the answer (`stale`) has them as they are now.
 */
export const saveBoardColumns = (columns: readonly InboxBoardColumn[], placed?: Record<string, InboxBoardPlace>, rev?: number) =>
  post<{ board_columns: InboxBoardColumnsWire; stale?: true }>(inboxUrl('/board/columns'), { columns, ...(placed ? { placed } : {}), ...(rev !== undefined ? { rev } : {}) });

/** The person put these cards (this Inbox's, already in the state the column counts as) in a column. `gone`: it was deleted elsewhere. */
export const placeBoardCards = (cards: readonly string[], lane: string) =>
  post<{ board_columns: InboxBoardColumnsWire; gone?: true }>(inboxUrl('/board/columns/place'), { cards: [...cards], lane });

export interface BoardColumnsState {
  wire: InboxBoardColumnsWire | null;
  layout: BoardColumnsLayout;
  /** A write's answer: kept until a read as new or newer arrives. */
  took: (wire: InboxBoardColumnsWire) => void;
  /** The window toast's Undo after the editor closed: the columns (and placements) as they were. False: not saved. */
  save: (back: Pick<InboxBoardColumnsWire, 'columns' | 'placed'>) => Promise<boolean>;
  /**
   * Put this Inbox's cards in a column; answers the column they are in now, null when that failed (they show in the
   * first column of their state). A column deleted in another window: the columns read again and the cards go to the
   * first column of their state there (once), and that column is the answer.
   */
  place: (ids: readonly string[], lane: string) => Promise<InboxBoardColumn | null>;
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
  const place = async (ids: readonly string[], lane: string, again = true): Promise<InboxBoardColumn | null> => {
    try {
      const answer = await placeBoardCards(ids, lane);
      took(answer.board_columns);
      if (!answer.gone) return answer.board_columns.columns.find((c) => c.id === lane) ?? null;
      // Deleted in another window: the first column, in the columns now, of the state the asked one counted as.
      const was = layout.columns.find((c) => c.id === lane);
      const first = was ? answer.board_columns.columns.find((c) => c.counts_as === was.counts_as) : undefined;
      return first && again ? place(ids, first.id, false) : null;
    } catch {
      return null;
    }
  };
  return {
    wire,
    layout,
    took,
    save: (back) => run(saveBoardColumns(back.columns, back.placed)),
    place,
  };
}
