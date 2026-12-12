/**
 * A running session named first, as the sidebar names it (the owner's pick, 2026-12-07: "A · Name first"). New
 * message's To list leads each row with the session's name, then its agent and project muted ("Claude Code ·
 * harbor"), then working or when it started; To names a picked session the same way (ToSessionWords.tsx). The name is
 * the sidebar's (`agentRowName`'s order: its own name, given in the Inbox or in its host, else the title its host
 * generated, else the name of the thread it got first): the sessions read already carries the host's name and title
 * (`label`, inbox-sessions.ts `allLive`), and the sidebar's agents add a name given in the Inbox and the first
 * thread's name. A session with no name of any kind is drawn as before: its agent first.
 */
import { useCallback, useMemo } from 'react';
import { isInboxCloudHost, isInboxCloudSession } from '@plannotator/core/inbox-cloud';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';
import { agentOwnName } from '../agents/model';
import { agentIsNamed, useInboxAgentsWho } from '../agentsList';
import { usePictureWorld } from '../pictureWorld';
import { hostLabel, type ComposeTarget } from './model';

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

/**
 * Names sessions as the sidebar does. Drawn again only when who the agents are changes (their names, first threads,
 * ended or not: `useInboxAgentsWho`), never for a poll, so New message is not drawn again on every agents read.
 */
export function useSessionNames(): (target: Named) => string | null {
  // In a picture (pictureWorld.ts): its own agents, the person's never read.
  const world = usePictureWorld();
  const who = useInboxAgentsWho(!world);
  const agents = world ? world.agents : who;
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
