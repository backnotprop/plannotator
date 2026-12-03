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
 * - `POST /api/inbox/coordinators/:id/instructions` `{ instructions: text | null }`: the person's own instructions.
 * - `POST /api/inbox/coordinators/:id/settings` `{ settings: { starts_with?, max_open?, before_start?, looks_after? } }`.
 * - `POST /api/inbox/coordinators/:id/flags` `{ thread_id, question_id, decision: "dismissed" | "kept" }`.
 * - `POST /api/inbox/coordinators/:id/dev-set`: TEMPORARY, the trial window's stand-in for the coordinator's own writes
 *   (`devSet` below); removed when the coordinator's tool lands.
 * Each answers `{ ok, coordinator }`. Writes to an ended coordinator are refused `409 coordinator_ended`.
 *
 * A write is the window's press (`isWindowRequest`): an agent's call is refused `403 window_only`.
 */
import type { InboxCoordinator, InboxCoordinatorActivityKind, InboxCoordinatorsWire } from "@plannotator/shared/inbox/coordinator-types";
import { chatRefusal, type CoordinatorChatRoot } from "@plannotator/shared/inbox/coordinator";
import { isFieldRefusal, settingsPatchOf } from "@plannotator/shared/inbox/coordinator-fields";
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
  /** Whether `starts_with` names an agent the Inbox knows (its hosts). */
  knownAgent: (host: string) => boolean;
  /** Whether a `looks_after` project id is one of this Inbox's projects. */
  projectExists: (id: string) => boolean;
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
  flag_not_found: 404,
  thread_not_held: 409,
};


const ACTIONS = ["end", "instructions", "settings", "flags", "dev-set"] as const;
// Written out (not built from ACTIONS), so the route table and the phone's contract read each route from it.
const ONE_RE = /^\/api\/inbox\/coordinators\/(coo_[0-9A-HJKMNP-TV-Z]{26})\/(end|instructions|settings|flags|dev-set)$/;
const KEY_RE = /^[A-Za-z0-9_-]{1,80}$/;

function keyOf(value: unknown, field: string): string {
  if (typeof value !== "string" || !KEY_RE.test(value)) throw new InboxError("validation_error", `${field}: an id.`, { field });
  return value;
}

function threadIdOf(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]{1,80}$/.test(value)) throw new InboxError("validation_error", "thread_id: a thread on this computer.", { field: "thread_id" });
  return value;
}

/** A list in the dev route's body: absent reads as none; at most 50. */
function listOf(value: unknown, field: string): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50 || value.some((v) => !v || typeof v !== "object")) throw new InboxError("validation_error", `${field}: up to 50 objects.`, { field });
  return value as Record<string, unknown>[];
}

/**
 * TEMPORARY, for the trial window only (docs/agent-guides/inbox-coordinator.md): sets the coordinator's own parts from
 * the person's window so its screens can be tried and tested before any agent can write them. Removed when the
 * coordinator's tool lands. Window only and switch-gated like every route here. Each part is optional:
 * `{ add?: [{ thread_id, how?, from_message_id? }], done?: [thread_id], status_lines?: [{ thread_id, text }],
 * summary?: text | null, flags?: [{ thread_id, question_id, why, question?, from_message_id? }],
 * activity?: [{ kind, thread_id?, text }], point?: thread_id | null, pass?: { threads } | "done" }`, applied in that
 * order; a refusal stops it there.
 */
function devSet(store: InboxCoordinatorStore, id: string, body: Record<string, unknown>, local: (threadId: string) => boolean): InboxCoordinator {
  const adds = listOf(body.add, "add").map((add) => {
    const how: "adopted" | "started" = add.how === "adopted" ? "adopted" : "started";
    const from = add.from_message_id === undefined || add.from_message_id === null ? null : keyOf(add.from_message_id, "from_message_id");
    const threadId = threadIdOf(add.thread_id);
    // A thread on this computer only: checked for all before any is added.
    if (!local(threadId)) throw new InboxError("validation_error", "thread_id: a thread on this computer.", { field: "thread_id" });
    return { thread_id: threadId, how, from_message_id: from };
  });
  for (const add of adds) {
    store.add(id, add);
  }
  for (const thread of Array.isArray(body.done) ? body.done.slice(0, 50) : []) store.done(id, threadIdOf(thread));
  for (const line of listOf(body.status_lines, "status_lines")) {
    if (!store.setStatusLine(id, threadIdOf(line.thread_id), typeof line.text === "string" ? line.text : null)) throw new InboxError("thread_not_held", "It does not hold that thread.");
  }
  if (body.summary !== undefined) store.setSummary(id, typeof body.summary === "string" ? body.summary : null);
  for (const flag of listOf(body.flags, "flags")) {
    const input = {
      question_id: keyOf(flag.question_id, "question_id"),
      why: typeof flag.why === "string" ? flag.why : "",
      question: typeof flag.question === "string" ? flag.question : null,
      from_message_id: flag.from_message_id === undefined || flag.from_message_id === null ? null : keyOf(flag.from_message_id, "from_message_id"),
    };
    if (!store.flag(id, threadIdOf(flag.thread_id), input)) throw new InboxError("thread_not_held", "It does not hold that thread, or the flag has no reason.");
  }
  for (const line of listOf(body.activity, "activity")) {
    const thread = line.thread_id === undefined || line.thread_id === null ? null : threadIdOf(line.thread_id);
    store.log(id, { kind: line.kind as InboxCoordinatorActivityKind, thread_id: thread, text: typeof line.text === "string" ? line.text : "" });
  }
  if (body.point !== undefined && !store.point(id, body.point === null ? null : threadIdOf(body.point))) throw new InboxError("thread_not_held", "It does not hold that thread.");
  if (body.pass === "done") store.setPass(id, false);
  else if (body.pass !== undefined) {
    const threads = (body.pass as { threads?: unknown } | null)?.threads;
    if (typeof threads !== "number" || !Number.isInteger(threads) || threads < 0) throw new InboxError("validation_error", 'pass: { threads } or "done".', { field: "pass" });
    store.setPass(id, { threads });
  }
  const coordinator = store.get(id);
  if (!coordinator) throw new InboxError("coordinator_not_found", "No such coordinator.");
  return coordinator;
}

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
    const one = ONE_RE.exec(path);
    if (path !== INBOX_COORDINATORS_ROUTE && !one) return null;
    if (!options.on() || options.fromDeviceDoor(req)) return notFound();
    if (path === INBOX_COORDINATORS_ROUTE && req.method === "GET") {
      if (req.headers.get("sec-fetch-site") !== "same-origin") return windowOnly();
      const wire: InboxCoordinatorsWire = { serverSession: options.serverSession, coordinators: options.coordinators.list().map(view) };
      return json(wire);
    }
    if (req.method !== "POST") return json({ error: one ? "Use POST." : "Use GET or POST." }, 405);
    const body = await options.readBody(req);
    if (!isWindowRequest(req, body, options.serverSession)) return windowOnly();
    if (one) {
      const [, id, action] = one as unknown as [string, string, (typeof ACTIONS)[number]];
      const done = (coordinator: InboxCoordinator) => json({ serverSession: options.serverSession, ok: true, coordinator: view(coordinator) });
      if (action === "end") {
        const ended = options.coordinators.end(id);
        if (!ended) throw new InboxError("coordinator_not_found", "No such coordinator.");
        return done(ended);
      }
      if (action === "instructions") {
        const text = body.instructions;
        if (text !== null && typeof text !== "string") throw new InboxError("validation_error", "instructions: text, or null to clear them.", { field: "instructions" });
        return done(options.coordinators.setInstructions(id, text));
      }
      if (action === "settings") {
        const patch = settingsPatchOf(body.settings);
        if (isFieldRefusal(patch)) throw new InboxError("validation_error", patch.message, { field: patch.field });
        if (patch.starts_with && !options.knownAgent(patch.starts_with)) throw new InboxError("validation_error", "starts_with: an agent's id, or null.", { field: "starts_with" });
        if (Array.isArray(patch.looks_after) && !patch.looks_after.every(options.projectExists)) throw new InboxError("validation_error", "looks_after: this Inbox's project ids, or \"all\".", { field: "looks_after" });
        return done(options.coordinators.setSettings(id, patch));
      }
      if (action === "flags") {
        const decision = body.decision;
        if (decision !== "dismissed" && decision !== "kept") throw new InboxError("validation_error", 'decision: "dismissed" or "kept".', { field: "decision" });
        const flag = options.coordinators.decideFlag(id, threadIdOf(body.thread_id), keyOf(body.question_id, "question_id"), decision);
        if (!flag) throw new InboxError("flag_not_found", "No such flagged question.");
        return done(options.coordinators.get(id)!);
      }
      return done(devSet(options.coordinators, id, body, (threadId) => options.root(threadId) !== null));
    }
    const threadId = threadIdOf(body.thread_id);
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
