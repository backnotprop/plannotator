/**
 * Done and Not done in the window (core inbox-done.ts; shared/inbox/done-marks.ts):
 *
 *   POST /api/inbox/threads/:id/done   `{ done, press }`: Done, or Not done; `press` names it, so a retry changes nothing
 *   POST /api/inbox/threads/:id/done   `{ undo }`: the press it names taken back whole
 *
 * Both answer `{ thread }`. `seen_at`: the newest message the window drew at the press; a question asked after it was
 * never on that screen, so Done is not made and `skipped` says so. A linked machine sends the same for this Inbox's threads. `newest_at` (a Done held for this
 * computer): when an agent wrote since the press, nothing is done and `skipped` says so, as for a held Archive.
 */
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { pressDone, pressNotDone, undoDonePress } from "@plannotator/shared/inbox/done-marks";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { markMovedOn } from "./inbox-held-marks";

const PATH = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/done$/;
const PRESS = /^[A-Za-z0-9-]{8,64}$/;

function askedSince(store: InboxStore, threadId: string, seenAt: unknown): boolean {
  if (typeof seenAt !== "string") return false;
  return store.threadMessageIds(threadId).some((id) => (store.message(id)?.created_at ?? "") > seenAt && store.questionsOf(id).some((question) => question.state === "open"));
}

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
    else if (body.done && (markMovedOn(store, threadId, body.newest_at) || askedSince(store, threadId, body.seen_at))) return json({ thread: store.listRow(threadId), skipped: "thread_moved_on" });
    else (body.done ? pressDone : pressNotDone)(store, threadId, press);
    options.scheduleSetAside(threadId);
    return json({ thread: store.listRow(threadId) });
  };
  return { route };
}
