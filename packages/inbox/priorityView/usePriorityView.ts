/** The Priority view as the list reads it while on (app/useListView.ts), as Recent activity's `useRecentActivity`. */
import { useMemo, useRef } from 'react';
import { inboxHostName, inboxSectionWaitsOnPerson, type InboxListRow, type InboxListSection, type InboxRankedThread } from '@plannotator/core/inbox-types';
import type { ListSort } from '../listView';
import { useSessionLabels, type SessionLabels } from '../sessionLabels';
import { titleOf } from '../components/rowParts';
import { noticeLatest } from '../archiveLeave';
import { anyInPriority, entriesOf, inPriority, priorityInfos, priorityKeys, prioritySections, waitSince, waitsLong, withOwnAdds, type PriorityInfo, type PriorityNames } from './model';

export interface PriorityView {
  sort: ListSort;
  /** Only the rows Priority draws; `live`: of the latest read, the threads ranked since the last sort too ("N new"). */
  sections: (sections: InboxListSection[], live: boolean) => InboxListSection[];
  holds: (row: InboxListRow) => boolean;
  infos: (sections: readonly InboxListSection[]) => ReadonlyMap<string, PriorityInfo>;
}

export function usePriorityView(on: boolean, ranking: readonly InboxRankedThread[] | undefined, listSort: ListSort, rows: ReadonlyMap<string, InboxListRow>): PriorityView | null {
  const labels = useSessionLabels();
  const now = useMemo(() => entriesOf(on ? ranking : undefined), [on, ranking]);
  // The order holds until the list is sorted whole; what the person adds meanwhile takes its place in it.
  const sort = `${on} ${ranking === undefined} ${listSort.epoch}`;
  const drawn = useRef({ sort: '', entries: now });
  const held = useMemo(() => {
    const entries = drawn.current.sort === sort ? withOwnAdds(drawn.current.entries, now) : now;
    drawn.current = { sort, entries };
    return entries;
  }, [sort, now]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the clock of the last whole sort: no row turns old under the pointer.
  const at = useMemo(() => Date.now(), [sort]);
  const key = useMemo(() => (on ? priorityKeys(held, at) : null), [on, held, at]);
  const names = useMemo<PriorityNames>(() => {
    let agents: ReturnType<typeof agentsOf> | null = null;
    return {
      thread: (id) => (rows.has(id) ? titleOf(rows.get(id)!) : null),
      // Read once an entry names something that is no thread, never on a plain list read.
      agent: (name) => (agents ??= agentsOf(rows.values(), labels)).get(name) ?? agents.get(name.toLowerCase()) ?? null,
    };
  }, [rows, labels]);
  return useMemo(
    () =>
      key
        ? {
            sort: { ...listSort, by: key, waiting: (row) => (held.has(row.thread_id) ? null : waitsLong(row, at) ? 'old' : 'waiting'), since: (row) => (held.has(row.thread_id) ? '' : waitSince(row)) },
            sections: (sections, live) => prioritySections(sections, now, live ? now : held),
            holds: (row) => inPriority(row, now, held) || inboxSectionWaitsOnPerson(row.section),
            infos: (sections) => priorityInfos(sections, key, (id) => (now.get(id) ?? held.get(id))!, titleOf, names, (id) => held.has(id)),
          }
        : null,
    [key, listSort, now, held, names, at],
  );
}

/** Something is in this list's Priority as of the latest read, a thread behind "N new" too; one archived here is out at once. */
export function useInPriority(latest: InboxListSection[], leaving: ReadonlySet<string> | undefined, ranking: readonly InboxRankedThread[] | undefined, cut: (sections: InboxListSection[]) => InboxListSection[]): boolean {
  return useMemo(() => anyInPriority(noticeLatest(latest, leaving), ranking, cut), [latest, leaving, ranking, cut]);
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
