/**
 * Take back a reply here that went to an agent on another linked computer: that computer says yes first. It alone
 * knows whether the agent has the reply, so one taken back here before it answered could be delivered there as well.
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
  /** Null: not linked any more. */
  online: (machine: string) => boolean | null;
  marks: (machine: string) => readonly string[];
  nameOf: (machine: string) => string | null;
  hold: (machine: string, route: string, body: Record<string, unknown>, thread: string, waitMs: number, own: { follows?: string; send_by?: string }) => Promise<OutboxEntry | null> | null;
  held: (key: string) => OutboxEntry | null;
  cancel: (key: string) => OutboxEntry | null;
  commandFor: (reply: InboxMessage, session: string, now: boolean) => InboxReplyCommand;
  waitMs?: number;
}

const neverLanded = (entry: OutboxEntry) => entry.state === "cancelled" || entry.state === "refused" || (entry.state === "queued" && !entry.left);

export function createFarTakeBack(deps: FarTakeBackDeps) {
  const { store } = deps;
  const waitMs = deps.waitMs ?? ANSWER_WAIT_MS;
  const running = new Map<string, Promise<() => void>>();

  const run = async (message: InboxMessage): Promise<() => void> => {
    const undo: (() => void)[] = [];
    const giveBack = () => {
      if (!store.message(message.id)?.taken_back_at) for (const one of undo.splice(0)) one();
    };
    // Refused here anyway, in its own words.
    if (message.taken_back_at || !store.takeBackable(message.id)) return giveBack;
    const refuse = (error: InboxError): never => {
      giveBack();
      throw error;
    };
    const asks = (machine: string) => deps.marks(machine).includes(TAKE_BACK_ASKS_MARK);
    const members = [...store.farSessions(message.thread_id)].filter(([session]) => store.isFor(message, session)).sort(([, a], [, b]) => Number(asks(b.machine)) - Number(asks(a.machine)));
    let olderAgreed = false;
    for (const [session, { machine, host }] of members) {
      const wakeKey = `far-wake:${message.id}:${session}`;
      let n = 1;
      while (deps.held(`${wakeKey}:ask:${n}`) || deps.held(`${wakeKey}:back:${n}`)) n++;
      let wake = wakeKey;
      for (let i = n - 1; i > 0 && wake === wakeKey; i--) if (deps.held(`${wakeKey}:back:${i}`)) wake = `${wakeKey}:back:${i}`;
      const now = store.isOwner(message, session) ? message.deliver_now_at : message.tags?.find((t) => t.session === session)?.deliver_now_at;
      const sent = [wake, ...(now ? [`${wakeKey}:now:${now}`] : [])].flatMap((key) => deps.held(key) ?? []);
      // Unlinked since: nobody there is asked, and nothing there is told.
      if (sent.length === 0 || deps.online(machine) === null) continue;
      const write = (key: string, body: Record<string, unknown>, wait: number, own: { follows?: string; send_by?: string }) =>
        deps.hold(machine, FAR_WAKE_ROUTE, { idempotency_key: key, reply_id: message.id, thread_id: message.thread_id, session, host, ...body }, message.thread_id, wait, own);
      const putBack = (own: { follows?: string }) => () => {
        try {
          void write(`${wakeKey}:back:${n}`, { replaces: true, restores: true, written_at: message.created_at, command: deps.commandFor(message, session, !!now) }, 0, own);
        } catch {
          // Unlinked meanwhile.
        }
      };
      if (sent.every(neverLanded)) {
        const waiting = sent.filter((entry) => entry.state === "queued");
        const stopped = waiting.filter((entry) => deps.cancel(entry.key)?.state === "cancelled");
        if (stopped.length > 0) undo.push(putBack({}));
        if (stopped.length === waiting.length) continue;
      }
      const away = () => new InboxError("cannot_take_back", `${deps.nameOf(machine) ?? "The other computer"} cannot be reached now.`);
      if (!deps.online(machine)) refuse(away());
      // What an older computer gave up it cannot hand its agent again: asked last, once nothing else refuses.
      const older = !asks(machine);
      if (older && !store.takeBackable(message.id)) return giveBack;
      const key = `${wakeKey}:ask:${n}`;
      const entry = await write(key, { withdrawn: true, ask: true }, waitMs, { send_by: new Date(Date.now() + waitMs).toISOString() });
      if (!entry) continue;
      const answer = entry.state === "delivered" ? (entry.answer as { had?: unknown; by?: unknown } | null) : null;
      if (answer?.had === true) {
        if (older && olderAgreed) continue;
        if (older) undo.push(putBack({ follows: key }));
        refuse(new InboxError("agent_has_it", "The agent already has this message.", { by: answer.by === "handing" ? "handing" : "handed", session, host }));
      }
      if (older && (answer || entry.left)) {
        olderAgreed = true;
        continue;
      }
      undo.push(putBack({ follows: key }));
      if (!answer) refuse(away());
    }
    return giveBack;
  };

  /**
   * Before `message` is taken back here: every linked computer it went to gives it up, or this throws. Call what it
   * answers when the take-back is refused here after all: the reply then goes to its agents again.
   */
  return async (message: InboxMessage): Promise<() => void> => {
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
  };
}
