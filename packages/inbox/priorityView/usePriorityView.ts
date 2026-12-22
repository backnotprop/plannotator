/** The Priority view as the list reads it while on (app/useListView.ts), as Recent activity's `useRecentActivity`. */
import { useMemo } from 'react';
import { inboxHostName, type InboxListRow, type InboxListSection, type InboxRankedThread } from '@plannotator/core/inbox-types';
import type { ListSort } from '../listView';
import type { MachinesModel } from '../machines';
import { useSessionLabels, type SessionLabels } from '../sessionLabels';
import { titleOf } from '../components/rowParts';
import { entriesOf, priorityInfos, priorityKeys, prioritySections, type PriorityInfo, type PriorityNames } from './model';

const RANKING_MARK = 'priority-items';

export interface PriorityView {
  sort: ListSort;
  /** Only the rows Priority draws; `live`: of the latest read, the threads ranked since the last sort too ("N new"). */
  sections: (sections: InboxListSection[], live: boolean) => InboxListSection[];
  infos: (sections: readonly InboxListSection[]) => ReadonlyMap<string, PriorityInfo>;
}

export function usePriorityView(on: boolean, ranking: readonly InboxRankedThread[] | undefined, listSort: ListSort, rows: ReadonlyMap<string, InboxListRow>, machines: MachinesModel): PriorityView | null {
  const labels = useSessionLabels();
  const now = useMemo(() => entriesOf(on ? ranking : undefined), [on, ranking]);
  // The order holds until the list is sorted whole, or until the person pins or unpins: that is their own act.
  const pins = on ? [...now.values()].filter((entry) => entry.pinned).map((entry) => entry.thread_id).join(' ') : '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const held = useMemo(() => now, [on, ranking === undefined, listSort.epoch, pins]);
  const old = useMemo(() => new Set(machines.linked.filter((machine) => !machine.marks?.includes(RANKING_MARK)).map((machine) => machine.id)), [machines]);
  const key = useMemo(() => (on ? priorityKeys(held, (row) => row.priority?.person === true && !!row.machine && old.has(row.machine)) : null), [on, held, old]);
  const names = useMemo<PriorityNames>(() => {
    let agents: ReturnType<typeof agentsOf> | null = null;
    return {
      thread: (id) => (rows.has(id) ? titleOf(rows.get(id)!) : null),
      // Read once an entry names something that is no thread, never on a plain list read.
      agent: (name) => (agents ??= agentsOf(rows.values(), labels)).get(name) ?? agents.get(name.toLowerCase()) ?? null,
    };
  }, [rows, labels]);
  return useMemo(
    () => (key ? { sort: { ...listSort, by: key }, sections: (sections, live) => prioritySections(sections, now, live ? now : held), infos: (sections) => priorityInfos(sections, key, now, titleOf, names) } : null),
    [key, listSort, now, held, names],
  );
}

/** Every agent the list knows, by session id and by its name. */
function agentsOf(rows: Iterable<InboxListRow>, labels: SessionLabels): Map<string, { name: string; host: string | null }> {
  const agents = new Map<string, { name: string; host: string | null }>();
  for (const row of rows) {
    const author = row.author.kind === 'agent' ? row.author : null;
    for (const who of [author, row.addressee, ...(row.participants ?? [])]) {
      if (!who?.session) continue;
      const host = who.host ?? null;
      const label = labels[who.session];
      agents.set(who.session, { name: label ?? ('name' in who ? who.name : null) ?? (host ? inboxHostName(host) : 'An agent'), host });
      if (label) agents.set(label.toLowerCase(), { name: label, host });
    }
  }
  return agents;
}
