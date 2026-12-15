import { useEffect, useState } from 'react';
import { INBOX_AGENTS_LISTED_MAX, type InboxAgent, type InboxAgentsGroup, type InboxComposeProject } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';

/** An older peer can fill all forty slots with workers and omit live sessions entirely.
 * Its New message read still has those sessions. Only ask when filtering actually left holes. */
export function olderAgentMachines(groups: readonly InboxAgentsGroup[] | null, visible: readonly InboxAgentsGroup[] | null, self: string | null): string[] {
  return (groups ?? []).flatMap((group, i) => {
    const count = group.agents.length;
    return group.machine && group.machine !== self && count === INBOX_AGENTS_LISTED_MAX &&
      group.total > count + (group.past_cap?.length ?? 0) && (visible?.[i]?.agents.length ?? count) < count ? [group.machine] : [];
  });
}

export function liveAgents(projects: InboxComposeProject[]): InboxAgent[] {
  return projects.flatMap(({ project, sessions }) => sessions.map((s): InboxAgent => ({
    id: s.session, session: s.session, host: s.host, runtime: s.runtime, label: s.label,
    project: { id: project.id, name: project.name }, live: true, waiting: 0, state: s.busy ? 'working' : 'idle',
    started_at: s.started_at, last_seen_at: s.last_seen_at, inbox_off: s.inbox_off,
  }))).sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''));
}

export function useOlderLinkedAgents(groups: readonly InboxAgentsGroup[] | null, visible: readonly InboxAgentsGroup[] | null, self: string | null) {
  const [extra, setExtra] = useState<ReadonlyMap<string, InboxAgent[]>>(new Map());
  const key = olderAgentMachines(groups, visible, self).join(',');
  useEffect(() => {
    if (!key) return;
    let current = true;
    const ids = key.split(',');
    void Promise.all(ids.map(async (machine) => {
      const rows = await inboxApi.composeSessions(null, null, machine).then((model) => liveAgents(model.projects)).catch(() => []);
      return [machine, rows] as const;
    })).then((entries) => { if (current) setExtra(new Map(entries)); });
    return () => { current = false; };
  }, [key, groups]);
  return key ? extra : null;
}
