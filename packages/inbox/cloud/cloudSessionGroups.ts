import type { InboxAgent } from '@plannotator/core/inbox-types';

export interface CloudRepoGroup<E> {
  /** Null for the sessions with no repository. */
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
 * session with no name of its own yet reads "acme/api · main": under that repository's heading, its branch is enough.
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
    const name = repo && entry.name === entry.agent.label ? (cloud.branch ?? entry.name) : entry.name;
    group.entries.push({ entry, name });
    env.count++;
  }
  for (const env of environments) env.repos.sort((a, b) => (a.repo === null ? 0 : 1) - (b.repo === null ? 0 : 1));
  return { environments, others };
}

/**
 * The machine an environment's header adds after its name: a far machine's, only where its environment shares a
 * name with another ("Claude Code (Cloud) · Studio").
 */
export function cloudEnvironmentMachine(env: CloudEnvironmentGroup<unknown>, all: readonly CloudEnvironmentGroup<unknown>[], self: string | null, machineName: (id: string) => string | null): string | null {
  if (env.machine === null || env.machine === self) return null;
  const clash = all.some((other) => other !== env && other.name === env.name);
  return clash ? machineName(env.machine) : null;
}
