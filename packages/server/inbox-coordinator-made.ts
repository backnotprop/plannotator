/**
 * The Inbox's note to a chat's agent when the person makes the chat a coordinator (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): without it the agent learns nothing until the person writes there. Sent
 * once, from the make route's `onMade` (inbox-coordinator-routes.ts), which runs only after a make that succeeded with
 * the switch on: a second make of the same chat is refused (`already_coordinator`) before it. The same kind of note
 * as the watch's (`coordinator_note.kind: "watch"`): to the chat's agent now, not drawn by the window. Only while that
 * agent is live, as the watch's notes: a person-authored note to a session that is not would start it again (the
 * launch engine's respawn). None is written then; the person's next words start it, and the recap under them names
 * the help.
 */
import type { InboxAddressee, InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATOR_MADE_NOTE } from "@plannotator/shared/inbox/coordinator-watch-words";
import { coordinatorNoteName } from "./inbox-coordinator-run";

export interface CoordinatorMadeStore {
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  tellAsCoordinator: (threadId: string, input: { body: string; to: InboxAddressee | null; coordinator_note: NonNullable<InboxMessage["coordinator_note"]> }) => InboxMessage | null;
  /** Whether the chat's agent is live now (the watch's own read). */
  chatLive: (c: InboxCoordinator) => boolean;
}

/** Tells the chat's agent that it is a coordinator now; the note, or null when none was written. */
export function tellCoordinatorMade(store: CoordinatorMadeStore, c: InboxCoordinator): InboxMessage | null {
  const owner = store.threadOwner(c.thread_id);
  // To its owner's session, as the watch addresses it; none while that session is not known or not live.
  if (!owner?.host || !store.chatLive(c)) return null;
  const to: InboxAddressee = { host: owner.host, session: owner.session };
  return store.tellAsCoordinator(c.thread_id, {
    body: COORDINATOR_MADE_NOTE,
    to,
    coordinator_note: { coordinator: c.id, name: coordinatorNoteName(c), host: to.host, kind: "watch" },
  });
}
