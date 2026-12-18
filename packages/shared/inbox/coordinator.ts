/**
 * The `coordinator` experimental switch's rules (docs/agent-guides/inbox-coordinator.md). Pure: no runtime APIs, so the
 * server's file store and the tests share them.
 *
 * - A chat is a thread on this computer with an agent session the Inbox delivers to (its owner): one the Inbox launched,
 *   a session already running the person wrote to, or an agent's own thread; not a routine's run, not a Swarm ghost thread.
 * - One coordinator per thread at a time: a chat has at most one coordinator that has not ended, and a thread is held
 *   live by at most one coordinator (an entry with neither `done_at` nor `released_at`, its coordinator not ended).
 *   A live chat is never held by another coordinator, and a held thread is never made a chat.
 * - A held thread's state is computed, never stored (`coordinatorStateOf`), on Grid's thresholds.
 */
import type { InboxCoordinator, InboxCoordinatorThread, InboxCoordinatorThreadState } from "./coordinator-types";
import { GRID_QUIET_MS, GRID_STALE_MS } from "./grid";

/** A refusal: a stable code and its words. */
export interface CoordinatorRefusal {
  code: "thread_not_found" | "not_a_chat" | "already_coordinator" | "thread_held" | "coordinator_not_found" | "coordinator_ended";
  message: string;
  /** The coordinator already there, when one is. */
  coordinator_id?: string;
}

/** What the rules read of a chat's root message. */
export interface CoordinatorChatRoot {
  id: string;
  thread_id: string;
  started_by_person?: true;
  launch?: unknown;
  scheduled_run?: unknown;
  ghost_of?: string;
}

export const COORDINATOR_ID_RE = /^coo_[0-9A-HJKMNP-TV-Z]{26}$/;

export const isLiveCoordinator = (coordinator: InboxCoordinator): boolean => !coordinator.ended_at;

export const isLiveEntry = (entry: InboxCoordinatorThread): boolean => !entry.done_at && !entry.released_at;
/** Why a verb for an open thread refuses one: a thread it marked done points to `close`, so its agent is not left running. */
export const notOnListWords = (c: Pick<InboxCoordinator, "managed">, threadId: string): string =>
  c.managed.some((m) => m.thread_id === threadId && !!m.done_at && !m.released_at)
    ? `${threadId} is done, so it is off your open list. To end its agent: plannotator inbox coordinator close ${threadId}.`
    : `${threadId} is not on your list of threads. Your threads: plannotator inbox coordinator list.`;
/** The coordinator's line on a thread, while it speaks for it: marked done, it can no longer be changed, so it is not shown. */
export const statusLineOf = (entry: Pick<InboxCoordinatorThread, "done_at" | "status_line">) => (entry.done_at ? null : (entry.status_line ?? null));

/** The coordinator, not ended, whose chat is this thread. */
export function coordinatorOfChat(coordinators: readonly InboxCoordinator[], threadId: string): InboxCoordinator | null {
  return coordinators.find((c) => isLiveCoordinator(c) && c.thread_id === threadId) ?? null;
}

/** The coordinator, not ended, that holds this thread live. */
export function coordinatorHolding(coordinators: readonly InboxCoordinator[], threadId: string): InboxCoordinator | null {
  return coordinators.find((c) => isLiveCoordinator(c) && c.managed.some((m) => m.thread_id === threadId && isLiveEntry(m))) ?? null;
}

/**
 * Why `root` cannot be a coordinator's chat (null: it can be one). `root` is this computer's message by the thread's id,
 * or null. `agent`: the thread has an agent session the Inbox delivers to (its owner, `store.threadOwner`): one the
 * Inbox launched, one the person wrote to, or the agent that started the thread. A routine's run (its agent ends with
 * the run) and a Swarm ghost thread (a copy of another thread, whose agent is the original's) cannot be one.
 */
export function chatRefusal(root: CoordinatorChatRoot | null, agent: boolean): CoordinatorRefusal | null {
  if (!root || root.thread_id !== root.id) return { code: "thread_not_found", message: "That thread isn't on this computer." };
  if (root.scheduled_run || root.ghost_of) return { code: "not_a_chat", message: "A routine's run or a Swarm copy of a thread can't be one." };
  if (!agent) return { code: "not_a_chat", message: "Only a thread with an agent in it can be one." };
  return null;
}

/**
 * Why a new coordinator cannot have this chat (null: it can). `agent`: the chat's agent's session, and how to read each
 * coordinator's chat agent now. A session is the agent of one live coordinator at most: its commands could not tell
 * two apart (inbox-coordinator-agent.ts `several_coordinators`), so its other threads are refused as held.
 */
export function makeRefusal(
  coordinators: readonly InboxCoordinator[],
  threadId: string,
  agent?: { session: string | null | undefined; of: (coordinator: InboxCoordinator) => string | null | undefined },
): CoordinatorRefusal | null {
  const there = coordinatorOfChat(coordinators, threadId);
  if (there) return { code: "already_coordinator", message: "That thread is a coordinator already.", coordinator_id: there.id };
  const session = agent?.session;
  const holder = coordinatorHolding(coordinators, threadId) ?? (session ? coordinators.find((c) => isLiveCoordinator(c) && agent!.of(c) === session) : undefined);
  if (holder) return { code: "thread_held", message: "Another coordinator holds that thread.", coordinator_id: holder.id };
  return null;
}

/**
 * Why coordinator `id` cannot hold `threadId` (null: it can). A thread it already holds live is no refusal: adding it
 * again changes nothing.
 */
export function addRefusal(coordinators: readonly InboxCoordinator[], id: string, threadId: string): CoordinatorRefusal | null {
  const coordinator = coordinators.find((c) => c.id === id);
  if (!coordinator) return { code: "coordinator_not_found", message: "No such coordinator." };
  if (!isLiveCoordinator(coordinator)) return { code: "coordinator_ended", message: "That coordinator has ended." };
  const chat = coordinatorOfChat(coordinators, threadId);
  if (chat) return { code: "already_coordinator", message: "That thread is a coordinator.", coordinator_id: chat.id };
  const holder = coordinatorHolding(coordinators, threadId);
  if (holder && holder.id !== id) return { code: "thread_held", message: "Another coordinator holds that thread.", coordinator_id: holder.id };
  return null;
}

/** What `coordinatorStateOf` reads of a held thread, as the thread is now. Times on this computer's clock (ms). */
export interface CoordinatorRowIn {
  entry: InboxCoordinatorThread;
  /** Questions in it waiting for the person. */
  open_questions: number;
  /** When anything last happened in it (a message, a step, a push), or null when nothing has. */
  moved_at: number | null;
}

/** The thread's agent: whether its session is live (null: not known), and whether its start failed or it was stopped. */
export interface CoordinatorAgentIn {
  live: boolean | null;
  failed?: boolean;
}

/**
 * A held thread's state: released or done as the record says; else failed (its start failed or it was stopped), ended
 * (its agent is gone), needs you (a question waits), and otherwise by how long nothing moved: stale after Grid's
 * three hours, quiet after Grid's twenty minutes, moving before.
 */
export function coordinatorStateOf(row: CoordinatorRowIn, agent: CoordinatorAgentIn | null, now: number): InboxCoordinatorThreadState {
  if (row.entry.released_at) return "released";
  if (row.entry.done_at) return "done";
  if (agent?.failed) return "failed";
  if (agent?.live === false) return "ended";
  if (row.open_questions > 0) return "needs_you";
  const since = row.moved_at ?? Date.parse(row.entry.added_at);
  const quiet = Number.isFinite(since) ? now - since : 0;
  if (quiet >= GRID_STALE_MS) return "stale";
  if (quiet >= GRID_QUIET_MS) return "quiet";
  return "moving";
}

/** The first words of a coordinator started with no goal yet. Its agent reads them; the window never draws them. */
export const COORDINATOR_NO_GOAL = "I started you as my coordinator and have no goal for you yet. The Inbox has already said hello for you and asked how you should work. Write nothing now: wait for my next message.";
