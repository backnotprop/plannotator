/**
 * Take back, or move to another session, a reply here that went to an agent on another linked computer: that computer says yes first. It alone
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
import { FAR_WAKE_ROUTE, farWakeKey, slashIfItFits, whoseNoteOf } from "./inbox-far-tags";
import { DELIVERED_KEPT_MS } from "./inbox-far-wakes";
import { OUTBOX_KEEP_SETTLED_MS, type OutboxEntry } from "./inbox-outbox";

/** A computer with it answers `ask`, counts its connections' claims, and gives the reply back to its agent (`restores`). */
export const TAKE_BACK_ASKS_MARK = "take-back-asks";
export const WAKES_TOGETHER_MARK = "wakes-together";
const ANSWER_WAIT_MS = 6_000;

export interface FarTakeBackDeps {
  store: Pick<InboxStore, "farSessions" | "ghostParentOf" | "isFor" | "isOwner" | "mayHaveGone" | "message" | "pendingReplies" | "removedFrom" | "takeBackable" | "thread" | "threadsMaybeOwed">;
  /** Null: not linked any more. */
  online: (machine: string) => boolean | null;
  /** Null: not heard from since this start. */
  marks: (machine: string) => readonly string[] | null;
  /** Linked, and `relinked` still to come. */
  justLinked: (machine: string) => boolean;
  /** `relinked` for a computer it had to leave something of. */
  goOver: (machine: string) => void;
  nameOf: (machine: string) => string | null;
  hold: (machine: string, route: string, body: Record<string, unknown>, thread: string, waitMs: number, own: { follows?: string; send_by?: string; again?: boolean }) => Promise<OutboxEntry | null> | null;
  held: (key: string) => OutboxEntry | null;
  /** Everything held for the linked computers, settled too. */
  allHeld: () => OutboxEntry[];
  cancel: (key: string) => OutboxEntry | null;
  commandFor: (reply: InboxMessage, session: string, now: boolean) => InboxReplyCommand;
  /** `reply` moved off `session`: what that computer said of it there no longer stands. */
  movedOff?: (reply: string, session: string) => void;
  waitMs?: number;
}

/** Surely not there. One that carries older replies is not called back from the queue: they would go with it. */
const neverLanded = (entry: OutboxEntry) => entry.state === "refused" || (!entry.left && (entry.state === "cancelled" || (entry.state === "queued" && !entry.body.earlier)));

export function createFarTakeBack(deps: FarTakeBackDeps) {
  const { store } = deps;
  const waitMs = deps.waitMs ?? ANSWER_WAIT_MS;
  const running = new Map<string, Promise<unknown>>();
  /** The threads `relinked` left for later, as a reply in them was being taken back or moved. */
  const left = new Map<string, Set<string>>();
  const waiting = new Set<string>();
  /** What `machine`'s agents are owed in `thread` is still to be gone over by `relinked`: sent on its own now, a newer reply would leave the older ones behind. */
  const waits = (machine: string, thread: string): boolean => deps.justLinked(machine) && !(deps.marks(machine) && left.get(machine)?.has(thread) === false);
  const away = (machine: string) => new InboxError("cannot_take_back", `${deps.nameOf(machine) ?? "The other computer"} cannot be reached now.`, { machine });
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

  /** Nothing in the thread since says `session` is done with the reply: no archive, nothing from that agent, no later reply it has. `promised`: its Take back was refused, so the person expects it to arrive, also after a later one. */
  const stillWaits = (message: InboxMessage, session: string, promised = false): boolean => {
    const thread = store.thread(message.thread_id);
    const at = thread?.messages.findIndex((m) => m.id === message.id) ?? -1;
    if (!thread || at < 0 || thread.messages[0]!.resolved_at || store.removedFrom(message.thread_id).has(session)) return false;
    return !thread.messages.slice(at + 1).some((later) => (later.author.kind === "agent" && later.author.session === session) || (!promised && store.isFor(later, session) && tagOf(later, session)?.delivery));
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
    ...whoseNoteOf(store, message),
    command: slashIfItFits(deps.commandFor(message, session, !!tagOf(message, session)?.deliver_now_at)),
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

  /** Not taken back here: each agent whose computer gave the reply up, or may have, gets it again, once (the same key). `relinks`: the computer `relinked` is going over. */
  const handAgain = (reply: string, relinks?: string): void => {
    const message = store.message(reply);
    if (!message || message.taken_back_at) return;
    for (const [session, { machine }] of store.farSessions(message.thread_id)) {
      if (deps.online(machine) === null || (machine !== relinks && waits(machine, message.thread_id)) || !store.isFor(message, session) || tagOf(message, session)?.delivery || store.mayHaveGone(reply, session)) continue;
      orLater(reply, () => {
        const way = wayBack(message, session, machine === relinks);
        if (way && (!way.own.again || stillWaits(message, session, true))) sendBack(message, session, way);
      });
    }
  };

  /** Nothing of it is there: it never left, or was called back before it did. */
  const calledBack = (sent: OutboxEntry[]): boolean => {
    if (!sent.every(neverLanded)) return false;
    const waiting = sent.filter((entry) => entry.state === "queued");
    return waiting.filter((entry) => deps.cancel(entry.key)?.state === "cancelled").length === waiting.length;
  };

  /**
   * `message` moves off `session`: whether its computer says the agent has it. One that is away is told once it is
   * reached: the move does not wait for it. An older one is not told, as in `ask`.
   */
  const keeps = async (message: InboxMessage, session: string): Promise<boolean> => {
    const far = store.farSessions(message.thread_id).get(session);
    const marks = far && deps.marks(far.machine);
    if (!far || deps.online(far.machine) === null || (marks && !marks.includes(TAKE_BACK_ASKS_MARK))) return false;
    const { wakeKey, n, sent } = sentOf(message, session);
    if (calledBack(sent)) return false;
    const entry = await write(message, session, `${wakeKey}:ask:${n}`, { withdrawn: true, ask: true }, waitMs, {});
    return entry?.state === "delivered" && (entry.answer as { had?: unknown } | null)?.had === true;
  };

  const ask = async (message: InboxMessage): Promise<void> => {
    // Refused here anyway, in its own words.
    if (message.taken_back_at || !store.takeBackable(message.id)) return;
    for (const [session, { machine, host }] of store.farSessions(message.thread_id)) {
      const marks = deps.marks(machine);
      if (!store.isFor(message, session) || (marks && !marks.includes(TAKE_BACK_ASKS_MARK))) continue;
      const { wakeKey, n, sent } = sentOf(message, session);
      // Unlinked since: nobody there is asked, and nothing there is told.
      if (deps.online(machine) === null || calledBack(sent)) continue;
      if (!marks || !deps.online(machine)) throw away(machine);
      const entry = await write(message, session, `${wakeKey}:ask:${n}`, { withdrawn: true, ask: true }, waitMs, { send_by: new Date(Date.now() + waitMs).toISOString() });
      if (!entry) continue;
      if (entry.state !== "delivered") throw away(machine);
      const answer = entry.answer as { had?: unknown; by?: unknown } | null;
      if (answer?.had === true) throw new InboxError("agent_has_it", "The agent already has this message.", { by: answer.by === "handing" ? "handing" : "handed", session, host });
    }
  };

  /** Whether `reply` is being taken back or moved now: its thread is then left, and `machine` gone over again once that ended. */
  const underWay = (reply: string, machine: string): boolean => {
    const busy = running.get(reply);
    if (!busy) return false;
    const thread = store.message(reply)?.thread_id;
    if (thread) left.get(machine)?.add(thread);
    if (!waiting.has(machine)) {
      waiting.add(machine);
      void busy
        .catch(() => {})
        // What it decided is written right after it.
        .then(() => Bun.sleep(0))
        .then(() => {
          waiting.delete(machine);
          orLater(reply, () => deps.goOver(machine));
        });
    }
    return true;
  };

  /** What `machine` may still hold for an agent that no longer gets it, with no word there of that: the unlink dropped it, or it was taken back or moved while unlinked. */
  const withdrawAgain = (machine: string): void => {
    const went = new Map<string, { reply: string; session: string; host: unknown }>();
    for (const { route, machine: to, body } of deps.allHeld()) {
      if (route !== FAR_WAKE_ROUTE || to !== machine || body.withdrawn === true) continue;
      const session = String(body.session);
      for (const { reply_id } of [...((body.earlier ?? []) as { reply_id: string }[]), body]) went.set(farWakeKey(String(reply_id), session), { reply: String(reply_id), session, host: body.host });
    }
    const told = (entry: OutboxEntry | null) => entry !== null && ["queued", "sending", "delivered"].includes(entry.state);
    for (const { reply, session, host } of went.values()) {
      const message = store.message(reply);
      if (!message || (!message.taken_back_at && store.isFor(message, session)) || underWay(reply, machine)) continue;
      const { wakeKey, n, sent } = sentOf(message, session);
      const takenKey = `${wakeKey}:taken`;
      const lastAsk = deps.held(`${wakeKey}:ask:${n - 1}`);
      if (told(deps.held(takenKey)) || !sent.some((e) => e.left && e.state !== "refused" && !(told(lastAsk) && e.n < lastAsk!.n))) continue;
      const [key, how] = message.taken_back_at ? [takenKey, {}] : [`${wakeKey}:ask:${n}`, { ask: true }];
      orLater(reply, () => void deps.hold(machine, FAR_WAKE_ROUTE, { idempotency_key: key, reply_id: reply, thread_id: message.thread_id, session, host, withdrawn: true, ...how }, message.thread_id, 0, message.taken_back_at ? { again: true } : {}));
    }
  };

  /** The replies `machine` was asked to give up, or whose wake was called back. */
  const askedFor = (machine?: string): Set<string> =>
    new Set(deps.allHeld().flatMap((e) => (e.route === FAR_WAKE_ROUTE && (!machine || e.machine === machine) && (e.body.ask === true || e.state === "cancelled") ? [String(e.body.reply_id)] : [])));

  const run = async (message: InboxMessage): Promise<() => void> => {
    try {
      await ask(message);
    } catch (error) {
      handAgain(message.id);
      throw error;
    }
    return () => handAgain(message.id);
  };

  /** One at a time for a reply: a second press's yes could be undone by the first one's. */
  const alone = async <T>(messages: readonly InboxMessage[], work: () => Promise<T>): Promise<T> => {
    for (let busy; (busy = messages.find(({ id }) => running.has(id))); await Bun.sleep(0)) await running.get(busy.id)!.catch(() => {});
    const one = work();
    for (const { id } of messages) running.set(id, one);
    try {
      return await one;
    } finally {
      for (const { id } of messages) running.delete(id);
    }
  };

  /**
   * `machine` is linked again: first what was taken back or moved off its agents is withdrawn there, then what its agents are still owed goes to them, what the unlink dropped and what was
   * written since alike. A reply goes only with every newer one of its thread, in that one's own wake (`earlier`), so
   * the old words never arrive without the ones that change them. A computer without the mark, or a wake too big to
   * hold: each goes in a wake of its own, oldest first. Last, as at a start (`catchUp`), one it gave up whose Take back
   * did not go through here: that computer has kept its place, so it comes before a newer one that still waits there.
   * False: it left a thread, and is to be called again.
   */
  const relinked = (machine: string): boolean => {
    const later = new Set<string>();
    left.set(machine, later);
    orLater(`what waited for ${machine}`, () => passOver(machine, later));
    return later.size === 0;
  };

  const passOver = (machine: string, later: ReadonlySet<string>): void => {
    withdrawAgain(machine);
    const asked = askedFor(machine);
    const together = deps.marks(machine)?.includes(WAKES_TOGETHER_MARK) === true;
    const owedBy = new Map<string, InboxMessage[]>();
    for (const thread of store.threadsMaybeOwed()) {
      for (const [session, member] of store.farSessions(thread)) {
        if (member.machine !== machine) continue;
        if (!owedBy.has(session)) owedBy.set(session, store.pendingReplies(session, { tags: true }));
        const owed = owedBy.get(session)!.filter((m) => m.thread_id === thread);
        if (owed.filter((m) => underWay(m.id, machine)).length > 0) continue;
        const going: { message: InboxMessage; way: Way }[] = [];
        for (const message of owed.reverse()) {
          const way = stillWaits(message, session, asked.has(message.id)) && !goneElsewhere(message, session) ? wayBack(message, session, true) : null;
          if (!way) break;
          going.unshift({ message, way });
        }
        const newest = going.pop();
        if (!newest) continue;
        if (together && going.length > 0) {
          try {
            sendBack(newest.message, session, newest.way, going.map((one) => one.message));
            continue;
          } catch {
            // Too big to hold as one.
          }
        }
        for (const { message, way } of [...going, newest]) orLater(message.id, () => sendBack(message, session, way));
      }
    }
    for (const reply of asked) if (!underWay(reply, machine) && !later.has(store.message(reply)?.thread_id ?? "")) handAgain(reply, machine);
  };

  return {
    /** Whether `reply` is being taken back or moved now, also as an earlier one that goes along. */
    leaving: (reply: string): boolean => running.has(reply),

    /**
     * Before `message` is taken back here: every linked computer it went to gives it up, or this throws. Call what it
     * answers when the take-back is refused here after all: the reply then goes to its agents again.
     */
    before: (message: InboxMessage): Promise<() => void> => alone([message], () => run(store.message(message.id) ?? message)),

    /**
     * Before `message`, with the `earlier` ones that go with it, moves off `from`: that session's computer gives them up.
     * A computer just linked is asked once `relinked` went over it: not in time, the move is refused, or both agents could run it.
     * Throws when its agent has `message`; `stays`: the earlier ones it has. `done`: after the move, or its refusal here.
     */
    beforeMove: async (message: InboxMessage, earlier: readonly InboxMessage[], from: string): Promise<{ stays: ReadonlySet<string>; done: (moved: boolean) => void }> => {
      const machine = store.farSessions(message.thread_id).get(from)?.machine;
      for (const end = Date.now() + waitMs; machine && waits(machine, message.thread_id); await Bun.sleep(25)) {
        if (Date.now() >= end) throw away(machine);
      }
      return alone([message, ...earlier], async () => {
        const all = [message, ...earlier];
        const kept = await Promise.all(all.map((one) => keeps(one, from)));
        if (kept[0]) {
          for (const one of earlier) handAgain(one.id);
          throw new InboxError("session_still_live", "That session is still running, so it still gets this. Nothing was changed.");
        }
        return {
          stays: new Set(all.filter((_, i) => kept[i]).map((one) => one.id)),
          done: (moved) => {
            for (const { id } of all) {
              const now = store.message(id);
              if (moved && now && !store.isFor(now, from)) deps.movedOff?.(id, from);
              handAgain(id);
            }
          },
        };
      });
    },

    catchUp: (): void => {
      for (const reply of askedFor()) handAgain(reply);
    },

    relinked,
    waits,
  };
}
