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
import { DELIVERED_KEPT_MS } from "./inbox-far-wakes";
import { OUTBOX_KEEP_SETTLED_MS, type OutboxEntry } from "./inbox-outbox";

/** A computer with it answers `ask`, counts its connections' claims, and gives the reply back to its agent (`restores`). */
export const TAKE_BACK_ASKS_MARK = "take-back-asks";
export const WAKES_TOGETHER_MARK = "wakes-together";
const ANSWER_WAIT_MS = 6_000;

export interface FarTakeBackDeps {
  store: Pick<InboxStore, "farSessions" | "isFor" | "isOwner" | "mayHaveGone" | "message" | "pendingReplies" | "removedFrom" | "takeBackable" | "thread" | "threadsMaybeOwed">;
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

/** Surely not there. One that carries older replies is not called back from the queue: they would go with it. */
const neverLanded = (entry: OutboxEntry) => entry.state === "refused" || (!entry.left && (entry.state === "cancelled" || (entry.state === "queued" && !entry.body.earlier)));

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

  /** Nothing in the thread since says `session` is done with the reply: no archive, nothing from that agent, no later reply it has. */
  const stillWaits = (message: InboxMessage, session: string): boolean => {
    const thread = store.thread(message.thread_id);
    const at = thread?.messages.findIndex((m) => m.id === message.id) ?? -1;
    if (!thread || at < 0 || thread.messages[0]!.resolved_at || store.removedFrom(message.thread_id).has(session)) return false;
    return !thread.messages.slice(at + 1).some((later) => (later.author.kind === "agent" && later.author.session === session) || (store.isFor(later, session) && tagOf(later, session)?.delivery));
  };

  type Way = { key: string; own: { follows?: string; again?: boolean } };

  /** How a reply its agent's computer gave up, or may have, gets back to `session`; null when nothing is owed there. `relinked`: also what an unlink dropped, or was written while unlinked. */
  const wayBack = (message: InboxMessage, session: string, relinked: boolean): Way | null => {
    const { wakeKey, n, sent } = sentOf(message, session);
    const askKey = `${wakeKey}:ask:${n - 1}`;
    const lastAsk = n > 1 ? deps.held(askKey) : null;
    const since = lastAsk ? sent.filter((e) => e.n > lastAsk.n) : sent;
    if (relinked) {
      // Its agent may have taken it while unlinked, and that computer forgets a delivered wake after this long.
      const gaveUp = lastAsk?.state === "delivered" && (lastAsk.answer as { had?: unknown } | null)?.had !== true;
      const settled = Math.max(...[...sent, ...(lastAsk ? [lastAsk] : [])].map((e) => (e.settled_at ? Date.parse(e.settled_at) : 0)));
      if ((gaveUp ? since : sent).some((e) => e.left && e.state !== "refused") && Date.now() - settled > DELIVERED_KEPT_MS) return null;
      // Never sent: as long as a sent one's entry would still be here to say so.
      if (sent.length === 0 && n === 1) return Date.now() - Date.parse(message.created_at) < OUTBOX_KEEP_SETTLED_MS ? { key: wakeKey, own: {} } : null;
    }
    const asked = lastAsk && since.length === 0 ? (deps.cancel(askKey) ?? lastAsk) : null;
    if (asked && !neverLanded(asked)) return (asked.answer as { had?: unknown } | null)?.had === true ? null : { key: `${wakeKey}:back:${n - 1}`, own: { follows: askKey } };
    if (sent.some((e) => e.state === "cancelled") && sent.every((e) => e.state !== "queued" && neverLanded(e))) return { key: `${wakeKey}:back:${n}`, own: {} };
    const last = sent.findLast((e) => !e.key.startsWith(`${wakeKey}:now:`));
    // A plain wake that left is not sent again: it may be in the agent's own queue there.
    const ended = last?.unlinked || last?.state === "refused" || last?.state === "parked";
    const safe = last && (last.key !== wakeKey || !last.left || last.state === "refused" || last.body.earlier);
    return relinked && ended && safe ? { key: last.key, own: { again: true } } : null;
  };

  const wakeOf = (message: InboxMessage, session: string) => ({
    ...(message.sent_again_to === session ? {} : { written_at: message.created_at }),
    command: deps.commandFor(message, session, !!tagOf(message, session)?.deliver_now_at),
  });

  const sendBack = (message: InboxMessage, session: string, way: Way, earlier: readonly InboxMessage[] = []): void => {
    const older = earlier.map((one) => ({ reply_id: one.id, key: farWakeKey(one.id, session), ...wakeOf(one, session) }));
    void write(message, session, way.key, { replaces: true, restores: true, ...wakeOf(message, session), ...(older.length > 0 ? { earlier: older } : {}) }, 0, way.own);
  };

  const orLater = (reply: string, send: () => void): void => {
    try {
      send();
    } catch (error) {
      process.stderr.write(`Inbox: ${reply} goes to its agent again later: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  };

  /** It may have gone, and not only with a wake that takes older ones along: that one's computer keeps each once, so it goes there again. */
  const goneElsewhere = (message: InboxMessage, session: string): boolean => store.mayHaveGone(message.id, session) && !deps.held(farWakeKey(message.id, session))?.body.earlier;

  /** Not taken back here: each agent whose computer gave the reply up, or may have, gets it again, once (the same key). */
  const handAgain = (reply: string): void => {
    const message = store.message(reply);
    if (!message || message.taken_back_at) return;
    for (const [session, { machine }] of store.farSessions(message.thread_id)) {
      if (deps.online(machine) === null || !store.isFor(message, session) || tagOf(message, session)?.delivery || store.mayHaveGone(reply, session)) continue;
      orLater(reply, () => {
        const way = wayBack(message, session, false);
        if (way) sendBack(message, session, way);
      });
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
     * `machine` is linked again: what its agents are still owed goes to them, what the unlink dropped and what was
     * written since alike. A reply goes only with every newer one of its thread, in that one's own wake (`earlier`), so
     * the old words never arrive without the ones that change them. A computer without the mark, or a wake too big to
     * hold, gets the newest alone.
     */
    relinked: (machine: string): void => {
      const together = deps.marks(machine)?.includes(WAKES_TOGETHER_MARK) === true;
      const owedBy = new Map<string, InboxMessage[]>();
      for (const thread of store.threadsMaybeOwed()) {
        for (const [session, member] of store.farSessions(thread)) {
          if (member.machine !== machine) continue;
          if (!owedBy.has(session)) owedBy.set(session, store.pendingReplies(session, { tags: true }));
          const going: { message: InboxMessage; way: Way }[] = [];
          for (const message of owedBy.get(session)!.filter((m) => m.thread_id === thread).reverse()) {
            const way = !running.has(message.id) && stillWaits(message, session) && !goneElsewhere(message, session) ? wayBack(message, session, true) : null;
            if (!way) break;
            going.unshift({ message, way });
          }
          const newest = going.pop();
          if (!newest) continue;
          const { message, way } = newest;
          orLater(message.id, () => {
            if (!together || going.length === 0) return sendBack(message, session, way);
            try {
              sendBack(message, session, way, going.map((one) => one.message));
            } catch {
              sendBack(message, session, way);
            }
          });
        }
      }
    },
  };
}
