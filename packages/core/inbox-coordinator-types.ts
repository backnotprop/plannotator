/**
 * The `coordinator` experimental switch's record (docs/agent-guides/inbox-coordinator.md): off by default, this
 * computer only. Kept in one small file, `inbox/coordinators.json` (packages/server/inbox-coordinators.ts), never in
 * the store's records, so nothing of it streams to a linked computer. Fields are only ever added.
 */

/** One thread a coordinator holds. Live while it has neither `done_at` nor `released_at` and its coordinator has not ended. */
export interface InboxCoordinatorThread {
  thread_id: string;
  how: "started" | "adopted";
  /** The coordinator's message this thread hangs under, when there is one. */
  from_message_id: string | null;
  added_at: string;
  done_at?: string | null;
  released_at?: string | null;
  /** The last state told for this thread, and when. */
  told?: { state: string; at: string } | null;
}

export interface InboxCoordinator {
  /** `coo_<ulid>`. */
  id: string;
  /** The chat: a thread on this computer the person started with an agent the Inbox launched. */
  thread_id: string;
  /** The person's name for it; null reads as the chat's thread name. */
  name: string | null;
  managed: InboxCoordinatorThread[];
  created_at: string;
  ended_at?: string | null;
}

/** A held thread's state, computed on read (never stored): packages/shared/inbox/coordinator.ts `coordinatorStateOf`. */
export type InboxCoordinatorThreadState = "released" | "done" | "failed" | "ended" | "needs_you" | "stale" | "quiet" | "moving";

/** `GET /api/inbox/coordinators`. */
export interface InboxCoordinatorsWire {
  serverSession: string;
  coordinators: InboxCoordinator[];
}
