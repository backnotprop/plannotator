import type { InboxAgent, InboxAgentCloudSession, InboxMessageWire } from '@plannotator/core/inbox-types';
import { inboxAgentsNow } from '../agentsList';
import { CLAUDE_CLOUD } from '../compose/claudeCloud';
import { lastLaunchAgent } from '../compose/model';

/** The host of an agent that is one cloud session under an environment pairing (inbox-cloud.ts `claude-environment`). */
export const CLOUD_SESSION_HOST = 'cloud-claude-session';

/** The page of a session on claude.ai, or null: only an address there is ever linked. */
function claudePage(url: unknown): string | null {
  return typeof url === 'string' && url.startsWith('https://claude.ai/') ? url : null;
}

export const cloudSessionUrl = (cloud: InboxAgentCloudSession | undefined): string | null => claudePage(cloud?.url);

/** A thread's claude.ai session: the newest its messages started or woke, else the one that wrote in it. */
export function threadCloudUrl(thread: { messages: readonly InboxMessageWire[] }): string | null {
  const agents = (inboxAgentsNow() ?? []).flatMap((group) => group.agents);
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const { cloud_wake: wake, author } = thread.messages[i]!;
    const url =
      (wake?.preset === 'claude-environment' ? claudePage(wake.run_url) : null) ??
      (author.kind === 'agent' && author.host === CLOUD_SESSION_HOST ? cloudSessionUrl(agents.find((agent) => agent.session === author.session)?.cloud_session) : null);
    if (url) return url;
  }
  return null;
}

/** The one place to stop a cloud session is claude.ai: its menu item says so. */
export const CLOUD_OPEN_LABEL = 'Open or stop on claude.ai';

/**
 * A list row's slot for a session begun on claude.ai, which has no project here: a name the person gave it, or its
 * first thread's where the row does not say that already, then its repository. Null: the row reads as any agent's (a
 * session started here is in its project).
 */
export function cloudSessionSlot(agent: InboxAgent | undefined, given: string | null, subject: string | null): { name: string | null; repo: string | null } | null {
  const cloud = agent?.cloud_session;
  if (!agent || !cloud || agent.project?.name !== cloud.environment.name) return null;
  const repo = cloud.repo ?? null;
  const thread = agent.first_thread?.name.trim() || null;
  const name = given ?? (thread !== subject || !repo ? thread : null) ?? (repo ? null : (agent.label?.trim() ?? null));
  return name || repo ? { name, repo } : null;
}

/**
 * What the person started last from New message, for "+" on a project row and Add agent: an agent's host, or
 * `claude-cloud` for a Claude cloud session. A message to a session begun on claude.ai started nothing.
 */
export function lastStartedAgent(rows: Parameters<typeof lastLaunchAgent>[0] & readonly { addressee?: { host: string; session?: string } | null }[]): string | null {
  const agents = new Map((inboxAgentsNow() ?? []).flatMap((group) => group.agents).map((agent) => [agent.session, agent]));
  return lastLaunchAgent(
    rows.map((row) => {
      if (row.addressee?.host !== CLOUD_SESSION_HOST) return row;
      const agent = agents.get(row.addressee.session ?? '');
      return agent?.cloud_session && agent.project?.name === agent.cloud_session.environment.name ? row : { created_at: row.created_at, run: null, addressee: { host: CLAUDE_CLOUD } };
    }),
  );
}
