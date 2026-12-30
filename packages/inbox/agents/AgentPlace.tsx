/**
 * Where a row's agent runs when that is not this computer (a coordinator's Threads panel): boat or Conductor by its
 * badge on the agent's icon (ui's PlaceBadge, as the sidebar's Agents list draws it). Only the open row spells it out. A
 * linked computer's name, "Cloud", the app the agent runs in (Claude Code, Oh My Pi) and what keeps it (Rex, Herdr) are
 * in the tooltip and the row's screen reader name. A launch on boat keeps its thread's computer name there.
 */
import { inboxRunsInWords } from '@plannotator/core/inbox-types';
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

/** The open row can spell out both the app and the computer. Never infer a background launch from a missing place. */
export function agentRunWords({ agent, machine }: AgentPlaceIn): string | null {
  if (agent?.cloud) return agent.cloud === 'cloud' ? 'In the cloud' : placeLabel(agent.cloud);
  const app = agent?.runsIn;
  if (!app) return machine ? `On ${machine}` : null;
  const computer = machine ?? (app === inboxRunsInWords({ in: 'background' }) ? 'this computer' : null);
  return computer ? `In ${app} on ${computer}` : `In ${app}`;
}

/** The place for a screen reader alone: a row draws no word for it (the person, 2026-12-14: icons, nothing else). */
export function AgentPlaceName(at: AgentPlaceIn) {
  const name = nameOf(at);
  return name ? <span className="ib-sr" data-agent-place="" dir="auto">{at.agent?.cloud === 'cloud' ? 'in the ' : 'on '}{name}</span> : null;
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
