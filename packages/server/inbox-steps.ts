/**
 * Thread steps on the Inbox server (approval "inbox-thread-steps",
 * 2026-11-03): the window's read of a thread's steps, and each list's
 * freshness from its session's presence.
 *
 *   GET /api/inbox/threads/:id/steps → { serverSession, on, steps: InboxStepsWire[] }
 *
 * `on` is the person's Checklist switch (config.json `inboxSteps`, on unless
 * turned off). Off: `steps` is empty, whatever the store keeps, so the window
 * shows nothing; agents keep writing their lists. Turning the switch on again
 * shows them as they are.
 *
 * Presence, never the list's age, says how fresh a list is:
 *  - a session whose connection polls (the Claude Code mod, Pi, OpenCode 2)
 *    or that the Inbox wakes itself (Codex, Qwen Code, T3): `working` while a
 *    turn runs, `idle` between turns (a connection that does not say:
 *    `working` while heard within INBOX_STEPS_WORKING_MS, then `idle`);
 *  - `ended` only on evidence (`endedOf`): the session was seen polling in
 *    this run and no longer polls, or the Inbox knows its woken thread is gone;
 *  - any other session (an MCP-only client, OpenCode 1, the mod off, Pi or
 *    OpenCode 2 without the wake, whatever host it names; the rule of
 *    "Replying when the asking session has ended" in inbox-compose.md):
 *    `working` while heard within INBOX_STEPS_WORKING_MS, `idle` up to
 *    INBOX_STEPS_IDLE_MS, then `ended`, since such an agent may come back
 *    at any time and only time says it has not.
 */

import { INBOX_SESSION_ID_PATTERN, INBOX_TIDY_OPEN_ITEM_MS, inboxStepsLeftOpen, inboxStepsProgress, type InboxStepsPresence, type InboxSteps, type InboxStepsWire } from "@plannotator/core/inbox-types";
import type { InboxStepsWake } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { saveSentAsks, type AskThreadHolder } from "./inbox-mcp-asks";
import { INBOX_STEPS_OFF_TEXT, stepsAgent } from "./inbox-mcp-steps";

/** How long a session that does not say whether a turn runs counts as working after it was last heard. */
export const INBOX_STEPS_WORKING_MS = 10 * 60_000;
/** How long a session with no evidence of an end counts as idle, not ended, after it was last heard: Tidy's idle bar. */
export const INBOX_STEPS_IDLE_MS = INBOX_TIDY_OPEN_ITEM_MS;

/** Threads told of their steps' presence as it moves. One past it follows its window's own minute (`STEPS_REFRESH_MS`). */
const STEPS_READ_KEPT = 64;

export function inboxStepsWakeOf(record: InboxSteps, now: number): InboxStepsWake | null {
  const { done, total, doing } = inboxStepsProgress(record.steps);
  if (total === 0) return null;
  const stale = inboxStepsLeftOpen(record, now);
  return { done, total, doing, ...(stale ? { stale } : {}) };
}

/** What the steps read needs from the live sessions (packages/server/inbox-sessions.ts). */
export interface InboxStepsLive {
  /** How the session is connected now (polling, or woken by the Inbox), or null when it is not. */
  deliveryConnectionOf: (session: string) => { busy: boolean | null } | null;
  /** When the session was last heard (a poll or an MCP call), or null. */
  lastHeardOf: (session: string) => number | null;
  /** Evidence that the session ended: seen polling in this run and no longer, or its woken thread known gone. */
  endedOf: (session: string) => boolean;
}

/** A list's presence now. */
export function inboxStepsPresenceOf(record: InboxSteps, live: InboxStepsLive, now: number): InboxStepsPresence {
  const session = record.agent.session ?? "";
  const heard = Math.max(live.lastHeardOf(session) ?? 0, Date.parse(record.updated_at) || 0);
  const connection = live.deliveryConnectionOf(session);
  if (connection) {
    if (connection.busy === true) return "working";
    if (connection.busy === false) return "idle";
    return now - heard <= INBOX_STEPS_WORKING_MS ? "working" : "idle";
  }
  if (live.endedOf(session)) return "ended";
  if (now - heard <= INBOX_STEPS_WORKING_MS) return "working";
  if (now - heard <= INBOX_STEPS_IDLE_MS) return "idle";
  return "ended";
}

/**
 * A list still waits on the person (the row's and the lane card's amber pause, approval
 * "inbox-checklist-spinners-2026-11-07": "only while the thread waits on the person"): a step is `waiting`, the person
 * has not answered in the thread since the list was last written (no message of theirs, no 👍 Looks good), and the
 * session has not ended (an ended session never updates its list, so its "waiting" would stay for good).
 */
export function inboxStepsWaitOnPerson(
  record: InboxSteps,
  live: InboxStepsLive,
  now: number,
  personAnsweredSince: (threadId: string, since: string) => boolean,
): boolean {
  if (!record.steps.some((step) => step.status === "waiting")) return false;
  if (personAnsweredSince(record.thread_id, record.updated_at)) return false;
  return inboxStepsPresenceOf(record, live, now) !== "ended";
}

/**
 * Tidy's rule for steps (approval "inbox-thread-steps", part 5; asked only while the switch is on): a list with a
 * step still `doing` while its session has been idle for INBOX_STEPS_IDLE_MS or more, or has ended. Idle since: the
 * session's last idle transition when its connection says (else when it was last heard), and never before the list's
 * own last write.
 */
export function inboxStepsStale(record: InboxSteps, live: InboxStepsLive & { lastIdleOf: (session: string) => number | null }, now: number): boolean {
  if (!record.steps.some((step) => step.status === "doing")) return false;
  const presence = inboxStepsPresenceOf(record, live, now);
  if (presence === "ended") return true;
  if (presence !== "idle") return false;
  const session = record.agent.session ?? "";
  const quiet = Math.max(Date.parse(record.updated_at) || 0, live.lastIdleOf(session) ?? live.lastHeardOf(session) ?? 0);
  return now - quiet >= INBOX_STEPS_IDLE_MS;
}

export function createInboxStepsRoute(options: {
  store: InboxStore;
  serverSession: string;
  live: InboxStepsLive;
  /** The person's switch, read on every request. */
  stepsOn: () => boolean;
  json: (data: unknown, status?: number) => Response;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** The answer to a tab from before a restart, or null. */
  sessionMismatch: (body: Record<string, unknown>) => Response | null;
  /** Agents keep checklists and asks here (not while code review only). */
  agentsOn: () => boolean;
  askHolder?: AskThreadHolder;
  now?: () => number;
}) {
  const { store, json } = options;
  const now = options.now ?? Date.now;

  /** A thread's lists as the window reads them, with each session's presence now. */
  const threadSteps = (threadId: string): InboxStepsWire[] => {
    const t = now();
    return store.threadSteps(threadId).map((record) => ({ ...record, presence: inboxStepsPresenceOf(record, options.live, t) }));
  };

  /** What the windows were last told of the threads whose steps they read, the most recent `STEPS_READ_KEPT`. */
  const told = new Map<string, string>();
  const presenceOf = (lists: readonly InboxStepsWire[]) => Object.fromEntries(lists.map((list) => [list.id, list.presence]));
  /** A read keeps what was told: another window's may be older than the presence this one gets. */
  const noteRead = (threadId: string, lists: readonly InboxStepsWire[]) => {
    const was = told.get(threadId) ?? JSON.stringify(presenceOf(lists));
    told.delete(threadId);
    told.set(threadId, was);
    if (told.size > STEPS_READ_KEPT) told.delete(told.keys().next().value!);
  };
  /** Each read thread whose presence moved since: list id → presence. */
  const presenceMoved = (): Record<string, Record<string, InboxStepsPresence>> => {
    const moved: Record<string, Record<string, InboxStepsPresence>> = {};
    if (!options.stepsOn()) return moved;
    for (const [threadId, was] of told) {
      const presence = presenceOf(threadSteps(threadId));
      const now = JSON.stringify(presence);
      if (now === was) continue;
      told.set(threadId, now);
      moved[threadId] = presence;
    }
    return moved;
  };

  const route = (req: Request, path: string): Response | null => {
    const match = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/steps$/.exec(path);
    if (!match) return null;
    if (req.method !== "GET") return json({ error: "Use GET." }, 405);
    const message = store.message(match[1]!);
    if (!message) return json({ error: `No thread ${match[1]}.`, code: "thread_not_found" }, 404);
    // The switch read once: `on` and `steps` always agree.
    const on = options.stepsOn();
    const steps = on ? threadSteps(message.thread_id) : [];
    if (steps.length > 0) noteRead(message.thread_id, steps);
    return json({ serverSession: options.serverSession, on, steps, asks: store.threadAsks(message.thread_id) });
  };

  /** An agent's asks, from a linked machine's Inbox (inbox-machines.ts `threadAsks`): what reads is saved, its words say the rest. */
  const agentAsks = (threadId: string, body: Record<string, unknown>): Response => {
    if (!options.agentsOn()) return json({ error: INBOX_STEPS_OFF_TEXT.replace(/^steps_off: /, ""), code: "steps_off" }, 409);
    const { session, host, name, subagent } = (body.agent && typeof body.agent === "object" ? body.agent : {}) as Record<string, unknown>;
    if (typeof session !== "string" || !INBOX_SESSION_ID_PATTERN.test(session)) return json({ error: "agent.session: a session id.", code: "validation_error" }, 422);
    const sub = subagent && typeof (subagent as { id?: unknown }).id === "string" ? { id: (subagent as { id: string }).id, name: "" } : null;
    const agent = stepsAgent({ agent_session: session, ...(typeof host === "string" ? { agent_host: host } : {}), ...(typeof name === "string" ? { agent_name: name } : {}) }, sub);
    return json({ text: saveSentAsks(store, options.askHolder, { thread_id: threadId, agent, asks: body.asks, unheard: body.unheard === true }).trim() });
  };

  /** The person's mark on an ask: `{ key, done }`; or a linked machine's agent's asks: `{ agent, asks }`. */
  const mark = async (req: Request, path: string): Promise<Response | null> => {
    const match = /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)\/asks$/.exec(path);
    if (!match) return null;
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const message = store.message(match[1]!);
    if (!message) return json({ error: `No thread ${match[1]}.`, code: "thread_not_found" }, 404);
    const body = await options.readBody(req);
    const stale = options.sessionMismatch(body);
    if (stale) return stale;
    if (body.agent !== undefined) return agentAsks(message.thread_id, body);
    if (typeof body.key !== "string" || typeof body.done !== "boolean") return json({ error: "Send { key, done }.", code: "validation_error" }, 422);
    const ask = store.markThreadAsk(message.thread_id, body.key, body.done);
    return ask ? json({ ask }) : json({ error: `No ask ${body.key} in this thread.`, code: "ask_not_found" }, 404);
  };

  return { route, mark, threadSteps, presenceMoved };
}
