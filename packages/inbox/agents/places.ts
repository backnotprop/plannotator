import { inboxAgentBadge, type InboxAgentBadge, type InboxAgent, type InboxAgentsGroup } from '@plannotator/core/inbox-types';
import type { GridAgentCloud } from '../../shared/inbox/grid';
import { agentSessions } from './model';

export type AgentPlace = InboxAgentBadge;
export type AgentPlaces = ReadonlyMap<string, AgentPlace>;

const labels: Record<AgentPlace, string> = {
  boat: 'On boat',
  conductor: 'On Conductor',
  'conductor-app': 'In Conductor',
};

export const placeLabel = (place?: AgentPlace | null) => place ? labels[place] : '';

/** An explicit cloud location takes precedence over the app on the original computer. */
export function placeOf(agent?: { cloud?: GridAgentCloud | null; inConductor?: boolean } | null): AgentPlace | null {
  if (agent?.cloud) return agent.cloud === 'cloud' ? null : agent.cloud;
  return agent?.inConductor ? 'conductor-app' : null;
}

export function agentPlaceOf(agent?: InboxAgent | null): AgentPlace | null {
  return agent ? inboxAgentBadge(agent) : null;
}

/** Past the first 40, only ids travel. A launch has both a placeholder session and a bare agent id. */
function addOverflow(places: Map<string, AgentPlace>, group: InboxAgentsGroup) {
  function add(ids: string[] | undefined, place: AgentPlace) {
    for (const id of ids ?? []) {
      places.set(id, place);
      if (id.startsWith('launch:')) places.set(id.slice(7), place);
    }
  }
  add(group.places?.['conductor-app'], 'conductor-app');
  add(group.places?.conductor, 'conductor');
  add(group.boats, 'boat');
}

/** For controls whose accessible name replaces the icons, say each visible place once. */
export function placesSaid(places: AgentPlaces | null, agents: readonly { session?: string | null }[]): string {
  if (!places?.size) return '';
  const shown = new Set<AgentPlace>();
  for (const { session } of agents) {
    const place = session && places.get(session);
    if (place) shown.add(place);
  }
  return [...shown].map(placeSuffix).join('');
}

export const placeSuffix = (place?: AgentPlace | null) => place ? `, ${placeLabel(place)}` : '';

const empty: AgentPlaces = new Map();
// A poll changes the list but usually none of these icons. Keep the provider value stable in that case.
let previous = empty;
const cache = new WeakMap<readonly InboxAgentsGroup[], AgentPlaces>();

/** One index per list read, including the placeholder on messages written before the session started. */
export function agentPlaces(groups: readonly InboxAgentsGroup[] | null) {
  if (!groups) return empty;
  const kept = cache.get(groups);
  if (kept) return kept;
  const places = new Map<string, AgentPlace>();
  for (const group of groups) {
    addOverflow(places, group);
    const agents = group.past_cap ? [...group.agents, ...group.past_cap] : group.agents;
    const sessions = new Set(agents.map((agent) => agent.session));
    for (const agent of agents) {
      const place = agentPlaceOf(agent);
      if (!place) continue;
      places.set(agent.id, place);
      for (const session of agentSessions(agent, sessions)) places.set(session, place);
      if (agent.launch) places.set(`launch:${agent.launch.id}`, place);
    }
  }
  const same = places.size === previous.size && [...places].every(([id, place]) => previous.get(id) === place);
  const out = same ? previous : places.size ? places : empty;
  previous = out;
  cache.set(groups, out);
  return out;
}
