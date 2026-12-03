/**
 * The `coordinator` experimental switch's routes (docs/agent-guides/inbox-coordinator.md), Bun only (the Inbox). The
 * person's window on this computer only: while the switch is off, and to a device door's request (a phone, a linked
 * computer), every one answers the plain 404 a route that does not exist answers.
 *
 * - `GET /api/inbox/coordinators`: every coordinator, ended ones too (`InboxCoordinatorsWire`); `name` is the person's,
 *   else the chat's thread name. The window's own read (`Sec-Fetch-Site: same-origin`).
 * - `POST /api/inbox/coordinators` `{ thread_id, name?, serverSession }`: make one. The thread must be on this computer,
 *   started by the person with an agent the Inbox launched; one coordinator per thread (packages/shared/inbox/coordinator.ts).
 * - `POST /api/inbox/coordinators/:id/end` `{ serverSession }`: end it; the threads it held are let go.
 *
 * A write is the window's press (`isWindowRequest`): an agent's call is refused `403 window_only`.
 */
import type { InboxCoordinator, InboxCoordinatorsWire } from "@plannotator/shared/inbox/coordinator-types";
import { chatRefusal, type CoordinatorChatRoot } from "@plannotator/shared/inbox/coordinator";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isWindowRequest } from "./inbox-cross-site";
import type { InboxCoordinatorStore } from "./inbox-coordinators";

export const INBOX_COORDINATORS_ROUTE = "/api/inbox/coordinators";

const NAME_MAX = 80;

export interface InboxCoordinatorRoutesOptions {
  /** The experimental switch `coordinator`, read on every request. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** This computer's message by the thread's id (its root), or null. */
  root: (threadId: string) => (CoordinatorChatRoot & { thread_name?: string | null }) | null;
  /** Whether the request came through a device door (a phone, a linked computer). */
  fromDeviceDoor: (req: Request) => boolean;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** The Inbox's JSON answer (its headers: no-store, nosniff). */
  json: (body: unknown, status?: number) => Response;
  serverSession: string;
}

const STATUS: Record<string, number> = {
  validation_error: 422,
  thread_not_found: 404,
  coordinator_not_found: 404,
  not_a_chat: 409,
  already_coordinator: 409,
  thread_held: 409,
  coordinator_ended: 409,
};


function nameOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > NAME_MAX) throw new InboxError("validation_error", `name: up to ${NAME_MAX} characters.`, { field: "name" });
  return value.trim() || null;
}

export function createInboxCoordinatorRoutes(options: InboxCoordinatorRoutesOptions) {
  const { json } = options;
  // The same answer, body and headers, as a route the Inbox does not have.
  const notFound = () => json({ error: "Not found", code: "not_found" }, 404);
  const windowOnly = () => json({ error: "This is the Inbox window's.", code: "window_only" }, 403);
  const view = (c: InboxCoordinator): InboxCoordinator => ({ ...c, name: c.name ?? options.root(c.thread_id)?.thread_name ?? null });

  const answer = async (req: Request, path: string): Promise<Response | null> => {
    const end = /^\/api\/inbox\/coordinators\/(coo_[0-9A-HJKMNP-TV-Z]{26})\/end$/.exec(path);
    if (path !== INBOX_COORDINATORS_ROUTE && !end) return null;
    if (!options.on() || options.fromDeviceDoor(req)) return notFound();
    if (path === INBOX_COORDINATORS_ROUTE && req.method === "GET") {
      if (req.headers.get("sec-fetch-site") !== "same-origin") return windowOnly();
      const wire: InboxCoordinatorsWire = { serverSession: options.serverSession, coordinators: options.coordinators.list().map(view) };
      return json(wire);
    }
    if (req.method !== "POST") return json({ error: end ? "Use POST." : "Use GET or POST." }, 405);
    const body = await options.readBody(req);
    if (!isWindowRequest(req, body, options.serverSession)) return windowOnly();
    if (end) {
      const ended = options.coordinators.end(end[1]!);
      if (!ended) throw new InboxError("coordinator_not_found", "No such coordinator.");
      return json({ serverSession: options.serverSession, ok: true, coordinator: view(ended) });
    }
    const threadId = body.thread_id;
    if (typeof threadId !== "string" || !/^[A-Za-z0-9_]{1,80}$/.test(threadId)) throw new InboxError("validation_error", "thread_id: a thread on this computer.", { field: "thread_id" });
    const name = nameOf(body.name);
    const refusal = chatRefusal(options.root(threadId));
    if (refusal) throw new InboxError(refusal.code, refusal.message);
    const made = options.coordinators.make({ thread_id: threadId, name });
    return json({ serverSession: options.serverSession, ok: true, coordinator: view(made) });
  };

  return async (req: Request, path: string): Promise<Response | null> => {
    try {
      return await answer(req, path);
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
      return json({ error: error.message, code: error.code, ...error.details }, STATUS[error.code] ?? 400);
    }
  };
}
