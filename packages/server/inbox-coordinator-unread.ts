/**
 * A coordinator's words its agent has not had yet (docs/agent-guides/inbox-coordinator.md, "Words not read yet"): taken
 * back on request, and ended with the thread when it is marked done, so nothing of it starts that agent days later. Only
 * a coordinator's `tell`: the person's own replies always arrive. For a thread on a linked computer that computer does
 * both (`take-back` of its door).
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";

const ids = (list: readonly string[]) => list.join(", ");
const it = (list: readonly string[]) => (list.length === 1 ? "it" : "they");

/** Agent-facing words. */
export const COORDINATOR_UNREAD_WORDS = {
  tookBack: (id: string) => `Took back ${id}. Its agent had not got it and never will.`,
  already: (id: string) => `${id} was taken back already. Its agent never got it.`,
  ended: (list: readonly string[]) => `Its agent had not got ${ids(list)} yet, so ${it(list)} ended with the thread and will not reach it.`,
  going: (list: readonly string[]) => `${ids(list)} ${list.length === 1 ? "is" : "are"} being handed to its agent right now.`,
  away: (computer: string) => `${computer} is away: what its agent there has not got yet ends when ${computer} is back.`,
  older: (computer: string) => `Plannotator on ${computer} is too old to end what its agent there has not got yet, so that can still reach it.`,
  endedLate: (thread: string, list: readonly string[]) => `${thread} is done, and its agent never got ${ids(list)} from you: ${it(list)} ended with the thread and will not reach it. Nothing to do, unless it still matters: then send it again.`,
};

export interface CoordinatorUnreadStore {
  message: (id: string) => InboxMessage | null;
  takeBackAsCoordinator: (messageId: string, coordinator: string) => InboxMessage;
  /** This coordinator's tells there that no agent has: ended now. `going`: being handed over at this moment. */
  endCoordinatorTells: (threadId: string, coordinator: string) => { ended: string[]; going: string[] };
}

export type CoordinatorUnread = ReturnType<typeof createCoordinatorUnread>;

export function createCoordinatorUnread(deps: {
  store: CoordinatorUnreadStore;
  list: () => readonly InboxCoordinator[];
  /** Keeps with a done entry that its computer has still to end what waits there. */
  owe: (coordinator: string, threadId: string, owed: boolean) => void;
  ask: (machine: string, c: InboxCoordinator, body: { thread?: string; message?: string }) => Promise<Record<string, unknown>>;
  online: (machine: string) => boolean;
  nameOf: (machine: string) => string;
  /** Tells the coordinator, in its chat. */
  tell: (c: InboxCoordinator, body: string) => void;
}) {
  const W = COORDINATOR_UNREAD_WORDS;
  /** Being handed over when their thread was done: a hand-over that fails leaves them waiting again. */
  const going = new Map<string, { coordinator: string; thread: string }>();
  let started = false;
  const asking = new Set<string>();

  const here = (thread: string, coordinator: string) => {
    const said = deps.store.endCoordinatorTells(thread, coordinator);
    const key = `${coordinator} ${thread}`;
    if (said.going.length) going.set(key, { coordinator, thread });
    else going.delete(key);
    return said;
  };
  const listOf = (value: unknown) => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);
  const there = async (c: InboxCoordinator, machine: string, thread: string) => {
    const json = ((await deps.ask(machine, c, { thread })).json ?? {}) as Record<string, unknown>;
    return { ended: listOf(json.ended), going: listOf(json.going) };
  };
  const stillDone = (coordinator: string, thread: string) => {
    const c = deps.list().find((one) => one.id === coordinator);
    return c && !c.managed.some((m) => m.thread_id === thread && isLiveEntry(m)) ? c : null;
  };
  const isTooOld = (error: unknown) => error instanceof InboxError && error.code === "machine_needs_update";

  return {
    /** For this Inbox's own door: a linked computer's coordinator marked the thread done. */
    endHere: here,
    takeBack(messageId: string, coordinator: string): { text: string; json: Record<string, unknown> } {
      const was = deps.store.message(messageId)?.taken_back_at;
      const message = deps.store.takeBackAsCoordinator(messageId, coordinator);
      return { text: was ? W.already(messageId) : W.tookBack(messageId), json: { thread: message.thread_id, taken_back: [messageId] } };
    },
    /** The thread was just marked done: what the answer adds. */
    async done(c: InboxCoordinator, entry: Pick<InboxCoordinatorThread, "thread_id" | "machine">): Promise<{ text: string; json: Record<string, unknown> }> {
      let said: { ended: string[]; going: string[] };
      try {
        said = entry.machine ? await there(c, entry.machine, entry.thread_id) : here(entry.thread_id, c.id);
      } catch (error) {
        if (!entry.machine || !(error instanceof InboxError)) throw error;
        const computer = deps.nameOf(entry.machine);
        if (isTooOld(error)) return { text: W.older(computer), json: {} };
        if (error.code !== "machine_offline") return { text: "", json: {} };
        deps.owe(c.id, entry.thread_id, true);
        return { text: W.away(computer), json: {} };
      }
      const text = [said.ended.length ? W.ended(said.ended) : "", said.going.length ? W.going(said.going) : ""].filter(Boolean).join(" ");
      return { text, json: said.ended.length ? { ended: said.ended } : {} };
    },
    /** Looked at with the delivery timer: what waits again after its thread was done, and what a computer that was away owes. */
    sweep(): void {
      const late = (c: InboxCoordinator, thread: string, ended: readonly string[]) => {
        if (ended.length) deps.tell(c, W.endedLate(thread, ended));
      };
      if (!started) {
        started = true;
        for (const c of deps.list()) for (const m of c.managed) if (m.done_at && !m.released_at && !m.machine && stillDone(c.id, m.thread_id)) late(c, m.thread_id, here(m.thread_id, c.id).ended);
      }
      for (const [key, one] of going) {
        const linked = !deps.list().some((c) => c.id === one.coordinator);
        const c = stillDone(one.coordinator, one.thread);
        if (!linked && !c) going.delete(key);
        else {
          const { ended } = here(one.thread, one.coordinator);
          if (c) late(c, one.thread, ended);
        }
      }
      for (const c of deps.list())
        for (const m of c.managed) {
          const key = `${c.id} ${m.thread_id}`;
          if (!m.tells_owed || !m.machine || asking.has(key) || !deps.online(m.machine)) continue;
          asking.add(key);
          void there(c, m.machine, m.thread_id)
            .then(
              (said) => (deps.owe(c.id, m.thread_id, false), late(c, m.thread_id, said.ended)),
              (error) => {
                if (!(error instanceof InboxError) || error.code !== "machine_offline") deps.owe(c.id, m.thread_id, false);
              },
            )
            .finally(() => asking.delete(key));
        }
    },
  };
}
