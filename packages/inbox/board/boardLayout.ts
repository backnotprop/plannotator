import { useCallback, useState } from 'react';
import { storage } from '@plannotator/ui/utils/storage';
import { countUsage } from '../usageApi';

export type BoardLayout = 'board' | 'list';

export const BOARD_LAYOUT_COOKIE = 'plannotator-inbox-board-layout';

export function readBoardLayout(): BoardLayout {
  return storage.getItem(BOARD_LAYOUT_COOKIE) === 'list' ? 'list' : 'board';
}

export function writeBoardLayout(layout: BoardLayout): void {
  if (layout === 'list') storage.setItem(BOARD_LAYOUT_COOKIE, 'list');
  else storage.removeItem(BOARD_LAYOUT_COOKIE);
}

export function useBoardLayout(): [BoardLayout, (layout: BoardLayout) => void] {
  const [layout, setLayout] = useState(readBoardLayout);
  const set = useCallback((next: BoardLayout) => {
    if (next === 'board') countUsage('inbox.filters.board_view');
    writeBoardLayout(next);
    setLayout(next);
  }, []);
  return [layout, set];
}
