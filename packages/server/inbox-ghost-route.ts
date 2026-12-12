/**
 * The ghost thread of a thread that is no swarm, with two or more agents (packages/shared/inbox/ghost-thread.ts;
 * docs/agent-guides/inbox-swarm.md, "The ghost thread on any thread with two or more agents"). Behind no switch.
 *
 * - `POST /api/inbox/ghost` `{ thread, text, to?, by }`: an agent's `plannotator inbox ghost` (apps/hook/server/
 *   inbox-ghost-command.ts), this computer's agents only (a device door's request is not found here, another site's
 *   page is refused). In a swarm's thread (while Swarm is on) it is Swarm's `say` (swarm.ts `saySwarm`), so one
 *   command writes in any ghost thread.
 * - `GET|POST /api/inbox/threads/:id/ghost`: the window's ghost pane, and through the device door (inbox-devices.ts
 *   ALLOWLIST, contract `getThreadGhost` / `postThreadGhost`) a phone's and a linked computer's window's:
 *   GET reads it, POST takes `{ say: { text, to? } }` (the person's words to the agents) or `{ seen: true }`.
 *   A swarm's thread answers `409 is_swarm`: its pane reads `threads/:id/swarm`.
 */

import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxThreadGhost } from "@plannotator/core/inbox-swarm-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { GHOST_WORDS, ghostThreadOf, ghostWire, sayInGhost, threadGhostMembers } from "@plannotator/shared/inbox/ghost-thread";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { SWARM_WORDS, saySwarm } from "@plannotator/shared/inbox/swarm";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";

export const INBOX_GHOST_ROUTE = "/api/inbox/ghost";

export interface GhostRouteContext {
  store: InboxStore;
  /** The Inbox's server session: a window write from a page of an earlier run is refused (409), as every window write is. */
  serverSession?: string;
}

/** The window's read: the ghost thread (null: the thread has none) and its words, oldest first. */
export interface GhostRead {
  ghost: InboxThreadGhost | null;
  messages: InboxMessage[];
}

const STATUS: Record<string, number> = { validation_error: 422, session_unknown: 422, thread_not_found: 404, no_ghost_thread: 409, not_in_thread: 409, cant_reach: 409, member_not_found: 404, is_swarm: 409, not_in_swarm: 409, removed_from_swarm: 409, swarm_off: 409, not_a_swarm: 409 };

const refusal = (error: unknown): Response => {
  if (error instanceof InboxError) return Response.json({ code: error.code, error: error.message }, { status: STATUS[error.code] ?? 422 });
  return Response.json({ code: "internal_error", error: error instanceof Error ? error.message : String(error) }, { status: 500 });
};

const text = (value: unknown, field: string): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new InboxError("validation_error", `${field}: a string.`);
  return value;
};

/** An agent's words: in a swarm's ghost thread as Swarm's `say`, else in its agents' ghost thread. */
export function ghostAgentSay(store: InboxStore, body: Record<string, unknown>): { text: string; thread_id: string; message_id: string } {
  const extra = Object.keys(body).find((field) => !["thread", "text", "to", "by"].includes(field));
  if (extra) throw new InboxError("validation_error", `${extra}: not taken here.`);
  const thread = text(body.thread, "thread")?.trim();
  if (!thread) throw new InboxError("validation_error", "thread: the thread's id (--thread <id>).");
  const by = body.by && typeof body.by === "object" && !Array.isArray(body.by) ? (body.by as Record<string, unknown>) : {};
  let session = typeof by.session === "string" ? by.session.trim() : "";
  const words = text(body.text, "text") ?? "";
  const to = text(body.to, "to");
  const threadId = ghostThreadOf(store, thread);
  if (!session) {
    // A shell that names no session (Claude Code without PLANNOTATOR_SESSION_TAG, OpenCode) but names its host: when
    // exactly one agent of the thread has that host, it is the caller. Otherwise no session ids are listed, so an agent
    // is never invited to guess and write as another.
    const host = typeof by.host === "string" ? by.host.trim() : "";
    const mine = host && !store.ghostIsSwarm(threadId) ? threadGhostMembers(store, threadId).filter((member) => member.host === host) : [];
    if (mine.length !== 1) throw new InboxError("session_unknown", GHOST_WORDS.nameYourself(typeof by.name === "string" ? by.name.trim() || null : null));
    session = mine[0]!.session;
  }
  if (store.ghostIsSwarm(threadId)) {
    const caller = { session, host: typeof by.host === "string" ? by.host.trim() || null : null, name: typeof by.name === "string" ? by.name.trim() || null : null };
    const said = saySwarm(store, threadId, caller, words, to);
    return { text: said.alone ? SWARM_WORDS.saidAlone : SWARM_WORDS.said(said.to ?? "everyone"), thread_id: threadId, message_id: said.message.id };
  }
  const said = sayInGhost(store, threadId, { session }, words, to);
  return { text: GHOST_WORDS.said(said.to ?? "every other agent"), thread_id: threadId, message_id: said.message.id };
}

/** `POST /api/inbox/ghost` and `GET|POST /api/inbox/threads/:id/ghost`; null for any other path. */
export async function ghostRoute(req: Request, url: URL, ctx: GhostRouteContext, readBody: (req: Request) => Promise<Record<string, unknown>>, fromDeviceDoor = false): Promise<Response | null> {
  const { store } = ctx;
  if (url.pathname === INBOX_GHOST_ROUTE) {
    if (fromDeviceDoor) return Response.json({ error: "Not found", code: "not_found" }, { status: 404 });
    if (!isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
      return Response.json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, { status: 403 });
    }
    if (req.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405 });
    try {
      return Response.json(ghostAgentSay(store, await readBody(req)));
    } catch (error) {
      return refusal(error);
    }
  }
  const match = /^\/api\/inbox\/threads\/([A-Za-z0-9_-]{1,80})\/ghost$/.exec(url.pathname);
  if (!match) return null;
  try {
    const threadId = ghostThreadOf(store, match[1]!);
    if (store.ghostIsSwarm(threadId)) throw new InboxError("is_swarm", `Thread ${threadId} is a swarm: its ghost thread is read through threads/${threadId}/swarm.`);
    const read = (): GhostRead => {
      const ghost = ghostWire(store, threadId) ?? null;
      return { ghost, messages: ghost?.ghost_id ? store.ghostMessages(ghost.ghost_id) : [] };
    };
    if (req.method === "GET") return Response.json(read());
    if (req.method !== "POST") return Response.json({ error: "Use GET or POST." }, { status: 405 });
    const raw = await readBody(req);
    if (ctx.serverSession !== undefined && checkServerSession(raw, ctx.serverSession) === "mismatch") {
      return Response.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), { status: 409 });
    }
    const { idempotency_key: _key, serverSession: _session, ...body } = raw;
    const keys = Object.keys(body);
    if (keys.length !== 1 || !["say", "seen"].includes(keys[0]!)) throw new InboxError("validation_error", "One of say or seen.");
    if (body.say !== undefined) {
      const say = body.say && typeof body.say === "object" ? (body.say as Record<string, unknown>) : {};
      if (typeof say.text !== "string") throw new InboxError("validation_error", "say: { text, to? }.");
      sayInGhost(store, threadId, null, say.text, text(say.to, "say.to"));
    } else if (body.seen !== true) throw new InboxError("validation_error", "seen: true.");
    const ghostId = store.ghostIdOf(threadId);
    if (ghostId) store.markGhostRootSeen(ghostId);
    return Response.json(read());
  } catch (error) {
    return refusal(error);
  }
}
