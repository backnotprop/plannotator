import type { InboxMessage } from '@plannotator/core/inbox-types';
import type { InboxThreadSquad } from '@plannotator/core/inbox-squad-types';
import { get, post } from '../api';
import { inboxUrl, machineOf } from '../inboxUrl';
import { newUuid } from '../uuid';

/** `GET|POST /api/inbox/threads/:id/squad` (packages/server/inbox-squad-route.ts): the squad and its ghost thread's words, oldest first. */
export interface SquadRead {
  squad: InboxThreadSquad | null;
  ghost: InboxMessage[];
}

/** On the computer that holds the thread (a linked computer's through its forward). */
const squadUrl = (threadId: string) => inboxUrl(`/threads/${encodeURIComponent(threadId)}/squad`, undefined, machineOf(threadId));

/** A thread's squad in the window: the ghost pane's read, the person's words, "looked at", and Turn off. */
export const squadApi = {
  read: (threadId: string) => get<SquadRead>(squadUrl(threadId)),
  /** The person's words to every member, or to the one `to` names. */
  say: (threadId: string, text: string, to: string | null) => post<SquadRead>(squadUrl(threadId), { say: { text, ...(to ? { to } : {}) } }),
  /** The person looked at the ghost thread: the Ghost button's count goes to zero. */
  seen: (threadId: string) => post<SquadRead>(squadUrl(threadId), { seen: true }),
  turn: (threadId: string, on: boolean) => post<SquadRead>(squadUrl(threadId), { on }),
  /** Add an agent (here or on a linked computer, `machine`): it is handed the thread with the `/squad` skill, and is a member that has not joined. */
  add: (threadId: string, agent: { session: string; host: string | null; machine?: string; label?: string }) =>
    post<SquadRead>(inboxUrl(`/threads/${encodeURIComponent(threadId)}/squad/add`, undefined, machineOf(threadId)), { ...agent, idempotency_key: newUuid() }),
};
