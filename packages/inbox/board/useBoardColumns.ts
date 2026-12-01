import { useCallback } from 'react';
import { setBoardLanes, type BoardLaneEdit } from '../data/boardLanesApi';
import { addLane, boardRefusal, colorLane, laneEdits, moveLane, renameLane } from './boardColumns';
import type { BoardColumns } from './model';

/**
 * The Board's column edits from the lane menus, the Add column control and a drag: each builds the whole new list from
 * the one on screen and sends it with that list's `rev`, so an edit made on an older list is refused (and the Board reads
 * the latest) instead of overwriting what someone changed meanwhile. Every op answers a line to show when it did not
 * land, or null when it did; the Board reads its cards (and columns) again either way.
 */
export function useBoardColumns(board: BoardColumns, onChanged: () => void) {
  const send = useCallback(
    async (lanes: BoardLaneEdit[], extra: { default_lane?: string; move_to?: Record<string, string> } = {}): Promise<string | null> => {
      try {
        await setBoardLanes({ lanes, if_rev: board.rev, ...extra });
        onChanged();
        return null;
      } catch (cause) {
        const refusal = boardRefusal(cause);
        if (refusal.stale) onChanged();
        return refusal.line;
      }
    },
    [board.rev, onChanged],
  );
  const edits = () => laneEdits(board.lanes);
  return {
    add: (name: string) => send(addLane(edits(), name)),
    rename: (id: string, name: string) => send(renameLane(edits(), id, name)),
    color: (id: string, color: string | null) => send(colorLane(edits(), id, color)),
    /** Move a column to another place in the order (a drag, or Move left / right). */
    reorder: (from: number, to: number) => send(moveLane(edits(), from, to)),
    makeDefault: (id: string) => send(edits(), { default_lane: id }),
    /** Delete a column; its cards (if any) go to `to` (a column's id). */
    remove: (id: string, to: string | null) => send(edits().filter((lane) => lane.id !== id), { ...(to ? { move_to: { [id]: to } } : {}) }),
  };
}

export type BoardColumnOps = ReturnType<typeof useBoardColumns>;
