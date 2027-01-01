/**
 * Plannotator Inbox: the Board's columns as the person names them (shared/inbox/board-columns.ts). The window's routes,
 * guarded as the Board's other writes (POST, the page's `serverSession`):
 *
 *   POST /api/inbox/board/columns         `{ columns, placed? }`: the editor's change (rename, add, delete, reorder,
 *                                         colour, Counts as), Restore default columns (`placed: {}`) and each Undo.
 *   POST /api/inbox/board/columns/place   `{ cards: [crd_…], lane }`: the person put this Inbox's cards in a column
 *                                         (the window moved each to the state it counts as first, through the
 *                                         person's own move).
 *
 * Each answers `{ board_columns }`; the cards model carries the same (`board_columns`, GET /api/inbox/cards). `rev`
 * with a columns write: another window changed them since, so nothing is written and the answer adds `stale: true`.
 * A place in a column deleted since answers the columns now with `gone: true`. These two routes are not on the device
 * door. A linked computer's `GET cards` through the door does carry its own `board_columns`, but this window's Board
 * keeps its own: a linked computer's cards show in the first column of their state here, and its moves send the
 * state only. Agents never read any of it. Bun only: the Inbox has no Pi server.
 */

import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { InboxBoardColumns } from "@plannotator/shared/inbox/board-columns";
import { InboxError } from "@plannotator/shared/inbox/schema";

export const INBOX_BOARD_COLUMNS_PATH = "/api/inbox/board/columns";
export const INBOX_BOARD_COLUMNS_PLACE_PATH = "/api/inbox/board/columns/place";

export function createInboxBoardColumnsRoute(options: {
  /** Of the Inbox a request names (`inbox`; none: the first). */
  columns: (inbox: unknown) => InboxBoardColumns;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** A write went through: every open window re-reads the Board (its stream's `cards` frame). */
  onChanged?: () => void;
}) {
  const { serverSession, json } = options;
  const changed = <T>(value: T): T => (options.onChanged?.(), value);
  return async (req: Request, url: URL): Promise<Response | null> => {
    const path = url.pathname;
    if (path !== INBOX_BOARD_COLUMNS_PATH && path !== INBOX_BOARD_COLUMNS_PLACE_PATH) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    const columns = options.columns(body.inbox);
    if (path === INBOX_BOARD_COLUMNS_PLACE_PATH) {
      const now = columns.read();
      // A column deleted in another window: nothing is placed, and the columns now come back (`gone`), so the window
      // reads them and puts the cards in the first column of their state.
      if (typeof body.lane === "string" && !now.columns.some((c) => c.id === body.lane)) return json({ board_columns: now, gone: true });
      return json({ board_columns: changed(columns.place(body.cards, body.lane)) });
    }
    try {
      return json({ board_columns: changed(columns.set(body.columns, body.placed, body.rev)) });
    } catch (error) {
      // Another window changed the columns since the editor's change: nothing is written; the columns now come back
      // (`stale`), and the editor shows them.
      if (error instanceof InboxError && error.code === "board_columns_stale") return json({ board_columns: columns.read(), stale: true });
      throw error;
    }
  };
}
