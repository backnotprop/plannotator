/**
 * A coordinator's `close` (`plannotator inbox coordinator close <thread>`), behind the experimental switch
 * `coordinator` (docs/agent-guides/inbox-coordinator.md), called by inbox-coordinator-run.ts after the commands' route
 * guards. Bun only (the Inbox).
 *
 * The thread must be one it looks after and finished (marked `done`, or its PRs merged with every step done), or one
 * whose agent only waits on the person's answer where their reply starts the same session again. Then the
 * agent it belongs to (never another that wrote there last, inbox-thread-agent.ts) ends and what it ran in closes (inbox-agent-close.ts, whose refusals these are too), on the
 * computer that runs it: this one, or the linked one the thread was handed to, which makes the same checks itself.
 * An older Plannotator there has no such route (`machine_needs_update`).
 *
 * The thread, its place in the coordinator's list and the transcript stay.
 */
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorHolding, isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { inboxRunsInWords } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { agentOwesRefusal, type AgentOwes, type InboxAgentClosed } from "./inbox-agent-close";

/** What a thread is to its coordinator now: finished, or why not. */
export interface CoordinatorThreadWork {
  state: string;
  stepsLeft: number;
  asks: boolean;
}

export interface CoordinatorCloseDeps {
  coordinators: () => InboxCoordinator[];
  /** Whose session runs a coordinator's chat (`store.threadOwner`). */
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  /** The agent a thread belongs to, whoever wrote last in it (inbox-thread-agent.ts). */
  threadAgent: (threadId: string) => { host: string | null; session: string } | null;
  /** Its state as `show` says it (one read of the list for the call). */
  work: (entry: InboxCoordinatorThread) => CoordinatorThreadWork;
  /** The person has an unsent reply in the thread. */
  drafted: (threadId: string) => boolean;
  /** What its agent still owes in a thread on this computer (`AgentOwes`), and whether words to it wait here to be taken. */
  owes: (sessions: readonly string[], finished: readonly string[], waiting?: readonly string[]) => AgentOwes | null;
  pending: (session: string) => boolean;
  /** The linked computer the thread's agent runs on; null: this one. */
  machineOf: (threadId: string, session: string) => { id: string; name: string } | null;
  /** A person's reply in the thread starts this session again here (the Inbox launched it there, and may start it). */
  restarts: (threadId: string, session: string) => boolean;
  /** `waiting`: threads where it may wait on the person's answer, since their reply starts it again. */
  here: (session: string, finished: readonly string[], waiting: readonly string[]) => Promise<InboxAgentClosed>;
  /** `waiting`: the thread, when its agent only waits on the person there; that computer makes the same checks. */
  far: (machine: string, session: string, waiting: string | null) => Promise<InboxAgentClosed>;
  name: (threadId: string) => string;
  log: (c: InboxCoordinator, threadId: string, text: string) => void;
}

/** Nothing of the thread is left to do: the coordinator said so, or it merged with every step done and nothing asked. */
export const coordinatorThreadFinished = (entry: Pick<InboxCoordinatorThread, "done_at">, work: CoordinatorThreadWork): boolean => !!entry.done_at || (work.state === "merged" && work.stepsLeft === 0 && !work.asks);

export function createCoordinatorClose(deps: CoordinatorCloseDeps) {
  return async (c: InboxCoordinator, threadId: string): Promise<{ text: string; json: Record<string, unknown> }> => {
    // A thread marked done left its open list, and is the one to close: only a released one is no longer its own.
    const entry = c.managed.find((m) => m.thread_id === threadId && (isLiveEntry(m) || (!!m.done_at && !m.released_at)));
    if (!entry) throw new InboxError("thread_not_managed", `${threadId} is not on your list of threads. Your threads: plannotator inbox coordinator list.`);
    // Marked done here, then taken on by another coordinator: theirs now.
    const holder = coordinatorHolding(deps.coordinators(), threadId);
    if (holder && holder.id !== c.id) throw new InboxError("thread_held", `Another coordinator looks after ${threadId} now. Nothing was closed.`);
    const work = deps.work(entry);
    // Its agent only waits on the person: their answer starts the same session again, so closing it loses nothing.
    const waits = !coordinatorThreadFinished(entry, work) && work.state === "needs_person";
    if (!waits && !coordinatorThreadFinished(entry, work)) throw new InboxError("not_finished", `${threadId} is not finished. Mark it done first, when its work is: plannotator inbox coordinator done ${threadId}.`);
    const owner = deps.threadAgent(threadId);
    if (!owner) throw new InboxError("session_not_live", `${threadId} has no agent.`);
    if (deps.coordinators().some((o) => isLiveCoordinator(o) && deps.threadOwner(o.thread_id)?.session === owner.session)) {
      throw new InboxError("own_session", `The agent of ${threadId} is a coordinator's own session. Nothing was closed.`);
    }
    if (deps.drafted(threadId)) throw new InboxError("person_is_there", `The person has an unsent reply in ${threadId}. Nothing was closed.`);
    const machine = deps.machineOf(threadId, owner.session);
    if (waits && !machine && !deps.restarts(threadId, owner.session)) throw new InboxError("agent_waits_on_person", `The agent of ${threadId} waits on the person's answer, and their reply would not start it again. Nothing was closed.`);
    const waiting = waits ? [threadId] : [];
    if (machine) {
      // That computer checks its own threads; what its agent has here, only this one knows.
      if (deps.pending(owner.session)) throw new InboxError("message_waiting", `A message to the agent of ${threadId} has not been taken yet. Close it once the agent has read it.`);
      const owes = agentOwesRefusal(deps.owes([owner.session], [threadId], waiting));
      if (owes) throw owes;
    }
    const closed = machine ? await deps.far(machine.id, owner.session, waits ? threadId : null) : await deps.here(owner.session, [threadId], waiting);
    const on = machine ? ` on ${machine.name}` : "";
    const where = closed.runs_in ? inboxRunsInWords(closed.runs_in) : null;
    const json = { thread: threadId, closed: closed.closed, runs_in: where, machine: machine?.name ?? null, left: closed.left };
    if (!closed.closed) return { text: `The agent of ${threadId} is not running${on}. Nothing to close.`, json };
    deps.log(c, threadId, `Closed ${deps.name(threadId)}`);
    const how =
      closed.left === "t3_thread" ? `Settled the agent of ${threadId} in T3 Code${on}; T3 Code ends its process once it is idle.` : `Closed the agent of ${threadId}${where ? ` in ${where}` : ""}${on}.${closed.left === "shell" ? " Its terminal stays open." : ""}`;
    const again = closed.restarts ? "the person's reply there starts the same session again" : "the person can resume the same session from it";
    return { text: `${how} The thread and its transcript stay: ${again}.`, json };
  };
}
