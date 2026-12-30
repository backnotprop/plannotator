import { useEffect, useRef, useState } from 'react';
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

/** With nothing moved there, a machine is still asked this often: "Last heard" on an agent's card says the minute. */
const ASK_AGAIN_MS = 60_000;

/** `groups` is a new object at almost every list read (a poll moves `last_seen_at`): `sessions_rev` says when to ask. */
export function useOlderLinkedAgents(groups: readonly InboxAgentsGroup[] | null, visible: readonly InboxAgentsGroup[] | null, self: string | null) {
  const [extra, setExtra] = useState<ReadonlyMap<string, InboxAgent[]>>(new Map());
  const asked = useRef(new Map<string, { rev: number | undefined; at: number }>());
  const key = olderAgentMachines(groups, visible, self).join(',');
  useEffect(() => {
    if (!key) return;
    const ids = key.split(',');
    for (const machine of asked.current.keys()) if (!ids.includes(machine)) asked.current.delete(machine);
    setExtra((held) => ([...held.keys()].every((machine) => ids.includes(machine)) ? held : new Map([...held].filter(([machine]) => ids.includes(machine)))));
    for (const machine of ids) {
      const rev = groups?.find((group) => group.machine === machine)?.sessions_rev;
      const last = asked.current.get(machine);
      if (last && last.rev === rev && Date.now() - last.at < ASK_AGAIN_MS) continue;
      const ask = { rev, at: Date.now() };
      asked.current.set(machine, ask);
      void inboxApi.composeSessions(null, null, machine).then((model) => liveAgents(model.projects)).catch(() => null).then((rows) => {
        if (asked.current.get(machine) !== ask) return;
        // Failed: the next list read asks again.
        if (!rows) asked.current.delete(machine);
        setExtra((held) => new Map(held).set(machine, rows ?? []));
      });
    }
  }, [key, groups]);
  return key ? extra : null;
}
