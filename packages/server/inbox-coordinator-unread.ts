/**
 * A coordinator's messages their agent has not had (docs/agent-guides/inbox-coordinator.md, "Words not read yet"): named
 * when their thread is marked done, and taken back on request. Never ended by themselves: a `tell` may carry the
 * person's own words, and nothing marks those. For a thread on a linked computer that computer answers (`take-back` of
 * its door).
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";

export interface UnreadTell {
  id: string;
  at: string;
  /** It can't be taken back. */
  stays?: true;
  /** The other computer its agent runs on: what was taken there is not known here yet. */
  on?: string;
  away?: true;
}

const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

/** Agent-facing words. */
export const COORDINATOR_UNREAD_WORDS = {
  tookBack: (id: string) => `Took back ${id} before it was delivered. Its agent will not be handed it.`,
  /** The agent runs on another computer: until that one confirms it, what it took there is not known here. */
  tookBackThere: (id: string, far: { computer: string; away: boolean }, told: boolean) =>
    `Took back ${id} here, but its agent runs on ${far.computer}${far.away ? ", which is away" : ""}. Until ${far.computer} confirms it, the agent may already have it. ${told ? "If it does, you are told." : "Nothing tells you if it does: look in the thread."}`,
  already: (id: string) => `${id} was taken back already.`,
  alreadyThere: (id: string, computer: string) => `${id} was taken back already, but ${computer} has not confirmed it yet: its agent may already have it.`,
  waiting: (list: readonly UnreadTell[]) => {
    const each = list.map((one) => {
      const there = one.on ? `its agent on ${one.on}${one.away ? ", which is away," : ""} may already have it` : "";
      return `${one.id} (${[`written ${when(one.at)}`, there, one.stays ? "can't be taken back" : ""].filter(Boolean).join("; ")})`;
    });
    const ways = [
      list.some((one) => !one.stays) ? "If one no longer applies, take it back: plannotator inbox coordinator take-back <message>." : "",
      list.some((one) => one.stays) ? "For one that can't be taken back, tell its agent that it no longer applies." : "",
    ];
    return `Still waiting for its agent, and delivered when it runs again: ${each.join(", ")}. ${ways.filter(Boolean).join(" ")}`;
  },
  notKnown: (computer: string, why: "away" | "older" | "refused") =>
    `${why === "away" ? `${computer} is away` : why === "older" ? `Plannotator on ${computer} is too old to say` : `${computer} did not say`}${why === "older" ? "" : ", so it is not known"} which of your messages still wait for its agent. Any that do can still arrive.`,
  /** To the coordinator, in its chat. */
  arrived: (id: string, thread: string) => `The agent in ${thread} had already got ${id} when you took it back; its computer said so only now. If it no longer applies, tell the agent.`,
};

export type CoordinatorUnread = ReturnType<typeof createCoordinatorUnread>;

export function createCoordinatorUnread(deps: {
  store: {
    message: (id: string) => InboxMessage | null;
    takeBackAsCoordinator: (messageId: string, coordinator: string) => InboxMessage;
    coordinatorWaiting: (threadId: string, coordinator: string) => UnreadTell[];
  };
  coordinator: (id: string) => InboxCoordinator | null;
  ask: (machine: string, c: InboxCoordinator, body: { thread: string }) => Promise<Record<string, unknown>>;
  /** The computer the message's agent runs on when it is another one; `withdrawn`: that one confirmed the take-back. */
  farOf: (message: InboxMessage) => { computer: string; away: boolean; withdrawn: boolean } | null;
  nameOf: (machine: string) => string;
  /** Tells the coordinator, in its chat. */
  tell: (c: InboxCoordinator, body: string) => void;
}) {
  const W = COORDINATOR_UNREAD_WORDS;
  const waitingIn = async (c: InboxCoordinator, machine: string, thread: string): Promise<UnreadTell[]> => {
    const json = ((await deps.ask(machine, c, { thread })).json ?? {}) as Record<string, unknown>;
    if (!Array.isArray(json.waiting)) throw new InboxError("validation_error", "No list came back.");
    return json.waiting.filter((one): one is UnreadTell => typeof one?.id === "string" && typeof one.at === "string");
  };

  const waitingHere = (threadId: string, coordinator: string): UnreadTell[] =>
    deps.store.coordinatorWaiting(threadId, coordinator).map((one) => {
      const message = deps.store.message(one.id);
      const far = message && deps.farOf(message);
      return far ? { ...one, on: far.computer, ...(far.away ? { away: true as const } : {}) } : one;
    });

  return {
    /** For this Inbox's own door. */
    waitingHere,
    takeBack(messageId: string, coordinator: string): { text: string; json: Record<string, unknown> } {
      const was = deps.store.message(messageId)?.taken_back_at;
      const message = deps.store.takeBackAsCoordinator(messageId, coordinator);
      const at = deps.farOf(message);
      const far = at?.withdrawn ? null : at;
      return {
        text: was ? (far ? W.alreadyThere(messageId, far.computer) : W.already(messageId)) : far ? W.tookBackThere(messageId, far, deps.coordinator(coordinator) !== null) : W.tookBack(messageId),
        json: { thread: message.thread_id, taken_back: [messageId], ...(far ? { may_have_it: true } : {}) },
      };
    },
    /** The thread was just marked done: what the answer adds. */
    async done(c: InboxCoordinator, entry: Pick<InboxCoordinatorThread, "thread_id" | "machine">): Promise<{ text: string; json: Record<string, unknown> }> {
      let waiting: UnreadTell[];
      try {
        waiting = entry.machine ? await waitingIn(c, entry.machine, entry.thread_id) : waitingHere(entry.thread_id, c.id);
      } catch (error) {
        if (!entry.machine || !(error instanceof InboxError)) throw error;
        return { text: W.notKnown(deps.nameOf(entry.machine), error.code === "machine_offline" ? "away" : error.code === "machine_needs_update" ? "older" : "refused"), json: { waiting: null } };
      }
      if (!waiting.length) return { text: "", json: {} };
      return { text: W.waiting(waiting), json: { waiting, ...(waiting.some((one) => one.on) ? { may_have_it: true } : {}) } };
    },
    /** A linked computer says its agent took a message that was taken back here meanwhile. */
    arrived(message: InboxMessage): void {
      const c = message.coordinator_note && !message.coordinator_note.agent ? deps.coordinator(message.coordinator_note.coordinator) : null;
      if (c) deps.tell(c, W.arrived(message.id, message.thread_id));
    },
  };
}
