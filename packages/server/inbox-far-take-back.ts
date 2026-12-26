/**
 * Take back, or move to another session, a reply here that went to an agent on another linked computer: that computer says yes first. It alone
 * knows whether the agent has the reply, so one taken back here before it answered could be delivered there as well.
 * An older computer is never asked: what it gave up it can't hand its agent again. It is told afterwards
 * (`onPersonMessage` in inbox-far-tags.ts).
 * What was given up is read from the outbox alone (a question that may have landed with no way back after it, the
 * reply not taken back here), so the next start finishes a take-back this Inbox ended in the middle of (`atStart`).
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
  store: Pick<InboxStore, "farSessions" | "isFor" | "isOwner" | "mayHaveGone" | "message" | "takeBackable">;
  /** Null: not linked any more. */
  online: (machine: string) => boolean | null;
  /** Null: not heard from since this start. */
  marks: (machine: string) => readonly string[] | null;
  nameOf: (machine: string) => string | null;
  hold: (machine: string, route: string, body: Record<string, unknown>, thread: string, waitMs: number, own: { follows?: string; send_by?: string }) => Promise<OutboxEntry | null> | null;
  held: (key: string) => OutboxEntry | null;
  /** Everything held for the linked computers, settled too. */
  allHeld: () => OutboxEntry[];
  cancel: (key: string) => OutboxEntry | null;
  commandFor: (reply: InboxMessage, session: string, now: boolean) => InboxReplyCommand;
  /** `reply` moved off `session`: what that computer said of it there no longer stands. */
  movedOff?: (reply: string, session: string) => void;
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

  const write = (message: InboxMessage, session: string, key: string, body: Record<string, unknown>, wait: number, own: { follows?: string; send_by?: string }) => {
    const member = store.farSessions(message.thread_id).get(session);
    return member ? deps.hold(member.machine, FAR_WAKE_ROUTE, { idempotency_key: key, reply_id: message.id, thread_id: message.thread_id, session, host: member.host, ...body }, message.thread_id, wait, own) : null;
  };

  /** Not taken back here: each agent whose computer gave the reply up, or may have, gets it again, once (the same key). */
  const handAgain = (reply: string): void => {
    const message = store.message(reply);
    if (!message || message.taken_back_at) return;
    for (const [session, { machine }] of store.farSessions(message.thread_id)) {
      if (deps.online(machine) === null || !store.isFor(message, session) || tagOf(message, session)?.delivery || store.mayHaveGone(reply, session)) continue;
      const { wakeKey, n, sent } = sentOf(message, session);
      const back = (at: number, own: { follows?: string }) =>
        void write(message, session, `${wakeKey}:back:${at}`, { replaces: true, restores: true, written_at: message.created_at, command: deps.commandFor(message, session, !!tagOf(message, session)?.deliver_now_at) }, 0, own);
      const askKey = `${wakeKey}:ask:${n - 1}`;
      try {
        const asked = n > 1 && !deps.held(`${wakeKey}:back:${n - 1}`) ? deps.cancel(askKey) ?? deps.held(askKey) : null;
        if (asked && !neverLanded(asked)) {
          if ((asked.answer as { had?: unknown } | null)?.had !== true) back(n - 1, { follows: askKey });
        } else if (sent.some((e) => e.state === "cancelled") && sent.every((e) => e.state !== "queued" && neverLanded(e))) back(n, {});
      } catch (error) {
        process.stderr.write(`Inbox: ${reply} goes to its agent again at the next start: ${error instanceof Error ? error.message : String(error)}\n`);
      }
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
      const away = () => new InboxError("cannot_take_back", `${deps.nameOf(machine) ?? "The other computer"} cannot be reached now.`, { machine });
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
     * Throws when its agent has `message`; `stays`: the earlier ones it has. `done`: after the move, or its refusal here.
     */
    beforeMove: (message: InboxMessage, earlier: readonly InboxMessage[], from: string): Promise<{ stays: ReadonlySet<string>; done: (moved: boolean) => void }> =>
      alone([message, ...earlier], async () => {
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
      }),

    atStart: (): void => {
      const given = deps.allHeld().filter((e) => e.route === FAR_WAKE_ROUTE && (e.body.ask === true || e.state === "cancelled"));
      for (const reply of new Set(given.map((e) => String(e.body.reply_id)))) handAgain(reply);
    },
  };
}
