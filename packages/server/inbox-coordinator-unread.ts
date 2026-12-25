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
}

const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

/** Agent-facing words. */
export const COORDINATOR_UNREAD_WORDS = {
  tookBack: (id: string) => `Took back ${id} before it was delivered. Its agent will not be handed it.`,
  /** The agent runs on a computer that is away: what it took there is not known here. */
  tookBackAway: (id: string, computer: string, told: boolean) => `Took back ${id} here, but its agent runs on ${computer}, which is away: the agent may already have it.${told ? ` If so, you are told once ${computer} is back.` : ""}`,
  already: (id: string) => `${id} was taken back already.`,
  waiting: (list: readonly UnreadTell[]) =>
    `Still waiting for its agent, and delivered when it runs again: ${list.map((one) => `${one.id} (written ${when(one.at)})`).join(", ")}. If one no longer applies, take it back: plannotator inbox coordinator take-back <message>.`,
  mayHave: (computer: string) => `Its agent runs on ${computer}, which is away: it may already have what is listed.`,
  notKnown: (computer: string, why: "away" | "older" | "refused") =>
    `${why === "away" ? `${computer} is away` : why === "older" ? `Plannotator on ${computer} is too old to say` : `${computer} did not say`}${why === "older" ? "" : ", so it is not known"} which of your messages still wait for its agent. Any that do can still arrive.`,
  /** To the coordinator, in its chat. */
  arrived: (id: string, thread: string) => `The agent in ${thread} had already got ${id} when you took it back: its computer was away and says so now. If it no longer applies, tell the agent.`,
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
  /** The computer the message's agent runs on, by name, when it is another one and is away now. */
  awayOf: (message: InboxMessage) => string | null;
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

  return {
    /** For this Inbox's own door. */
    waitingHere: (threadId: string, coordinator: string) => deps.store.coordinatorWaiting(threadId, coordinator),
    takeBack(messageId: string, coordinator: string): { text: string; json: Record<string, unknown> } {
      const was = deps.store.message(messageId)?.taken_back_at;
      const message = deps.store.takeBackAsCoordinator(messageId, coordinator);
      const away = was ? null : deps.awayOf(message);
      return {
        text: was ? W.already(messageId) : away ? W.tookBackAway(messageId, away, deps.coordinator(coordinator) !== null) : W.tookBack(messageId),
        json: { thread: message.thread_id, taken_back: [messageId], ...(away ? { may_have_it: true } : {}) },
      };
    },
    /** The thread was just marked done: what the answer adds. */
    async done(c: InboxCoordinator, entry: Pick<InboxCoordinatorThread, "thread_id" | "machine">): Promise<{ text: string; json: Record<string, unknown> }> {
      let waiting: UnreadTell[];
      try {
        waiting = entry.machine ? await waitingIn(c, entry.machine, entry.thread_id) : deps.store.coordinatorWaiting(entry.thread_id, c.id);
      } catch (error) {
        if (!entry.machine || !(error instanceof InboxError)) throw error;
        return { text: W.notKnown(deps.nameOf(entry.machine), error.code === "machine_offline" ? "away" : error.code === "machine_needs_update" ? "older" : "refused"), json: { waiting: null } };
      }
      if (!waiting.length) return { text: "", json: {} };
      const first = entry.machine ? null : deps.store.message(waiting[0]!.id);
      const away = first && deps.awayOf(first);
      return { text: [W.waiting(waiting), away ? W.mayHave(away) : ""].filter(Boolean).join(" "), json: { waiting, ...(away ? { may_have_it: true } : {}) } };
    },
    /** A linked computer says its agent took a message that was taken back here meanwhile. */
    arrived(message: InboxMessage): void {
      const c = message.coordinator_note && !message.coordinator_note.agent ? deps.coordinator(message.coordinator_note.coordinator) : null;
      if (c) deps.tell(c, W.arrived(message.id, message.thread_id));
    },
  };
}
