import type { InboxAgentsGroup, InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { chatAgentIs } from '../coordinator/coordinatorStore';
import { agentSessions } from './model';

// Thread ids are global. Two computers can have sessions with the same id.
const at = (machine: string | null, session: string) => `${machine ?? ''}\0${session}`;

/** Index the unfiltered rows (including snoozes) once. An ordinary thread wins in either order. */
export function workerSessions(rows: readonly InboxListRow[], held: ReadonlySet<string>, self: string | null) {
  const workers = new Set<string>();
  const personal = new Set<string>();
  if (held.size) {
    for (const row of rows) {
      const sessions = held.has(row.thread_id) ? workers : personal;
      const machine = row.machine ?? self;
      const author = row.author.kind === 'agent' ? row.author : null;
      const to = row.addressee;
      if (author?.session) sessions.add(at(author.machine ?? machine, author.session));
      if (to) sessions.add(at(to.machine ?? machine, to.session));
      for (const { session } of row.participants ?? []) {
        if (session !== author?.session && session !== to?.session) sessions.add(at(machine, session));
      }
    }
  }
  return { workers, personal, held };
}

/** Sidebar only. Leave the full groups to the agent filter, New message and the coordinator's own panel. */
export function sidebarAgents(
  groups: readonly InboxAgentsGroup[] | null,
  live: readonly InboxCoordinator[],
  index: ReturnType<typeof workerSessions>,
  self: string | null,
) {
  if (!groups || !live.length) return groups;
  const owners = new Set<string>();
  const chats = new Map<string, InboxCoordinator>();
  for (const chat of live) {
    if (chat.chat_agent) owners.add(at(chat.machine ?? self, chat.chat_agent.session));
    chats.set(chat.thread_id, chat);
  }
  return groups.map((group) => {
    const machine = group.machine ?? self;
    const listed = new Set(group.agents.filter((a) => a.state !== 'ended').map((a) => a.session));
    const agents = group.agents.filter((agent) => {
      const launch = agent.launch?.thread_id;
      const chat = launch && chats.get(launch);
      if (chat && chatAgentIs(chat, agent)) return false;
      if (owners.has(at(machine, agent.session)) || agent.continues?.some((s) => owners.has(at(machine, s)))) return false;
      // A launch ties the agent to its thread even before it writes. With no evidence of work, keep it.
      if (launch && !index.held.has(launch)) return true;
      let worker = !!launch;
      for (const session of agentSessions(agent, listed)) {
        const key = at(machine, session);
        if (index.personal.has(key)) return true;
        if (index.workers.has(key)) worker = true;
      }
      return !worker;
    });
    return agents.length === group.agents.length ? group : { ...group, agents };
  });
}
