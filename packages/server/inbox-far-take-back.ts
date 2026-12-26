/**
 * Take back a reply here that went to an agent on another linked computer: that computer says yes first. It alone
 * knows whether the agent has the reply, so one taken back here before it answered could be delivered there as well.
 * What it gave up is read from the outbox alone (a question that may have landed, no way back after it, the reply not
 * taken back here), so a take-back this Inbox ended in the middle of is finished at its next start (`ready`).
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { FAR_WAKE_ROUTE } from "./inbox-far-tags";
import type { OutboxEntry } from "./inbox-outbox";

/** A computer with it answers `ask`, counts its connections' claims, and gives the reply back to its agent (`restores`). */
export const TAKE_BACK_ASKS_MARK = "take-back-asks";
const ANSWER_WAIT_MS = 6_000;

export interface FarTakeBackDeps {
  store: Pick<InboxStore, "farSessions" | "isFor" | "isOwner" | "message" | "takeBackable">;
  linked: () => readonly string[];
  /** Null: not linked any more. */
  online: (machine: string) => boolean | null;
  marks: (machine: string) => readonly string[];
  nameOf: (machine: string) => string | null;
  hold: (machine: string, route: string, body: Record<string, unknown>, thread: string, waitMs: number, own: { follows?: string; send_by?: string }) => Promise<OutboxEntry | null> | null;
  held: (key: string) => OutboxEntry | null;
  /** Everything held for `machine`, settled too. */
  heldFor: (machine: string) => OutboxEntry[];
  cancel: (key: string) => OutboxEntry | null;
  commandFor: (reply: InboxMessage, session: string, now: boolean) => InboxReplyCommand;
  /** Taken back here with no window asking: its words go in the box again. */
  takeBack: (reply: string) => Promise<unknown>;
  waitMs?: number;
}

const open = (entry: OutboxEntry) => entry.state === "queued" || entry.state === "sending";
const neverLanded = (entry: OutboxEntry) => entry.state === "refused" || (!entry.left && (entry.state === "cancelled" || entry.state === "queued"));
const hadIt = (entry: OutboxEntry) => (entry.answer as { had?: unknown } | null)?.had === true;

export function createFarTakeBack(deps: FarTakeBackDeps) {
  const { store } = deps;
  const waitMs = deps.waitMs ?? ANSWER_WAIT_MS;
  const running = new Map<string, Promise<unknown>>();
  const asks = (machine: string) => deps.marks(machine).includes(TAKE_BACK_ASKS_MARK);
  const wakeKeyOf = (reply: string, session: string) => `far-wake:${reply}:${session}`;
  const tagOf = (message: InboxMessage, session: string) => (store.isOwner(message, session) ? message : message.tags?.find((t) => t.session === session));

  /** `reply`'s wakes for `session` as sent, and the next free number for a question and its way back. */
  const sentOf = (message: InboxMessage, session: string) => {
    const wakeKey = wakeKeyOf(message.id, session);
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
  const question = (message: InboxMessage, session: string, key: string) => write(message, session, key, { withdrawn: true, ask: true }, waitMs, { send_by: new Date(Date.now() + waitMs).toISOString() });
  const giveBack = (message: InboxMessage, session: string, key: string, own: { follows?: string }) =>
    void write(message, session, key, { replaces: true, restores: true, written_at: message.created_at, command: deps.commandFor(message, session, !!tagOf(message, session)?.deliver_now_at) }, 0, own);

  /** The last question about `message` that has no way back after it, when it may have landed there and the agent did not have it. */
  const unanswered = (message: InboxMessage, session: string): { entry: OutboxEntry; n: number } | null => {
    if (message.taken_back_at || !store.isFor(message, session) || tagOf(message, session)?.delivery) return null;
    const { wakeKey, n } = sentOf(message, session);
    const entry = n > 1 && !deps.held(`${wakeKey}:back:${n - 1}`) ? deps.held(`${wakeKey}:ask:${n - 1}`) : null;
    return entry && !neverLanded(entry) && !hadIt(entry) ? { entry, n: n - 1 } : null;
  };

  /** Not taken back here: its agent gets it again. An older computer can't hand it out again: it is then taken back here, if it still can be. */
  const finish = async (reply: string, session: string): Promise<void> => {
    const message = store.message(reply);
    const machine = message && store.farSessions(message.thread_id).get(session)?.machine;
    if (!message || !machine || deps.online(machine) === null) return;
    if (message.taken_back_at || !store.isFor(message, session) || tagOf(message, session)?.delivery) return;
    const { wakeKey, n, sent } = sentOf(message, session);
    deps.cancel(`${wakeKey}:ask:${n - 1}`);
    const asked = unanswered(message, session);
    if (!asked) {
      if (sent.some((e) => e.state === "cancelled") && sent.every((e) => neverLanded(e) && !open(e))) giveBack(message, session, `${wakeKey}:back:${n}`, {});
      return;
    }
    const askKey = asked.entry.key;
    if (asks(machine)) return giveBack(message, session, `${wakeKey}:back:${asked.n}`, { follows: askKey });
    if (!deps.online(machine)) return;
    if (open(asked.entry)) {
      await question(message, session, askKey);
      deps.cancel(askKey);
    }
    const now = store.message(reply);
    const still = now && unanswered(now, session);
    if (still && !open(still.entry) && store.takeBackable(reply)) await deps.takeBack(reply);
  };
  const finishAll = async (reply: string): Promise<void> => {
    const message = store.message(reply);
    for (const session of message ? store.farSessions(message.thread_id).keys() : []) {
      try {
        await finish(reply, session);
      } catch (error) {
        process.stderr.write(`Inbox: the take-back of ${reply} is finished later: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  };

  const ask = async (message: InboxMessage): Promise<void> => {
    // Refused here anyway, in its own words.
    if (message.taken_back_at || !store.takeBackable(message.id)) return;
    const members = [...store.farSessions(message.thread_id)].filter(([session]) => store.isFor(message, session)).sort(([, a], [, b]) => Number(asks(b.machine)) - Number(asks(a.machine)));
    let olderAgreed = false;
    for (const [session, { machine, host }] of members) {
      const { wakeKey, n, sent } = sentOf(message, session);
      // Unlinked since: nobody there is asked, and nothing there is told.
      if (sent.length === 0 || deps.online(machine) === null) continue;
      if (sent.every(neverLanded)) {
        const waiting = sent.filter((entry) => entry.state === "queued");
        if (waiting.filter((entry) => deps.cancel(entry.key)?.state === "cancelled").length === waiting.length) continue;
      }
      const away = () => new InboxError("cannot_take_back", `${deps.nameOf(machine) ?? "The other computer"} cannot be reached now.`);
      if (!deps.online(machine)) {
        if (olderAgreed) continue;
        throw away();
      }
      // What an older computer gave up it cannot hand its agent again: asked last, and after its yes nothing refuses.
      const older = !asks(machine);
      if (older && !store.takeBackable(message.id)) return;
      const entry = await question(message, session, `${wakeKey}:ask:${n}`);
      if (!entry) continue;
      const answered = entry.state === "delivered";
      if (older && (entry.left || answered) && !hadIt(entry)) olderAgreed = true;
      if (olderAgreed || (answered && !hadIt(entry))) continue;
      if (!answered) throw away();
      throw new InboxError("agent_has_it", "The agent already has this message.", { by: (entry.answer as { by?: unknown }).by === "handing" ? "handing" : "handed", session, host });
    }
  };

  /** One at a time for a reply: a second press's yes could be undone by the first one's. */
  const inTurn = async <T>(reply: string, work: () => Promise<T>): Promise<T> => {
    while (running.has(reply)) {
      await running.get(reply)!.catch(() => {});
      await Bun.sleep(0);
    }
    const one = work();
    running.set(reply, one);
    try {
      return await one;
    } finally {
      running.delete(reply);
    }
  };

  return {
    /**
     * Before `message` is taken back here: every linked computer it went to gives it up, or this throws. Call what it
     * answers when the take-back is refused here after all: the reply then goes to its agents again.
     */
    before: (message: InboxMessage): Promise<() => void> =>
      inTurn(message.id, async () => {
        try {
          await ask(store.message(message.id) ?? message);
        } catch (error) {
          await finishAll(message.id);
          throw error;
        }
        return () => void inTurn(message.id, () => finishAll(message.id));
      }),

    /** Before the links open: a question that never left is not sent any more, nobody waits for its answer. */
    atStart: (): void => {
      for (const machine of deps.linked()) for (const entry of deps.heldFor(machine)) if (/^far-wake:.*:ask:\d+$/.test(entry.key)) deps.cancel(entry.key);
    },

    /** `machine` is there: a take-back that ended in the middle is finished, one way, once (the same key). */
    ready: async (machine: string): Promise<void> => {
      const replies = new Set(deps.heldFor(machine).flatMap((e) => (e.route === FAR_WAKE_ROUTE && (e.body.ask === true || e.state === "cancelled") && typeof e.body.reply_id === "string" ? [e.body.reply_id] : [])));
      for (const reply of replies) await inTurn(reply, () => finishAll(reply));
    },

    /** An older computer gave it up and it can't be taken back here: no agent gets it. */
    givenUp: (reply: string, session: string): boolean => {
      if (!deps.held(`${wakeKeyOf(reply, session)}:ask:1`)) return false;
      const message = store.message(reply);
      const machine = message && store.farSessions(message.thread_id).get(session)?.machine;
      const asked = machine ? unanswered(message, session) : null;
      return !!asked && !open(asked.entry) && !asks(machine!) && !store.takeBackable(reply);
    },
  };
}
