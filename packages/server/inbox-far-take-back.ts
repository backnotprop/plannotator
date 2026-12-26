/**
 * Take back a reply here that went to an agent on another linked computer: that computer says yes first. It alone
 * knows whether the agent has the reply, so one taken back here before it answered could be delivered there as well.
 * An older computer is never asked: what it gave up it can't hand its agent again. It is told afterwards
 * (`onPersonMessage` in inbox-far-tags.ts).
 * What was given up is read from the outbox alone (a question that may have landed with no way back after it, the
 * reply not taken back here), so the next start finishes a take-back this Inbox ended in the middle of (`catchUp`).
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { FAR_WAKE_ROUTE, farWakeKey } from "./inbox-far-tags";
import type { OutboxEntry } from "./inbox-outbox";

/** A computer with it answers `ask`, counts its connections' claims, and gives the reply back to its agent (`restores`). */
export const TAKE_BACK_ASKS_MARK = "take-back-asks";
const ANSWER_WAIT_MS = 6_000;

export interface FarTakeBackDeps {
  store: Pick<InboxStore, "farSessions" | "isFor" | "isOwner" | "mayHaveGone" | "message" | "pendingReplies" | "removedFrom" | "takeBackable" | "thread">;
  /** Null: not linked any more. */
  online: (machine: string) => boolean | null;
  /** Null: not heard from since this start. */
  marks: (machine: string) => readonly string[] | null;
  nameOf: (machine: string) => string | null;
  hold: (machine: string, route: string, body: Record<string, unknown>, thread: string, waitMs: number, own: { follows?: string; send_by?: string; again?: boolean }) => Promise<OutboxEntry | null> | null;
  held: (key: string) => OutboxEntry | null;
  /** Everything held for the linked computers, settled too. */
  allHeld: () => OutboxEntry[];
  cancel: (key: string) => OutboxEntry | null;
  commandFor: (reply: InboxMessage, session: string, now: boolean) => InboxReplyCommand;
  waitMs?: number;
}

const neverLanded = (entry: OutboxEntry) => entry.state === "refused" || (!entry.left && (entry.state === "cancelled" || entry.state === "queued"));

export function createFarTakeBack(deps: FarTakeBackDeps) {
  const { store } = deps;
  const waitMs = deps.waitMs ?? ANSWER_WAIT_MS;
  const running = new Map<string, Promise<unknown>>();
  const tagOf = (message: InboxMessage, session: string) => (store.isOwner(message, session) ? message : message.tags?.find((t) => t.session === session));

  /** The reply's wakes for `session` as sent, and the next free number for a question and its way back. */
  const sentOf = (message: InboxMessage, session: string) => {
    const wakeKey = farWakeKey(message.id, session);
    const keys = [wakeKey];
    let n = 1;
    for (; deps.held(`${wakeKey}:ask:${n}`) || deps.held(`${wakeKey}:back:${n}`); n++) keys.push(`${wakeKey}:back:${n}`);
    const now = tagOf(message, session)?.deliver_now_at;
    if (now) keys.push(`${wakeKey}:now:${now}`);
    return { wakeKey, n, sent: keys.flatMap((key) => deps.held(key) ?? []) };
  };

  const write = (message: InboxMessage, session: string, key: string, body: Record<string, unknown>, wait: number, own: { follows?: string; send_by?: string; again?: boolean }) => {
    const member = store.farSessions(message.thread_id).get(session);
    return member ? deps.hold(member.machine, FAR_WAKE_ROUTE, { idempotency_key: key, reply_id: message.id, thread_id: message.thread_id, session, host: member.host, ...body }, message.thread_id, wait, own) : null;
  };

  /** The thread still shows the reply as waiting for `session`: no archive, nothing from that agent since, no later reply it has. */
  const stillWaits = (message: InboxMessage, session: string): boolean => {
    const thread = store.thread(message.thread_id);
    const at = thread?.messages.findIndex((m) => m.id === message.id) ?? -1;
    if (!thread || at < 0 || thread.messages[0]!.resolved_at || store.removedFrom(message.thread_id).has(session)) return false;
    if (thread.messages.slice(at + 1).some((later) => (later.author.kind === "agent" && later.author.session === session) || (store.isFor(later, session) && tagOf(later, session)?.delivery))) return false;
    return store.pendingReplies(session, { tags: true }).some((owed) => owed.id === message.id);
  };

  /** Not taken back here: each agent whose computer gave the reply up, or may have, gets it again, once (the same key). */
  const handAgain = (reply: string, relinked = false): void => {
    const message = store.message(reply);
    if (!message || message.taken_back_at) return;
    for (const [session, { machine }] of store.farSessions(message.thread_id)) {
      if (deps.online(machine) === null || !store.isFor(message, session) || tagOf(message, session)?.delivery || store.mayHaveGone(reply, session)) continue;
      if (relinked && !stillWaits(message, session)) continue;
      const { wakeKey, n, sent } = sentOf(message, session);
      const again = (key: string, own: { follows?: string; again?: boolean }) =>
        void write(message, session, key, { replaces: true, restores: true, written_at: message.created_at, command: deps.commandFor(message, session, !!tagOf(message, session)?.deliver_now_at) }, 0, own);
      const askKey = `${wakeKey}:ask:${n - 1}`;
      const last = sent.findLast((e) => !e.key.startsWith(`${wakeKey}:now:`));
      try {
        const asked = n > 1 && !deps.held(`${wakeKey}:back:${n - 1}`) ? deps.cancel(askKey) ?? deps.held(askKey) : null;
        if (asked && !neverLanded(asked)) {
          if ((asked.answer as { had?: unknown } | null)?.had !== true) again(`${wakeKey}:back:${n - 1}`, { follows: askKey });
        } else if (sent.some((e) => e.state === "cancelled") && sent.every((e) => e.state !== "queued" && neverLanded(e))) again(`${wakeKey}:back:${n}`, {});
        else if (relinked && last?.unlinked && (last.key !== wakeKey || !last.left)) again(last.key, { again: true });
      } catch (error) {
        process.stderr.write(`Inbox: ${reply} goes to its agent again at the next start: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  };

  const ask = async (message: InboxMessage): Promise<void> => {
    // Refused here anyway, in its own words.
    if (message.taken_back_at || !store.takeBackable(message.id)) return;
    for (const [session, { machine, host }] of store.farSessions(message.thread_id)) {
      const marks = deps.marks(machine);
      if (!store.isFor(message, session) || (marks && !marks.includes(TAKE_BACK_ASKS_MARK))) continue;
      const { wakeKey, n, sent } = sentOf(message, session);
      // Unlinked since: nobody there is asked, and nothing there is told.
      if (sent.length === 0 || deps.online(machine) === null) continue;
      if (sent.every(neverLanded)) {
        const waiting = sent.filter((entry) => entry.state === "queued");
        if (waiting.filter((entry) => deps.cancel(entry.key)?.state === "cancelled").length === waiting.length) continue;
      }
      const away = () => new InboxError("cannot_take_back", `${deps.nameOf(machine) ?? "The other computer"} cannot be reached now.`);
      if (!marks || !deps.online(machine)) throw away();
      const entry = await write(message, session, `${wakeKey}:ask:${n}`, { withdrawn: true, ask: true }, waitMs, { send_by: new Date(Date.now() + waitMs).toISOString() });
      if (!entry) continue;
      if (entry.state !== "delivered") throw away();
      const answer = entry.answer as { had?: unknown; by?: unknown } | null;
      if (answer?.had === true) throw new InboxError("agent_has_it", "The agent already has this message.", { by: answer.by === "handing" ? "handing" : "handed", session, host });
    }
  };

  const run = async (message: InboxMessage): Promise<() => void> => {
    try {
      await ask(message);
    } catch (error) {
      handAgain(message.id);
      throw error;
    }
    return () => handAgain(message.id);
  };

  return {
    /**
     * Before `message` is taken back here: every linked computer it went to gives it up, or this throws. Call what it
     * answers when the take-back is refused here after all: the reply then goes to its agents again.
     */
    before: async (message: InboxMessage): Promise<() => void> => {
      // One at a time: a second press's yes could be undone by the first one's.
      while (running.has(message.id)) {
        await running.get(message.id)!.catch(() => {});
        await Bun.sleep(0);
      }
      const one = run(store.message(message.id) ?? message);
      running.set(message.id, one);
      try {
        return await one;
      } finally {
        running.delete(message.id);
      }
    },

    catchUp: (): void => {
      const given = deps.allHeld().filter((e) => e.route === FAR_WAKE_ROUTE && (e.body.ask === true || e.state === "cancelled"));
      for (const reply of new Set(given.map((e) => String(e.body.reply_id)))) handAgain(reply);
    },

    /**
     * `machine` is linked again: what its unlink dropped goes to its agent, while the thread still shows it as waiting.
     * Only a wake that never left (one that did may be in the agent's own queue there) and a reply on its way back.
     */
    relinked: (machine: string): void => {
      const dropped = deps.allHeld().filter((e) => e.machine === machine && e.route === FAR_WAKE_ROUTE && e.unlinked);
      for (const reply of new Set(dropped.map((e) => String(e.body.reply_id)))) handAgain(reply, true);
    },
  };
}
