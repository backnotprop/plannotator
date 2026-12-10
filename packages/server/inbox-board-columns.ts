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
 * Each answers `{ board_columns }`; the cards model carries the same (`board_columns`, GET /api/inbox/cards). Never on
 * the device door: a linked computer's cards show in this window's first column of their state, and its moves send
 * the state only. Agents never read any of it. Bun only: the Inbox has no Pi server.
 */

import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { InboxBoardColumns } from "@plannotator/shared/inbox/board-columns";

export const INBOX_BOARD_COLUMNS_PATH = "/api/inbox/board/columns";
export const INBOX_BOARD_COLUMNS_PLACE_PATH = "/api/inbox/board/columns/place";

export function createInboxBoardColumnsRoute(options: {
  columns: InboxBoardColumns;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
}) {
  const { columns, serverSession, json } = options;
  return async (req: Request, url: URL): Promise<Response | null> => {
    const path = url.pathname;
    if (path !== INBOX_BOARD_COLUMNS_PATH && path !== INBOX_BOARD_COLUMNS_PLACE_PATH) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    if (path === INBOX_BOARD_COLUMNS_PLACE_PATH) return json({ board_columns: columns.place(body.cards, body.lane) });
    return json({ board_columns: columns.set(body.columns, body.placed) });
  };
}
