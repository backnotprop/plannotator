/**
 * Plannotator Inbox: Key, Archived and Trash on artifacts (core inbox-artifact-marks.ts; the book, shared/inbox/artifact-marks.ts).
 *
 *   GET  /api/inbox/artifact-marks   `{ marks }`: this Inbox's marks
 *   POST /api/inbox/artifact-marks   `{ thread_id, key, key_set?, archived?, trashed? }`: one artifact's change; `{ mark }`
 *   POST /api/inbox/trash/empty      `{ keys? }`: empty the trash now (every trashed file, or those named); the window's only
 *
 * The window's press is the person's. A command's (`by`, inbox-command-by.ts) naming an agent may set key and archive
 * on its own session's files only, and never trash or restore; no command empties. A linked computer's window reaches
 * these through the device door (mark `artifact-marks`), so the marks and the timer live with the bytes.
 */

import type { InboxStore } from "@plannotator/shared/inbox/store";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { inboxTrashClock } from "@plannotator/core/inbox-artifact-marks";
import { inboxSentPathOf, type InboxArtifactMarkBook, type InboxMarkCaller } from "@plannotator/shared/inbox/artifact-marks";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { INBOX_SEND_HOLD_MS } from "@plannotator/shared/inbox/attachments";
import { commandByOf } from "./inbox-command-by";
import { askFolders, folderUnansweredText } from "@plannotator/shared/inbox/folder-asks";
import { INBOX_CROSS_SITE_BODY, isCrossSiteRequest, isWindowRequest } from "./inbox-cross-site";

export const INBOX_ARTIFACT_MARKS_PATH = "/api/inbox/artifact-marks";
export const INBOX_TRASH_EMPTY_PATH = "/api/inbox/trash/empty";
export const INBOX_TRASH_WINDOW_ONLY_BODY = { error: "Files go to the trash, come back or are emptied from the Inbox window only, by the person.", code: "window_only" } as const;

/** Who asked: the window (and a linked computer's window) is the person; a command names its agent, or a terminal. */
export function markCallerOf(body: Record<string, unknown>): InboxMarkCaller {
  const by = commandByOf(body);
  if (!by || (by.terminal === true && by.session === undefined && by.host === undefined)) return { kind: "person" };
  return { kind: "agent", session: typeof by.session === "string" ? by.session : "" };
}

function flag(body: Record<string, unknown>, name: string): boolean | undefined {
  const value = body[name];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new InboxError("validation_error", `${name}: a boolean.`, { field: name });
  return value;
}

export function createInboxArtifactMarks(options: {
  book: InboxArtifactMarkBook;
  inboxes: InboxStore["inboxes"];
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** A press in a linked computer's window, come through the device door (held or not). */
  fromLinkedWindow: (req: Request) => boolean;
}) {
  const { book, serverSession, json } = options;
  const clock = inboxTrashClock(() => Date.now(), () => performance.now());

  const route = async (req: Request, url: URL): Promise<Response | null> => {
    if (url.pathname !== INBOX_ARTIFACT_MARKS_PATH && url.pathname !== INBOX_TRASH_EMPTY_PATH) return null;
    if (url.pathname === INBOX_ARTIFACT_MARKS_PATH && req.method === "GET") {
      if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
      return json({ marks: book.all() });
    }
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await options.readBody(req);
    if (checkServerSession(body, serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    const caller = markCallerOf(body);
    // Trash, Restore and Empty are the person's: a press in the window (here or a linked computer's), or a terminal's
    // command for trash and restore. An agent's or a script's bare call is refused, whatever it claims.
    const pressed = isWindowRequest(req, body, serverSession) || options.fromLinkedWindow(req);
    if (url.pathname === INBOX_TRASH_EMPTY_PATH) {
      if (commandByOf(body)) throw new InboxError("not_allowed", "Only the person empties the trash, in the Inbox window.");
      if (!pressed) return json(INBOX_TRASH_WINDOW_ONLY_BODY, 403);
      const keys = body.keys === undefined ? null : Array.isArray(body.keys) && body.keys.every((k) => typeof k === "string") ? (body.keys as string[]) : null;
      if (body.keys !== undefined && keys === null) throw new InboxError("validation_error", "keys: artifact keys.", { field: "keys" });
      const shown = options.inboxes.asked(body.inbox);
      if (!keys && !shown && options.inboxes.places.list().length > 1) throw new InboxError("validation_error", "keys or inbox: whose trash.", { field: "inbox" });
      const inbox = shown && options.inboxes.means(shown);
      const done = book.empty(!keys && inbox ? book.all().flatMap((mark) => (options.inboxes.inboxOf(mark.thread_id) === inbox ? [mark.key] : [])) : keys);
      // Bytes a send still holds go when the hold ends, not at the next hourly run.
      if (done.held > 0) (setTimeout(timer, INBOX_SEND_HOLD_MS + 1_000) as { unref?: () => void }).unref?.();
      return json({ emptied: done.artifacts, blobs: done.blobs.length, held: done.held });
    }
    if (typeof body.thread_id !== "string") throw new InboxError("validation_error", "thread_id: the thread's id (msg_).", { field: "thread_id" });
    // A command's list (`plannotator inbox artifacts key|archive|unarchive`): paths as sent, or att_ ids.
    if (Array.isArray(body.files)) {
      const typed = body.files.filter((f): f is string => typeof f === "string");
      for (const file of typed) if (await askFolders([file])) throw new InboxError("validation_error", folderUnansweredText("files", file), { field: "files" });
      const files = typed.map((f) => inboxSentPathOf(f, null));
      const archived = flag(body, "archived");
      if (body.key_list === true) {
        if (caller.kind !== "agent") throw new InboxError("not_allowed", "Key artifacts are set by the agent that sent them.");
        return json(book.agentMarks(body.thread_id, caller.session, { key: files }));
      }
      if (archived === undefined) throw new InboxError("validation_error", "key_list or archived: one change.");
      if (archived && caller.kind === "agent") return json(book.agentMarks(body.thread_id, caller.session, { archive: files }));
      const named = book.keysOf(body.thread_id, files);
      for (const { key } of named) if (key) book.set(body.thread_id, key, { archived }, caller);
      return json({ archived: archived ? named.flatMap((n) => (n.key ? [n.key] : [])) : [], not_found: named.filter((n) => !n.key).map((n) => n.entry) });
    }
    if (typeof body.key !== "string") throw new InboxError("validation_error", "key: the artifact's key.", { field: "key" });
    const change = { key_set: flag(body, "key_set"), archived: flag(body, "archived"), trashed: flag(body, "trashed") };
    if (change.key_set === undefined && change.archived === undefined && change.trashed === undefined) throw new InboxError("validation_error", "key_set, archived or trashed: one change.");
    if (change.trashed !== undefined && caller.kind === "person" && !pressed && !commandByOf(body)) return json(INBOX_TRASH_WINDOW_ONLY_BODY, 403);
    return json({ mark: book.set(body.thread_id, body.key, change, caller) });
  };

  /** The hourly timer: never in the first minutes after a start, and never by a clock that jumped while running. */
  function timer() {
    try {
      const done = book.emptyDue(clock.read());
      if (done.held > 0) (setTimeout(timer, INBOX_SEND_HOLD_MS + 1_000) as { unref?: () => void }).unref?.();
    } catch {
      // Best effort: the next run tries again.
    }
  }

  return { route, timer };
}
