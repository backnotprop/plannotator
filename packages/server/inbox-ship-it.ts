/**
 * Ship it on a thread (core inbox-ship-it.ts; docs/agent-guides/inbox-ship.md, "Ship it on a thread"). Bun only.
 *
 * - `shipWords` / `began`: the reply box's `/ship`, a normal Send whose reply carries `ship_it` (inbox.ts, the reply
 *   route): its words, files, comments and answers go as any reply's, to whom the box names, with the instruction
 *   (`SHIP_IT_INSTRUCTION`) after the words; the root gets `ship_it`, shipped by the agent that reply went to. Sent
 *   again while it ships, only the reply goes; while stuck, the instruction goes again and it ships on. `press`: the
 *   same from the route below. Only `/ship` starts it: a reply saying "ship it" is a reply like any other.
 * - `started`: New message's `/ship`. The instruction rode the first message (inbox-compose.ts); only the record.
 * - `stop`: the foot's Stop. The record goes null and the shipping session is told it is off (`SHIP_IT_STOP_LINE`).
 * - `report`: the agent's `thread_pulls` `ship`: `merged` moves the thread to Done as its `resolve_message` does (the
 *   record stays as its trace), with its words as its message when it wrote none since the instruction;
 *   `stuck` gives it back to the person, `step` ends a stuck.
 * - The reminder: every `SHIP_IT_REMIND_MS` from the press, the last reminder or the person's last words, a reminder
 *   note (`SHIP_IT_REMINDER`) to the shipping session, as a reply wakes it. None while the one before waits
 *   undelivered: when it has waited that long and the session has ended for good, the thread is stuck ("The agent's
 *   session ended."), so the person hears of it instead of reminders going nowhere. No agent to remind at all (no
 *   host, a failed launch): stuck at once. None while stuck or while the session's question waits on the person. Archived by hand, it ships on: only Stop ends it.
 *
 * Everything lives in the store (the root's `ship_it`, the notes), so a restart loses nothing: the clock reads the
 * times there on its next tick.
 */
import { SHIP_IT_INSTRUCTION, SHIP_IT_REMINDER, SHIP_IT_STOP_LINE, shipItAnswers } from "@plannotator/core/inbox-pull-handoff";
import { inboxSectionWhileShipping, SHIP_IT_REMIND_MS, shipItNoteOf, shipItOn, shipItWaiting } from "@plannotator/core/inbox-ship-it";
import { isInboxNote, type InboxListRow, type InboxMessage, type InboxShipIt, isPersonAuthor } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { agentDone } from "./inbox-agent-done";
import { shipLaunchFailed, shipSession, shipSessionEnded, shipShipper, type InboxShipAgentDeps } from "./inbox-ship-agent";
import { syncSection } from "./inbox-perf";

/** How often the clock looks; a reminder is due by `SHIP_IT_REMIND_MS`, so it is at most this late. */
const TICK_MS = 30_000;
export const SHIP_IT_ENDED_TEXT = "The agent's session ended.";
export const SHIP_IT_NO_AGENT_TEXT = "No agent is attached to this thread.";

export interface InboxShipItDeps {
  store: InboxStore;
  agents: InboxShipAgentDeps;
  /** The session runs now, here or on a linked computer. */
  live: (session: string) => boolean;
  /** The thread has a PR Ship record, ended or not (inbox-ship-store.ts). Absent: no Ship. */
  hasPullShip?: (threadId: string) => boolean;
  now?: () => number;
}

const placeholder = (session: string | null) => !session || session.startsWith("launch:");

/** The record as Ship's agent rules read a ship (inbox-ship-agent.ts): who ships it, a new session's once it starts. */
const asShip = (threadId: string, shipIt: InboxShipIt) => ({
  agent: { ...shipIt.agent, name: null },
  instruction_id: shipIt.instruction_id,
  thread_id: threadId,
  ...(placeholder(shipIt.agent.session) ? {} : { bound: true }),
});

export function createInboxShipIt(deps: InboxShipItDeps) {
  const { store } = deps;
  const now = deps.now ?? (() => Date.now());
  const messages = (threadId: string) => store.threadMessageIds(threadId).flatMap((id) => store.message(id) ?? []);
  const rootOf = (threadId: string) => {
    const root = store.message(threadId);
    if (!root || root.thread_id !== threadId) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    return root;
  };
  // The threads shipping now; filled from the store at start, so a restart picks up where it was.
  const shipping = new Set<string>();
  /** The session waits on the person: its question or action is open and they have written nothing since. */
  const asking = (all: readonly InboxMessage[], session: string | null): boolean => {
    for (const m of [...all].reverse()) {
      if (isPersonAuthor(m.author) && !isInboxNote(m)) return false;
      if (session && m.author.kind === "agent" && m.author.session === session && store.questionsOf(m.id).some((q) => q.state === "open" || q.state === "picked")) return true;
    }
    return false;
  };

  /**
   * A reply sent with `/ship` (the reply route's `ship_it`, the window's normal Send): its words, with the instruction
   * after them. While the thread ships already, only the words go, as a plain reply; a stuck thread gets the
   * instruction again and ships on (`began` ends the stuck). `instructs`: the instruction goes with them.
   */
  const shipWords = (threadId: string, said: string): { words: string; instructs: boolean } => {
    const shipIt = rootOf(threadId).ship_it;
    const instructs = !shipItOn(shipIt) || !!shipIt.stuck;
    return { words: instructs ? (said.trim() ? `${said}\n\n${SHIP_IT_INSTRUCTION}` : SHIP_IT_INSTRUCTION) : said, instructs };
  };

  /** The reply that carried the instruction is written: the thread ships, by the agent the reply went to. */
  const began = (reply: InboxMessage, answered: InboxMessage): InboxShipIt => {
    const by = answered.author.kind === "agent" ? answered.author : null;
    const to = reply.to ?? (by ? { host: by.host, session: by.session } : (rootOf(reply.thread_id).to ?? null));
    const shipIt: InboxShipIt = { at: reply.created_at, agent: { host: to?.host ?? null, session: to?.session ?? null }, instruction_id: reply.id };
    store.setShipIt(reply.thread_id, shipIt);
    shipping.add(reply.thread_id);
    return shipIt;
  };

  /** The route's `on: true` (a window from before `/ship` rode the reply): as a `/ship` reply to the latest agent. */
  const press = (threadId: string, idempotencyKey: string, said = ""): InboxShipIt => {
    const root = rootOf(threadId);
    const answered = [...messages(threadId)].reverse().find((m) => m.author.kind === "agent") ?? root;
    const { words, instructs } = shipWords(threadId, said);
    if (!instructs && !said) return root.ship_it!;
    const { reply } = store.sendReply(answered.id, { words, questions: [], idempotency_key: idempotencyKey });
    return instructs ? began(reply, answered) : rootOf(threadId).ship_it!;
  };

  const started = (first: InboxMessage): void => {
    const shipIt: InboxShipIt = { at: first.created_at, agent: { host: first.to?.host ?? null, session: first.to?.session ?? null }, instruction_id: first.id };
    store.setShipIt(first.thread_id, shipIt);
    shipping.add(first.thread_id);
  };

  const stop = (threadId: string): void => {
    const root = rootOf(threadId);
    shipping.delete(threadId);
    if (!shipItOn(root.ship_it)) return;
    const who = shipShipper(deps.agents, asShip(threadId, root.ship_it));
    store.setShipIt(threadId, null);
    if (who) store.tellShip(threadId, { body: SHIP_IT_STOP_LINE, to: who, ship_note: { ship: shipItNoteOf(threadId), kind: "stop" } });
  };

  /** The session as it writes in this thread. */
  const authorOf = (all: readonly InboxMessage[], shipIt: InboxShipIt, session: string) => {
    const said = [...all].reverse().find((m) => m.author.kind === "agent" && m.author.session === session)?.author;
    return said?.kind === "agent" ? said : { kind: "agent" as const, host: shipIt.agent.host, session, name: null };
  };

  /** The one thread this session ships, under its own id or the one its conversation goes on from; null for none or several. */
  const shipsOne = (session: string): string | null => {
    const mine = [session, ...store.cameFrom(session)];
    let found: string | null = null;
    for (const id of shipping) {
      const shipIt = store.threadShipIt(id);
      const by = shipItOn(shipIt) ? shipSession(deps.agents, asShip(id, shipIt)) : null;
      if (!by || !mine.includes(by)) continue;
      if (found) return null;
      found = id;
    }
    return found;
  };

  /** Ship was started on this thread's PR. Shipped from another thread since, its record is there; the notes stay here. */
  const pullShipped = (threadId: string): boolean => !!deps.hasPullShip?.(threadId) || messages(threadId).some((m) => m.ship_note?.kind === "watch" || m.ship_note?.kind === "stop");

  /**
   * The agent's `thread_pulls` `ship` in a Ship it thread: its answer, or null when the thread ships nothing here. Only
   * a session in the thread changes it. Stuck, its words are its question in the thread, so the thread comes back to
   * the person as any that asks them: its group, bold, notified; once, while that question is open. `elsewhere`: a
   * thread never set to Ship it (nor its PR to Ship) reports for the one thread this session ships, so a report made
   * from a thread it started by mistake still lands. A shipped or stopped thread never reports for another.
   */
  const report = (named: string, kind: "step" | "stuck" | "merged", text: string, session: string | null, elsewhere = false): string | null => {
    const threadId = elsewhere && session && store.threadShipIt(named) === undefined && !pullShipped(named) ? (shipsOne(session) ?? named) : named;
    const root = store.message(threadId);
    const shipIt = root?.ship_it;
    if (!shipItOn(shipIt)) return null;
    if (!session || !store.isThreadMember(threadId, session)) return shipItAnswers.notMember;
    const at = new Date(now()).toISOString();
    if (kind === "merged") {
      store.setShipIt(threadId, { ...shipIt, stuck: null, shipped: { at, text } });
      shipping.delete(threadId);
      // Archived by hand: it stays there, quietly.
      if (root!.resolved_at !== null) return shipItAnswers.archived;
      const all = messages(threadId);
      const told = all.slice(all.findIndex((m) => m.id === shipIt.instruction_id) + 1).some((m) => m.author.kind === "agent" && m.author.session === session && store.questionsOf(m.id).length === 0);
      const author = authorOf(all, shipIt, session);
      if (!told) store.sendMessage({ project_id: root!.project_id, author, body: text.trim() || "Shipped.", reply_to: all.at(-1)?.id ?? threadId });
      const done = agentDone(store, threadId, { session, host: author.host }, deps.live);
      return ` Shipped. ${done.text}`;
    }
    if (kind === "stuck") {
      const all = messages(threadId);
      if (!asking(all, session)) store.sendMessage({ project_id: root!.project_id, author: authorOf(all, shipIt, session), body: `:::question\n${text.trim() || "I'm stuck."}\n:::`, reply_to: all.at(-1)?.id ?? threadId });
      store.setShipIt(threadId, { ...shipIt, stuck: { at, text } });
      return shipItAnswers.stuck;
    }
    if (shipIt.stuck) store.setShipIt(threadId, { ...shipIt, stuck: null });
    return shipItAnswers.step;
  };

  const tick = (): void => {
    const at = now();
    for (const threadId of [...shipping]) {
      const shipIt = store.message(threadId)?.ship_it;
      if (!shipItOn(shipIt)) {
        shipping.delete(threadId);
        continue;
      }
      const all = messages(threadId);
      if (shipItWaiting(shipIt, all)) continue;
      const ship = asShip(threadId, shipIt);
      const who = shipShipper(deps.agents, ship);
      if (!who) {
        // No agent to remind (no host, or its launch failed): the person hears it now, not "Shipping" forever.
        if (!(shipIt.agent.host ?? store.message(shipIt.instruction_id)?.to?.host) || shipLaunchFailed(deps.agents, ship)) store.setShipIt(threadId, { ...shipIt, stuck: { at: new Date(at).toISOString(), text: SHIP_IT_NO_AGENT_TEXT } });
        continue;
      }
      if (asking(all, who.session)) continue;
      const note = shipItNoteOf(threadId);
      const newest = [...all].reverse();
      const last = newest.find((m) => m.ship_note?.ship === note && m.ship_note.kind === "remind");
      if (last && !last.delivery) {
        // The one before still waits: no second one. Gone for good, the person hears it (stuck) instead.
        if (at - Date.parse(last.created_at) >= SHIP_IT_REMIND_MS && shipSessionEnded(deps.agents, ship)) {
          store.setShipIt(threadId, { ...shipIt, stuck: { at: new Date(at).toISOString(), text: SHIP_IT_ENDED_TEXT } });
        }
        continue;
      }
      const spoke = newest.find((m) => isPersonAuthor(m.author) && !isInboxNote(m))?.created_at;
      const since = Math.max(Date.parse(shipIt.at), last ? Date.parse(last.created_at) : 0, spoke ? Date.parse(spoke) : 0);
      if (at - since < SHIP_IT_REMIND_MS) continue;
      store.tellShip(threadId, { body: SHIP_IT_REMINDER, to: who, ship_note: { ship: note, kind: "remind" } });
    }
  };

  /** A list row with its record: placed while it ships (Quiet, or Waiting on you when stuck), as it is once shipped. */
  const row = (listed: InboxListRow): InboxListRow => {
    const shipIt = store.threadShipIt(listed.thread_id);
    if (!shipIt) return listed;
    if (!shipItOn(shipIt)) return { ...listed, ship_it: shipIt };
    const waiting = shipItWaiting(shipIt, messages(listed.thread_id));
    const section = inboxSectionWhileShipping(listed, waiting);
    // A stuck the person has answered is shipping again: the row says so (its `stuck` only while it waits on them).
    return { ...listed, ship_it: waiting ? shipIt : { ...shipIt, stuck: null }, section, ...(section === "quiet" ? { unread: false } : {}) };
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  const resume = (): void => {
    for (const listed of store.listRows({ inbox: "all" })) if (shipItOn(store.threadShipIt(listed.thread_id))) shipping.add(listed.thread_id);
    timer ??= setInterval(() => syncSection("timer:ship-it", tick), TICK_MS);
    (timer as { unref?: () => void }).unref?.();
  };
  const close = (): void => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return { shipWords, began, press, started, stop, report, tick, row, resume, close };
}

export type InboxShipItControl = ReturnType<typeof createInboxShipIt>;

const SHIP_IT_PATH = /^\/api\/inbox\/threads\/([A-Za-z0-9_-]{1,80})\/ship-it$/;

/**
 * `POST /api/inbox/threads/:id/ship-it` `{ on, idempotency_key, words? }`: `/ship` (`on: true`, `words` what followed it)
 * or Stop (`false`); answers `{ ship_it, words }`, `words: true` once the words went (an Inbox before them leaves it out).
 */
export async function shipItRoute(req: Request, path: string, shipIt: InboxShipItControl, store: Pick<InboxStore, "message">, readBody: (req: Request) => Promise<Record<string, unknown>>, serverSession: string): Promise<Response | null> {
  const match = SHIP_IT_PATH.exec(path);
  if (!match) return null;
  if (req.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405 });
  const body = await readBody(req);
  if (checkServerSession(body, serverSession) === "mismatch") return Response.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), { status: 409 });
  const threadId = match[1]!;
  try {
    if (typeof body.on !== "boolean") throw new InboxError("validation_error", "on: true to ship it, false to stop.", { field: "on" });
    if (body.on) {
      const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
      if (!key) throw new InboxError("validation_error", "idempotency_key: required.", { field: "idempotency_key" });
      const words = typeof body.words === "string" ? body.words.trim() : "";
      return Response.json({ ship_it: shipIt.press(threadId, key, words), words: true });
    }
    shipIt.stop(threadId);
    return Response.json({ ship_it: store.message(threadId)?.ship_it ?? null });
  } catch (error) {
    if (error instanceof InboxError) return Response.json({ code: error.code, error: error.message }, { status: error.code === "thread_not_found" || error.code === "message_not_found" ? 404 : 422 });
    throw error;
  }
}
