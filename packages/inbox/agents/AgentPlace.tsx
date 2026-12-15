/**
 * Where a row's agent runs when that is not this computer (a coordinator's Threads panel): the person's boat or Conductor
 * account by its badge on the agent's icon (ui's PlaceBadge, as the sidebar's Agents list draws it), else in quiet
 * words: "Cloud" for a cloud agent, or the linked computer's name. A launch on boat keeps its thread's computer name. The Conductor app runs on a computer, so its badge leaves the computer's name. The app it runs in (Claude Code, Oh My Pi) and what keeps it (Rex, Herdr) are in
 * the tooltip and the row's screen reader name, never drawn as words.
 */
import { AgentPlaceBadge, placeLabel, placeOf } from './placeMark';
import type { GridAgentCloud } from '../../shared/inbox/grid';
import { HostMark } from '../icons';
import { agentHostName } from './model';

export interface AgentPlaceIn {
  agent: { host: string | null; cloud?: GridAgentCloud; boatLaunch?: true; app?: string; runsIn?: string; inConductor?: true } | null;
  /** The linked computer whose thread it is, by name; null for this one's. */
  machine: string | null;
}

const serviceOf = ({ agent }: AgentPlaceIn) => (agent?.cloud && agent.cloud !== 'cloud' ? agent.cloud : null);
// A boat launch keeps the linked computer's ordinary name. Only a moved agent leaves that computer.
const nameOf = (at: AgentPlaceIn) => (at.agent?.boatLaunch ? at.machine : serviceOf(at) ? null : at.agent?.cloud ? 'Cloud' : at.machine);

/** The host whose mark and name it has: the app it runs in when that is not its host's own. */
const appOf = (agent: NonNullable<AgentPlaceIn['agent']>) => agent.app ?? agent.host;

/** The app and what it runs in, in words, for a tooltip: "Claude Code in Rex · Release / checks"; null with no agent known. */
export function agentAppWords(agent: AgentPlaceIn['agent']): string | null {
  if (!agent?.host) return null;
  const app = agentHostName(appOf(agent));
  // T3 Code's own agent runs in T3 Code: said once.
  return agent.runsIn && agent.runsIn !== app ? `${app} in ${agent.runsIn}` : app;
}

/** The place in words, for a tooltip; null on this computer. */
export function agentPlaceWords(at: AgentPlaceIn): string | null {
  const service = serviceOf(at);
  return service && !at.agent?.boatLaunch ? placeLabel(service) : nameOf(at);
}

/** The place's quiet words; nothing for this computer, or where the badge says it. */
export function AgentPlaceName(at: AgentPlaceIn) {
  const name = nameOf(at);
  if (!name) return null;
  return (
    <span className="ib-co-machine" data-agent-place="" dir="auto">
      <span className="ib-sr">{at.agent?.cloud === 'cloud' ? 'in the ' : 'on '}</span>
      {name}
    </span>
  );
}

/** The agent's icon, with its badge on the corner, and for a screen reader its app and what it runs in. */
export function PlacedHostMark(at: AgentPlaceIn) {
  const place = placeOf(at.agent);
  const host = at.agent ? appOf(at.agent) : null;
  // Commas for a Rex line's marks, as the sidebar's Agents list says it.
  // The badge says "In Conductor" itself.
  const words = agentAppWords(at.agent?.inConductor ? { ...at.agent, runsIn: undefined } : at.agent)?.replace(' · ', ', ').replace(' / ', ', ');
  const said = words ? <span className="ib-sr">{words}</span> : null;
  if (!place) return host ? <>{said}<HostMark host={host} /></> : null;
  return (
    <>
      {said}
      <span className="ib-mkplace" data-agent-cloud={place === 'conductor-app' ? 'conductor' : place}>
        <HostMark host={host} />
        <AgentPlaceBadge place={place} />
      </span>
    </>
  );
}
