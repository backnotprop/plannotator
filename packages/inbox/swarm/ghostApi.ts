import type { InboxMessage } from '@plannotator/core/inbox-types';
import type { InboxThreadGhost, InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import { get, post } from '../api';
import { inboxUrl, machineOf } from '../inboxUrl';
import { swarmApi, type SwarmRead } from './swarmApi';

/** What the ghost pane reads and writes through: Swarm's route, or the route of a thread with two or more agents. */
export interface GhostPaneApi {
  read: (threadId: string) => Promise<SwarmRead>;
  seen: (threadId: string) => Promise<SwarmRead>;
  say: (threadId: string, text: string, to: string | null) => Promise<SwarmRead>;
}

/**
 * The ghost thread of a thread that is no swarm, drawn by the same pane as a swarm's: every agent of the thread a
 * joined member, always on (packages/shared/inbox/ghost-thread.ts).
 */
export function ghostAsSwarm(ghost: InboxThreadGhost): InboxThreadSwarm {
  return { on: true, ghost_id: ghost.ghost_id, members: ghost.members.map((m) => ({ session: m.session, host: m.host, name: m.name, joined: true })), ghost_unread: ghost.ghost_unread };
}

/** `GET|POST /api/inbox/threads/:id/ghost` (packages/server/inbox-ghost-route.ts). */
interface GhostRead {
  ghost: InboxThreadGhost | null;
  messages: InboxMessage[];
}

const ghostUrl = (threadId: string) => inboxUrl(`/threads/${encodeURIComponent(threadId)}/ghost`, undefined, machineOf(threadId));
const asRead = (read: GhostRead): SwarmRead => ({ swarm: read.ghost ? ghostAsSwarm(read.ghost) : null, ghost: read.messages });

/** The ghost pane's reads and writes for a thread with two or more agents that is no swarm. */
export const agentsGhostApi: GhostPaneApi = {
  read: (threadId) => get<GhostRead>(ghostUrl(threadId)).then(asRead),
  seen: (threadId) => post<GhostRead>(ghostUrl(threadId), { seen: true }).then(asRead),
  say: (threadId, text, to) => post<GhostRead>(ghostUrl(threadId), { say: { text, ...(to ? { to } : {}) } }).then(asRead),
};

/** A swarm's. */
export const swarmGhostApi: GhostPaneApi = { read: swarmApi.read, seen: swarmApi.seen, say: swarmApi.say };
