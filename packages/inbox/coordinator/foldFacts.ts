/**
 * What a coordinator's folded row in the Inbox list says (CoordinatorFoldRow.tsx): its chat's list row (for its name)
 * and how many of its threads are stuck, as its own list reads stuck (useCoordinatorLines.ts, coordinator-groups.ts).
 * The list read as Grid reads it (grid/gridInput.ts `gridThreads`, a pass over every row) is worked out once per list
 * read and shared by every folded row, never once per row: the rows then only look their threads up.
 */
import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { ListModel } from '../api';
import { useListModel } from '../data/queries/list';
import { useInboxAgents } from '../agentsList';
import { useSessionLabels } from '../sessionLabels';
import { machinesModel } from '../machines';
import { gridRows, gridThreads } from '../grid/gridInput';
import { heldEntries, useMinuteClock } from './useCoordinatorLines';
import { waitsOnAnswer, type FoldGroup } from './listFold';

interface Read {
  sections: readonly InboxListSection[];
  machines: ListModel['machines'];
  groups: ReturnType<typeof useInboxAgents>;
  labels: ReturnType<typeof useSessionLabels>;
  rows: ReadonlyMap<string, InboxListRow>;
  threads: ReadonlyMap<string, GridThreadIn>;
}

/** The last list read worked out: every folded row asks with the same inputs, so all but the first take it as it is. */
let last: Read | null = null;
/** How many times the list was worked out (tests: once per list read, whatever the number of rows). */
let passes = 0;
export const foldFactsPasses = () => passes;

function readOf(sections: readonly InboxListSection[], machines: ListModel['machines'], groups: Read['groups'], labels: Read['labels']): Read {
  if (last && last.sections === sections && last.machines === machines && last.groups === groups && last.labels === labels) return last;
  passes += 1;
  const rows = gridRows(sections);
  const threads = gridThreads({ sections, rows, groups, machines: machinesModel(machines), labels, seenOf: (row) => row.grid_seen, hiddenOf: () => false });
  last = { sections, machines, groups, labels, rows: new Map(rows.map((row) => [row.thread_id, row])), threads: new Map(threads.map((thread) => [thread.id, thread])) };
  return last;
}

export function useFoldFacts(group: FoldGroup): { chat: InboxListRow | undefined; stuck: number } {
  const list = useListModel(useQueryClient());
  const groups = useInboxAgents();
  const labels = useSessionLabels();
  const now = useMinuteClock();
  const read = list?.sections ? readOf(list.sections, list.machines, groups, labels) : null;
  const { coordinator, rows } = group;
  return useMemo(() => {
    if (!read) return { chat: undefined, stuck: 0 };
    const ids = new Set(rows.map((row) => row.thread_id));
    let stuck = 0;
    // A thread that waits on the person's answer is counted as needing them, never twice.
    for (const entry of heldEntries(coordinator)) {
      const thread = read.threads.get(entry.thread_id);
      const row = read.rows.get(entry.thread_id);
      if (!thread || !row || !ids.has(entry.thread_id) || waitsOnAnswer(row)) continue;
      const place = coordinatorPlaceOf(thread, now, { done: !!entry.done_at, stopped: coordinator.stopped_threads?.includes(entry.thread_id) === true });
      if (place.group === 'stuck') stuck += 1;
    }
    return { chat: read.rows.get(coordinator.thread_id), stuck };
  }, [read, coordinator, rows, now]);
}
