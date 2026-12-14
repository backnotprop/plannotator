/**
 * The `coordinator` experimental switch's routes (docs/agent-guides/inbox-coordinator.md), Bun only (the Inbox). The
 * person's window on this computer only: while the switch is off, and to a device door's request (a phone, a linked
 * computer), every one answers the plain 404 a route that does not exist answers.
 *
 * - `GET /api/inbox/coordinators`: every coordinator, ended ones too (`InboxCoordinatorsWire`); `name` is the person's,
 *   else the chat's thread name. The window's own read (`Sec-Fetch-Site: same-origin`).
 * - `POST /api/inbox/coordinators` `{ thread_id, name?, serverSession }`: make one. The thread must be on this computer,
 *   started by the person with an agent the Inbox launched; one coordinator per thread (packages/shared/inbox/coordinator.ts).
 *   Once made, `onMade` tells the chat's agent (inbox-coordinator-made.ts).
 * - `POST /api/inbox/coordinators/:id/end` `{ serverSession }`: end it; the threads it held are let go.
 * - `POST /api/inbox/coordinators/:id/instructions` `{ instructions: text | null }`: the person's own instructions.
 * - `POST /api/inbox/coordinators/:id/settings` `{ settings: { starts_with?, looks_after? } }` (an earlier window's `max_open` is ignored).
 * - `POST /api/inbox/coordinators/:id/flags` `{ thread_id, question_id, decision: "dismissed" | "kept" }`.
 * - `POST /api/inbox/coordinators/:id/clear` `{ lines: string[] }`: summary lines the person cleared (1 to 8; "Clear"
 *   sends every line it shows). Kept, so the same words written again stay cleared (coordinator-cleared.ts).
 * - `POST /api/inbox/coordinators/:id/restart` `{}`: the person's Restart of its own session when it is not running
 *   (coordinator-wake.ts): Try again for a start that never ran, else the watch's note, which starts it again.
 *   `409 not_restarted` when it could not.
 * - `POST /api/inbox/coordinators/:id/switch` `{ session }`, `{ launch: { agent, model?, effort?, primary_agent? } }` or
 *   `{ cancel: true }`, with `idempotency_key?`: its chat goes to another agent (inbox-coordinator-switch.ts), one already
 *   running or a new one; the list's `switching` says one is under way.
 * The coordinator's own writes are its commands' route (inbox-coordinator-agent.ts). Each answers `{ ok, coordinator }`. Writes to an ended coordinator are refused `409 coordinator_ended`.
 *
 * A write is the window's press (`isWindowRequest`): an agent's call is refused `403 window_only`.
 */
import type { InboxCoordinator, InboxCoordinatorsWire, InboxCoordinatorSwitching } from "@plannotator/shared/inbox/coordinator-types";
import type { CoordinatorNotRunning } from "@plannotator/shared/inbox/coordinator-wake";
import { chatRefusal, isLiveEntry, makeRefusal, type CoordinatorChatRoot } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_CAPS, isFieldRefusal, settingsPatchOf } from "@plannotator/shared/inbox/coordinator-fields";
import { clearedText } from "@plannotator/shared/inbox/coordinator-cleared";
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
  /** The session that owns a thread now (`store.threadOwner`): a chat's agent, launched by the Inbox or not. Absent: none. */
  owner?: (threadId: string) => { host: string | null; session: string } | null;
  /** Whether `starts_with` names an agent the Inbox knows (its hosts). */
  knownAgent: (host: string) => boolean;
  /** Whether a `looks_after` project id is one of this Inbox's projects. */
  projectExists: (id: string) => boolean;
  /** Whether a thread's agent is stopped now (the launch engine's run line). Absent: none read as stopped. */
  stopped?: (threadId: string) => boolean;
  /** Whether a thread's agent failed now (the same run line). Absent: none read as failed. */
  failed?: (threadId: string) => boolean;
  /** The watch's word that a coordinator's own session is not running while urgent news waits (coordinator-wake.ts). Absent: never. */
  notRunning?: (id: string) => CoordinatorNotRunning | null;
  /** The person's Restart of a coordinator's own session; throws an `InboxError` when it could not. Absent: refused. */
  restart?: (coordinator: InboxCoordinator) => Promise<void>;
  /** Whether the request came through a device door (a phone, a linked computer). */
  fromDeviceDoor: (req: Request) => boolean;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** The Inbox's JSON answer (its headers: no-store, nosniff). */
  json: (body: unknown, status?: number) => Response;
  serverSession: string;
  /** Giving the chat to another agent (inbox-coordinator-switch.ts): the person's press, and the switch still under way. */
  switching?: { press: (id: string, body: Record<string, unknown>) => Promise<void>; of: (coordinator: InboxCoordinator) => InboxCoordinatorSwitching | null };
  /** After a make that succeeded (the switch on, the window's press), once per coordinator: the Inbox tells the chat's agent (inbox-coordinator-made.ts). */
  onMade?: (coordinator: InboxCoordinator) => void;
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
  not_restarted: 409,
  already_its_agent: 409,
  agent_at_work: 409,
  session_not_live: 409,
  launch_off: 409,
};

const ACTIONS = ["end", "instructions", "settings", "flags", "clear", "restart", "switch"] as const;
// Written out (not built from ACTIONS), so the route table and the phone's contract read each route from it.
const ONE_RE = /^\/api\/inbox\/coordinators\/(coo_[0-9A-HJKMNP-TV-Z]{26})\/(end|instructions|settings|flags|clear|restart|switch)$/;
// A question's id is `<message id>/<key>`, as the coordinator's `flag` names it.
const KEY_RE = /^[A-Za-z0-9_-]{1,80}(\/[A-Za-z0-9_-]{1,80})?$/;

function keyOf(value: unknown, field: string): string {
  if (typeof value !== "string" || !KEY_RE.test(value)) throw new InboxError("validation_error", `${field}: an id.`, { field });
  return value;
}

function threadIdOf(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]{1,80}$/.test(value)) throw new InboxError("validation_error", "thread_id: a thread on this computer.", { field: "thread_id" });
  return value;
}

/** The lines to clear: 1 to `summary_lines` lines of text, each with words left after cleaning. */
function clearLinesOf(value: unknown): string[] {
  const words = `lines: 1 to ${COORDINATOR_CAPS.summary_lines} summary lines.`;
  if (!Array.isArray(value) || value.length < 1 || value.length > COORDINATOR_CAPS.summary_lines) throw new InboxError("validation_error", words, { field: "lines" });
  for (const line of value) {
    if (typeof line !== "string" || line.length > COORDINATOR_CAPS.summary * 2 || !clearedText(line)) throw new InboxError("validation_error", words, { field: "lines" });
  }
  return value as string[];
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
  /** The list's answer: a live coordinator's held threads whose agent is stopped, or failed, now, too. */
  const listed = (c: InboxCoordinator): InboxCoordinator => {
    const held = c.ended_at ? [] : c.managed.filter(isLiveEntry).map((m) => m.thread_id);
    const stopped = held.filter((id) => options.stopped?.(id) === true);
    const failed = held.filter((id) => options.failed?.(id) === true);
    const notRunning = c.ended_at ? null : (options.notRunning?.(c.id) ?? null);
    // Its chat's agent now (the thread's owner), so the window draws its face whether the Inbox launched it or not.
    const agent = c.ended_at ? null : (options.owner?.(c.thread_id) ?? null);
    const switching = c.ended_at ? null : (options.switching?.of(c) ?? null);
    return { ...view(c), ...(stopped.length > 0 ? { stopped_threads: stopped } : {}), ...(failed.length > 0 ? { failed_threads: failed } : {}), ...(notRunning ? { not_running: notRunning } : {}), ...(agent ? { chat_agent: { session: agent.session, host: agent.host } } : {}), ...(switching ? { switching } : {}) };
  };

  const answer = async (req: Request, path: string): Promise<Response | null> => {
    const one = ONE_RE.exec(path);
    if (path !== INBOX_COORDINATORS_ROUTE && !one) return null;
    if (!options.on() || options.fromDeviceDoor(req)) return notFound();
    if (path === INBOX_COORDINATORS_ROUTE && req.method === "GET") {
      if (req.headers.get("sec-fetch-site") !== "same-origin") return windowOnly();
      const wire: InboxCoordinatorsWire = { serverSession: options.serverSession, coordinators: options.coordinators.list().map(listed) };
      return json(wire);
    }
    if (req.method !== "POST") return json({ error: one ? "Use POST." : "Use GET or POST." }, 405);
    const body = await options.readBody(req);
    if (!isWindowRequest(req, body, options.serverSession)) return windowOnly();
    if (one) {
      const [, id, action] = one as unknown as [string, string, (typeof ACTIONS)[number]];
      // Every answer is the list's own read of it, so what the window shows (a stopped thread, `not_running`) holds across a press.
      const done = (coordinator: InboxCoordinator) => json({ serverSession: options.serverSession, ok: true, coordinator: listed(coordinator) });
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
      if (action === "switch") {
        if (!options.switching) throw new InboxError("validation_error", "This Inbox cannot switch a coordinator's agent.");
        await options.switching.press(id, body);
        return done(options.coordinators.get(id)!);
      }
      if (action === "clear") return done(options.coordinators.clearLines(id, clearLinesOf(body.lines)));
      if (action === "restart") {
        const c = options.coordinators.get(id);
        if (!c) throw new InboxError("coordinator_not_found", "No such coordinator.");
        if (c.ended_at) throw new InboxError("coordinator_ended", "That coordinator has ended.");
        if (!options.restart) throw new InboxError("not_restarted", "It could not be started again.");
        await options.restart(c);
        // Its state now (starting: nothing to warn of), so the window's warning goes with the answer.
        return done(options.coordinators.get(id) ?? c);
      }
      const decision = body.decision;
      if (decision !== "dismissed" && decision !== "kept") throw new InboxError("validation_error", 'decision: "dismissed" or "kept".', { field: "decision" });
      const flag = options.coordinators.decideFlag(id, threadIdOf(body.thread_id), keyOf(body.question_id, "question_id"), decision);
      if (!flag) throw new InboxError("flag_not_found", "No such flagged question.");
      return done(options.coordinators.get(id)!);
    }
    const threadId = threadIdOf(body.thread_id);
    const name = nameOf(body.name);
    // An agent in it: its owner, or the agent the Inbox is starting there (New coordinator's Send: no session yet).
    const root = options.root(threadId);
    const refusal = chatRefusal(root, !!root?.launch || !!options.owner?.(threadId));
    if (refusal) throw new InboxError(refusal.code, refusal.message);
    // Its agent already a live coordinator's agent: refused as held (makeRefusal), never a second chat for one session.
    const owner = options.owner;
    const twice = owner && makeRefusal(options.coordinators.list(), threadId, { session: owner(threadId)?.session, of: (c) => owner(c.thread_id)?.session });
    if (twice) {
      const { code, message, ...details } = twice;
      throw new InboxError(code, message, details);
    }
    const made = options.coordinators.make({ thread_id: threadId, name });
    // The record is saved: a note that cannot be written must not turn the make into a failure the window would retry.
    try {
      options.onMade?.(made);
    } catch (error) {
      process.stderr.write(`[inbox] coordinator ${made.id}: the note to its agent was not written: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return json({ serverSession: options.serverSession, ok: true, coordinator: listed(made) });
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
