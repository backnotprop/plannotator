/**
 * Done and Not done in the window (core inbox-done.ts; shared/inbox/done-marks.ts):
 *
 *   POST /api/inbox/threads/:id/done   `{ done, press }`: Done, or Not done; `press` names it, so a retry changes nothing
 *   POST /api/inbox/threads/:id/done   `{ undo }`: the press it names taken back whole
 *
 * Both answer `{ thread }`. `seen_at`: the newest message the window drew at the press; `newest_at`: the newest a linked
 * computer knew at its press. An agent's message after either was never on that screen, so Done is not made (the
 * thread stays, unread) and `skipped` says so.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { pressDone, pressNotDone, undoDonePress } from "@plannotator/shared/inbox/done-marks";
import { INBOX_MOVED_WAKE_INSTRUCTION } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { markMovedOn } from "./inbox-held-marks";

const PATH = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/done$/;
const PRESS = /^[A-Za-z0-9-]{8,64}$/;

/**
 * The first line of Done's set-aside note: a notice, for an answer would bring the thread back to the person. Null for
 * any other message. Carried as `notice`, which a linked computer passes on (a bare `moved` it words as a reply).
 */
export const doneNoticeOf = (store: InboxStore, message: InboxMessage): string | null =>
  (message.set_aside?.length ?? 0) > 0 && store.doneMark(message.thread_id)?.done === true ? INBOX_MOVED_WAKE_INSTRUCTION : null;

export function createInboxDone(options: {
  store: InboxStore;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** The agent is told of the questions Done set aside once the Undo window has passed. */
  scheduleSetAside: (threadId: string) => void;
}) {
  const { store, json } = options;
  const route = async (req: Request, url: URL): Promise<Response | null> => {
    const threadId = PATH.exec(url.pathname)?.[1];
    if (!threadId) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await options.readBody(req);
    if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    const press = body.undo ?? body.press;
    if (typeof press !== "string" || !PRESS.test(press)) throw new InboxError("validation_error", "press: the press's own id.", { field: body.undo === undefined ? "press" : "undo" });
    if (body.undo !== undefined) undoDonePress(store, threadId, press);
    else if (typeof body.done !== "boolean") throw new InboxError("validation_error", "done: a boolean.", { field: "done" });
    else if (body.done && (markMovedOn(store, threadId, body.newest_at) || markMovedOn(store, threadId, body.seen_at))) return json({ thread: store.listRow(threadId), skipped: "thread_moved_on" });
    else (body.done ? pressDone : pressNotDone)(store, threadId, press);
    options.scheduleSetAside(threadId);
    return json({ thread: store.listRow(threadId) });
  };
  return { route };
}
