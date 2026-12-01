import type { InboxBoardLanes, InboxLaneKind } from '@plannotator/core/inbox-types';
import { apiPost } from '../api';
import { inboxUrl } from '../inboxUrl';

/** One column of the Board as the window sends it back (inbox-lanes.ts): no `id` is a new column. */
export interface BoardLaneEdit {
  id?: string;
  name: string;
  color?: string | null;
  kind?: InboxLaneKind;
}

/**
 * The Board's columns (inbox-lanes.ts): the whole list, left to right (`{id?, name, color?, kind?}`: no id makes a
 * new column), the one a New card starts in, `if_rev` (a stale edit answers 409 board_changed) and, for a column
 * removed with cards, where they go (`move_to`: its id to another column's id or name). The Board reads them again on
 * the `board_lanes` event.
 */
export const setBoardLanes = (body: { lanes: BoardLaneEdit[]; default_lane?: string; if_rev?: number; move_to?: Record<string, string> }) =>
  apiPost<{ board: InboxBoardLanes }>(inboxUrl('/board/lanes'), { op: 'set', ...body });

/** Back to the built-in columns; every card goes to the first built-in column of its kind. */
export const resetBoardLanes = (if_rev?: number) => apiPost<{ board: InboxBoardLanes }>(inboxUrl('/board/lanes'), { op: 'reset', ...(if_rev === undefined ? {} : { if_rev }) });
