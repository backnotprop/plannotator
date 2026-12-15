/**
 * Where a row's agent runs when that is not this computer (the coordinator's lists): the person's boat or Conductor
 * account by its badge on the agent's icon (ui's PlaceBadge, as the sidebar's Agents list draws it), else in quiet
 * words: "Cloud" for a cloud agent, or the linked computer's name. One place, never two: an agent in the cloud does
 * not run on the computer whose thread it is.
 */
import type { InboxCloudProvider } from '@plannotator/core/inbox-cloud-accounts';
import { PlaceBadge } from '@plannotator/ui/components/inbox-thread/PlaceBadge';
import { BoatPlaceMark, ConductorPlaceMark } from '@plannotator/ui/components/inbox-thread/placeMarks';
import type { GridAgentCloud } from '../../shared/inbox/grid';
import { HostMark } from '../icons';

const SERVICE: Record<InboxCloudProvider, { label: string; Mark: () => React.ReactElement }> = {
  boat: { label: 'On boat', Mark: BoatPlaceMark },
  conductor: { label: 'In Conductor', Mark: ConductorPlaceMark },
};

export interface AgentPlaceIn {
  agent: { host: string | null; cloud?: GridAgentCloud } | null;
  /** The linked computer whose thread it is, by name; null for this one's. */
  machine: string | null;
}

const serviceOf = ({ agent }: AgentPlaceIn) => (agent?.cloud && agent.cloud !== 'cloud' ? agent.cloud : null);
const nameOf = (at: AgentPlaceIn) => (serviceOf(at) ? null : at.agent?.cloud ? 'Cloud' : at.machine);

/** The place in words, for a tooltip; null on this computer. */
export function agentPlaceWords(at: AgentPlaceIn): string | null {
  const service = serviceOf(at);
  return service ? SERVICE[service].label : nameOf(at);
}

/** The place's quiet words; nothing for this computer, or where the badge says it. */
export function AgentPlaceName(at: AgentPlaceIn) {
  const name = nameOf(at);
  if (!name) return null;
  return (
    <span className="ib-co-machine" data-agent-place="" dir="auto">
      <span className="ib-sr">{at.agent?.cloud ? 'in the ' : 'on '}</span>
      {name}
    </span>
  );
}

/** The agent's icon, with its service's badge on the corner. `badgeOnly`: nothing without a badge. */
export function PlacedHostMark({ badgeOnly, ...at }: AgentPlaceIn & { badgeOnly?: boolean }) {
  const service = serviceOf(at);
  const host = at.agent?.host ?? null;
  if (!service) return host && !badgeOnly ? <HostMark host={host} /> : null;
  const { label, Mark } = SERVICE[service];
  return (
    <span className="ib-mkplace" data-agent-cloud={service}>
      <HostMark host={host} />
      <PlaceBadge place={<Mark />} label={label} />
    </span>
  );
}
