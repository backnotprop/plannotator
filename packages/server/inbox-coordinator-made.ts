/**
 * The Inbox's note to a chat's agent when the person makes the chat a coordinator (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): without it the agent learns nothing until the person writes there. Sent
 * once, from the make route's `onMade` (inbox-coordinator-routes.ts), which runs only after a make that succeeded with
 * the switch on: a second make of the same chat is refused (`already_coordinator`) before it. The same kind of note
 * as the watch's (`coordinator_note.kind: "watch"`): to the chat's agent now, not drawn by the window. A session that
 * ended gets it as any note: it waits for that session's next delivery.
 */
import type { InboxAddressee, InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
import { coordinatorNoteName } from "./inbox-coordinator-run";

export interface CoordinatorMadeStore {
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  tellAsCoordinator: (threadId: string, input: { body: string; to: InboxAddressee | null; coordinator_note: NonNullable<InboxMessage["coordinator_note"]> }) => InboxMessage | null;
}

/** Tells the chat's agent that it is a coordinator now; the note, or null when the thread is gone. */
export function tellCoordinatorMade(store: CoordinatorMadeStore, c: InboxCoordinator): InboxMessage | null {
  const owner = store.threadOwner(c.thread_id);
  // Its owner's session, as the watch addresses it; a thread whose owner is not known yet gets the note unaddressed.
  const to: InboxAddressee | null = owner?.host ? { host: owner.host, session: owner.session } : null;
  return store.tellAsCoordinator(c.thread_id, {
    body: COORDINATOR_MADE_NOTE,
    to,
    coordinator_note: { coordinator: c.id, name: coordinatorNoteName(c), host: to?.host ?? null, kind: "watch" },
  });
}
