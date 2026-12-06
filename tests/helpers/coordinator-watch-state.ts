/**
 * What the coordinator's watch reads a thread as from its run line alone (coordinator-watch.ts): a launch test hands it
 * the engine's own `runOf` answer, so a failed turn on any host is shown to reach the coordinator as `failed`.
 */
import type { InboxRun, InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinatorThread } from "../../packages/shared/inbox/coordinator-types";
import { coordinatorWatchRead, type CoordinatorWatchState } from "../../packages/shared/inbox/coordinator-watch";

export function coordinatorWatchStateOf(threadId: string, run: InboxRun | null): CoordinatorWatchState {
  const entry = { thread_id: threadId } as InboxCoordinatorThread;
  const thread = { thread_id: threadId, messages: [] } as unknown as InboxThread;
  return coordinatorWatchRead({ entry, thread, row: null, owner: null, agent: null, agentHere: false, steps: null }, run, Date.now()).state;
}
