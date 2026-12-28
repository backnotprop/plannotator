import type { InboxAgent, InboxAgentCloudSession, InboxMessageWire } from '@plannotator/core/inbox-types';
import { inboxAgentsNow } from '../agentsList';

/** The host of an agent that is one cloud session under an environment pairing (inbox-cloud.ts `claude-environment`). */
export const CLOUD_SESSION_HOST = 'cloud-claude-session';

/** The page of a session on claude.ai, or null: only an address there is ever linked. */
function claudePage(url: unknown): string | null {
  return typeof url === 'string' && url.startsWith('https://claude.ai/') ? url : null;
}

export const cloudSessionUrl = (cloud: InboxAgentCloudSession | undefined): string | null => claudePage((cloud as { url?: unknown } | undefined)?.url);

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
 * A list row's slot for a session begun on claude.ai, which has no project here: its repository, and before it a name
 * the person gave it, or its first thread's while another session works in the same repository. Null: the row reads as
 * any agent's (a session started here is in its project).
 */
export function cloudSessionSlot(agent: InboxAgent | undefined, peers: readonly InboxAgent[], given: string | null, subject: string | null): { name: string | null; repo: string | null } | null {
  const cloud = agent?.cloud_session;
  if (!agent || !cloud || agent.project?.name !== cloud.environment.name) return null;
  const repo = cloud.repo ?? null;
  const thread = agent.first_thread?.name.trim() || null;
  const shared = peers.some((peer) => peer.session !== agent.session && peer.live && peer.cloud_session?.repo === cloud.repo);
  const name = given ?? (!repo ? (thread ?? agent.label?.trim() ?? null) : shared && thread !== subject ? thread : null);
  return name || repo ? { name, repo } : null;
}
