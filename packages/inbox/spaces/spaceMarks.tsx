/**
 * Faces in a space's thread, as hosted draws them: an agent by its own mark (the Inbox's host marks, the ones list rows
 * draw), a person by initials. An event's actor carries only a name, so the host is read from it as hosted reads its
 * logo (`agentLogo`): an agent the Inbox names exactly (AGENT_CONFIG), else hosted's patterns. A pure lookup and a
 * stateless mark: nothing subscribes per group.
 */
import { AGENT_CONFIG } from '@plannotator/core/agents';
import { HostMark } from '@plannotator/ui/components/inbox-thread/icons';
import { initials } from '@plannotator/ui/components/space/SpacePeople';
import { agentLogo, type Actor } from '@plannotator/shared/inbox/spaces/fold';

const LOGO_HOST = { claude: 'claude-code', codex: 'codex', cursor: 'cursor', pi: 'pi' } as const;
const BY_NAME = new Map(Object.entries(AGENT_CONFIG).map(([host, { name }]) => [name.toLowerCase(), host]));

/** The Inbox host an agent's name stands for, or null (the plain code mark). */
export function hostOfAgentName(name: string): string | null {
  const exact = BY_NAME.get(name.trim().toLowerCase());
  if (exact) return exact;
  const logo = agentLogo(name);
  return logo ? LOGO_HOST[logo] : null;
}

export function ActorFace({ actor, name }: { actor: Actor; name: string }) {
  if (actor.kind === 'agent') {
    return (
      <span className="pn-space-face ib-spc-agent" aria-hidden="true">
        <HostMark host={hostOfAgentName(actor.name)} />
      </span>
    );
  }
  return (
    <span className="pn-space-face" data-me="" aria-hidden="true">
      {name === 'You' ? 'Y' : initials(name)}
    </span>
  );
}
