import { INBOX_AGENTS_LISTED_MAX, type InboxAgent, type InboxAgentsGroup } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { chatAgentIs } from '../coordinator/coordinatorStore';
import { sessionKey, workerOnly, workerSessions } from '../../shared/inbox/coordinator-agent-scope';

export { workerSessions };

/** Sidebar only. Leave the full groups to the agent filter, New message and the coordinator's own panel. */
export function sidebarAgents(
  groups: readonly InboxAgentsGroup[] | null,
  live: readonly InboxCoordinator[],
  index: ReturnType<typeof workerSessions>,
  self: string | null,
  extra?: ReadonlyMap<string, InboxAgent[]>,
) {
  if (!groups || !live.length) return groups;
  const owners = new Set<string>();
  const chats = new Map<string, InboxCoordinator>();
  for (const chat of live) {
    if (chat.chat_agent) owners.add(sessionKey(chat.machine ?? self, chat.chat_agent.session));
    chats.set(chat.thread_id, chat);
  }
  return groups.map((group) => {
    const machine = group.machine ?? self;
    const more = machine ? extra?.get(machine) : undefined;
    const candidates = more || (machine !== self && group.past_cap) ? [...group.agents, ...(group.past_cap ?? [])] : group.agents;
    if (more) {
      const known = new Set(candidates.flatMap((a) => [a.session, ...(a.continues ?? [])]));
      for (const agent of more) {
        if (known.has(agent.session)) continue;
        known.add(agent.session);
        candidates.push(agent);
      }
    }
    const listed = new Set(candidates.filter((a) => a.state !== 'ended').map((a) => a.session));
    const agents = candidates.filter((agent) => {
      const launch = agent.launch?.thread_id;
      const chat = launch && chats.get(launch);
      if (chat && chatAgentIs(chat, agent)) return false;
      if (owners.has(sessionKey(machine, agent.session)) || agent.continues?.some((s) => owners.has(sessionKey(machine, s)))) return false;
      return !workerOnly(agent, machine, index, listed);
    });
    return candidates === group.agents && agents.length === group.agents.length ? group : { ...group, agents: agents.slice(0, INBOX_AGENTS_LISTED_MAX) };
  });
}
