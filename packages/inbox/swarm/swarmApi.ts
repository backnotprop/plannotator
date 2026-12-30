import type { InboxMessage } from '@plannotator/core/inbox-types';
import type { InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import { get, InboxApiError, post } from '../api';
import { hasMachineMark, inboxUrl, linkedMachineFacts, machineOf } from '../inboxUrl';
import type { StartToSend } from '../thread/newAgents';
import { newUuid } from '../uuid';

/** `GET|POST /api/inbox/threads/:id/swarm` (packages/server/inbox-swarm-route.ts): the swarm and its ghost thread's words, oldest first. */
export interface SwarmRead {
  swarm: InboxThreadSwarm | null;
  ghost: InboxMessage[];
}

/** On the computer that holds the thread (a linked computer's through its forward). */
const swarmUrl = (threadId: string) => inboxUrl(`/threads/${encodeURIComponent(threadId)}/swarm`, undefined, machineOf(threadId));

/**
 * Asked at the press: a linked computer that doesn't start swarm agents (an older Plannotator, or one not heard of) is
 * refused here. Sent on, an older one would drop them without a word, and one asleep would leave them queued.
 */
export function needSwarmStarts(machine: string | null): void {
  if (hasMachineMark(machine, 'swarm-starts')) return;
  throw new InboxApiError(409, 'needs_update', `Update Plannotator on ${linkedMachineFacts(machine!)?.name ?? 'that computer'} to start new agents there. Nothing was sent.`);
}

/** Asked at the press, as `needSwarmStarts` is: an older linked computer would write the words and drop the files unsaid. */
export function needSwarmFiles(machine: string | null): void {
  if (hasMachineMark(machine, 'swarm-files')) return;
  throw new InboxApiError(409, 'needs_update', `Update Plannotator on ${linkedMachineFacts(machine!)?.name ?? 'that computer'} to send files to the agents there. Nothing was sent.`);
}

/** A thread's swarm in the window: the ghost pane's read, the person's words, "looked at", and Turn off. */
export const swarmApi = {
  read: (threadId: string) => get<SwarmRead>(swarmUrl(threadId)),
  /** The person's words and files to every member. `key` stays while the same Send is tried again, so it is written once. */
  say: async (threadId: string, text: string, uploads: readonly string[], key: string) => {
    if (uploads.length > 0) needSwarmFiles(machineOf(threadId));
    return post<SwarmRead>(swarmUrl(threadId), { say: { text, ...(uploads.length > 0 ? { uploads } : {}) }, idempotency_key: key });
  },
  /** The person looked at the ghost thread: the Ghost button's count goes to zero. */
  seen: (threadId: string) => post<SwarmRead>(swarmUrl(threadId), { seen: true }),
  turn: (threadId: string, on: boolean) => post<SwarmRead>(swarmUrl(threadId), { on }),
  /** Add an agent (here or on a linked computer, `machine`): it is handed the thread with the `/swarm` skill, and is a member that has not joined. */
  add: (threadId: string, agent: { session: string; host: string | null; machine?: string; label?: string }) =>
    post<SwarmRead>(inboxUrl(`/threads/${encodeURIComponent(threadId)}/swarm/add`, undefined, machineOf(threadId)), { ...agent, idempotency_key: newUuid() }),
  /** Add an agent's "New Codex": started in the thread, a member once it joins. */
  addNew: async (threadId: string, start: StartToSend) => (needSwarmStarts(machineOf(threadId)), post<SwarmRead>(inboxUrl(`/threads/${encodeURIComponent(threadId)}/swarm/add`, undefined, machineOf(threadId)), { ...start, idempotency_key: newUuid() })),
  /** Make this a swarm: the thread under way becomes a swarm, its agents handed the swarm's text with no plan step. */
  start: (threadId: string) => post<SwarmRead>(inboxUrl(`/threads/${encodeURIComponent(threadId)}/swarm/start`, undefined, machineOf(threadId)), { idempotency_key: newUuid() }),
};
