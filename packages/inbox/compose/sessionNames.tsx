/**
 * A running session named first, as the sidebar names it (the owner's pick, 2026-12-07: "A · Name first"). New
 * message's To list leads each row with the session's name, then its agent and project muted ("Claude Code ·
 * harbor"), then working or when it started; To names a picked session the same way. The name is the sidebar's
 * (`agentRowName`'s order: its own name, given in the Inbox or in its host, else the title its host generated, else
 * the name of the thread it got first): the sessions read already carries the host's name and title (`label`,
 * inbox-sessions.ts `allLive`), and the sidebar's agents add a name given in the Inbox and the first thread's name. A
 * session with no name of any kind is drawn as before: its agent first.
 */
import { useCallback, useMemo } from 'react';
import { isInboxCloudHost, isInboxCloudSession } from '@plannotator/core/inbox-cloud';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';
import { HostMark } from '../icons';
import { agentOwnName } from '../agents/model';
import { agentIsNamed, useInboxAgents } from '../agentsList';
import { hostLabel, type ComposeTarget } from './model';
import { SessionDetail } from './ToPicker';
import { Tip } from '../components/Tip';

type Named = Pick<ComposeTarget, 'session' | 'host' | 'label' | 'runtime'>;

/** A cloud agent runs on no computer: its name is the agent's, and "cloud agent" says what it is. */
export const isCloudTarget = (target: Pick<ComposeTarget, 'session' | 'host'>): boolean => isInboxCloudHost(target.host) || isInboxCloudSession(target.session);

/**
 * The session's name, or null when it has none of any kind (then it is drawn by its agent, as before). The sidebar's
 * order: a name given in the Inbox, else its own name from its host, else its generated title (both are the sessions
 * read's `label`, fresh on every read, so a name changed or cleared shows at once), else its first thread's name.
 */
export function composeSessionName(target: Named, agents: readonly InboxAgentsGroup[] | null): string | null {
  if (isCloudTarget(target)) return target.label?.trim() || hostLabel(target.host, target.runtime);
  let agent: InboxAgent | undefined;
  for (const group of agents ?? []) {
    agent = group.agents.find((a) => a.session === target.session || a.continues?.includes(target.session));
    if (agent) break;
  }
  const given = agent && agentIsNamed(agent) ? agentOwnName(agent) : null;
  return given || target.label?.trim() || agent?.first_thread?.name.trim() || null;
}

/** What follows a named session's name, muted: "Claude Code · harbor", or "cloud agent". */
export const sessionNameAfter = (target: Named & Pick<ComposeTarget, 'project'>): string =>
  isCloudTarget(target) ? 'cloud agent' : `${hostLabel(target.host, target.runtime)} · ${target.project.name}`;

/** Names sessions as the sidebar does, drawn again when the sidebar's agents change. */
export function useSessionNames(): (target: Named) => string | null {
  const agents = useInboxAgents();
  const cache = useMemo(() => new Map<string, string | null>(), [agents]);
  return useCallback(
    (target: Named) => {
      const key = `${target.session}\u0000${target.label ?? ''}`;
      if (!cache.has(key)) cache.set(key, composeSessionName(target, agents));
      return cache.get(key) ?? null;
    },
    [cache, agents],
  );
}

/**
 * To's button's words for one running session (a computer), as the owner's pick drew it: "[mark] <name> · harbor"
 * (its mark says the agent), the project cut as To's always is (`SessionDetail`); a cloud agent "[mark] Grok Bot ·
 * cloud agent"; with no name, as before: "[mark] Claude Code · <project>".
 */
export function ToSessionWords({ target, machine }: { target: ComposeTarget; machine: string | null }) {
  const name = useSessionNames()(target);
  const agent = hostLabel(target.host, target.runtime);
  const cloud = isCloudTarget(target);
  return (
    <>
      <HostMark host={target.host} agent={target.session} />
      {name ? (
        <Tip content={name} cut>
          <b data-compose-to-name="" dir="auto">
            {name}
          </b>
        </Tip>
      ) : (
        <b>{agent}</b>
      )}
      {/* Another machine's agent names its machine, as a start there does ("· kiln-render · Atlas"). */}
      {name && cloud ? (
        <span className="ib-cp-tod">· cloud agent</span>
      ) : (
        <SessionDetail name={target.project.name} root={target.project.root} label={name ? undefined : target.label} suffix={machine ?? undefined} />
      )}
    </>
  );
}
