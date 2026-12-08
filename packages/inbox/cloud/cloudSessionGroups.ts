import type { InboxAgent, InboxAgentCloudSession } from '@plannotator/core/inbox-types';
import { agentIsNamed } from '../agentsList';

/** The host of an agent that is one cloud session under an environment pairing (inbox-cloud.ts `claude-environment`). */
export const CLOUD_SESSION_HOST = 'cloud-claude-session';

export const isCloudSessionHost = (host: string | null | undefined): boolean => host === CLOUD_SESSION_HOST;

/**
 * A cloud session's name under its environment is its branch, else its repository, else `fallback` (its row name,
 * a thread's subject for a session with no repository).
 */
export function cloudSessionName(cloud: InboxAgentCloudSession, fallback: string): string {
  return cloud.branch ?? cloud.repo ?? fallback;
}

export interface CloudRepoGroup<E> {
  /** Null: the sessions with no repository, drawn first, right under the environment, with no caption. */
  repo: string | null;
  entries: { entry: E; name: string }[];
}

export interface CloudEnvironmentGroup<E> {
  /** The environment pairing's session id. */
  id: string;
  /** The machine it is paired on. Null when no machine is linked. */
  machine: string | null;
  name: string;
  count: number;
  repos: CloudRepoGroup<E>[];
}

/**
 * The cloud agents grouped as the sidebar draws them: each environment's sessions under it, by repository in the
 * order they come (the list's order), and every other cloud agent (a routine, a bot) as it was, after them. A
 * session with a repository and no branch sits under that repository's caption and shows the repository.
 */
export function cloudEnvironmentGroups<E extends { agent: InboxAgent; name: string; machine?: string | null }>(entries: readonly E[]): { environments: CloudEnvironmentGroup<E>[]; others: E[] } {
  const environments: CloudEnvironmentGroup<E>[] = [];
  const others: E[] = [];
  for (const entry of entries) {
    const cloud = entry.agent.cloud_session;
    if (!cloud) {
      others.push(entry);
      continue;
    }
    const machine = entry.machine ?? null;
    let env = environments.find((e) => e.id === cloud.environment.id && e.machine === machine);
    if (!env) environments.push((env = { id: cloud.environment.id, machine, name: cloud.environment.name, count: 0, repos: [] }));
    const repo = cloud.repo ?? null;
    let group = env.repos.find((r) => r.repo === repo);
    if (!group) env.repos.push((group = { repo, entries: [] }));
    // A name the person set (Rename…) wins over the branch.
    const name = agentIsNamed(entry.agent) ? entry.name : cloudSessionName(cloud, entry.name);
    group.entries.push({ entry, name });
    env.count++;
  }
  for (const env of environments) env.repos.sort((a, b) => (a.repo === null ? 0 : 1) - (b.repo === null ? 0 : 1));
  return { environments, others };
}

/**
 * The machine an environment's header adds after its name: a far machine's, only where its environment shares a
 * name with another ("Claude Code cloud · Studio"), as the Projects list tells a far project apart.
 */
export function cloudEnvironmentMachine(env: CloudEnvironmentGroup<unknown>, all: readonly CloudEnvironmentGroup<unknown>[], self: string | null, machineName: (id: string) => string | null): string | null {
  if (env.machine === null || env.machine === self) return null;
  const clash = all.some((other) => other !== env && other.name === env.name);
  return clash ? machineName(env.machine) : null;
}
