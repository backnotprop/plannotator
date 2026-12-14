/**
 * The threads a coordinator holds, as the screen draws them (docs/agent-guides/inbox-coordinator.md): each one the
 * Inbox list has a row for, read as Grid reads it (grid/gridInput.ts `gridThreads`) and placed in one group
 * (packages/shared/inbox/coordinator-groups.ts). A thread let go of is not drawn; one the list has no row for (not
 * read yet) is left out until it has one.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import { coordinatorGroupsOf, coordinatorPlaceOf, type CoordinatorGroup, type CoordinatorPlace } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { useListModel } from '../data/queries/list';
import { useInboxAgents } from '../agentsList';
import { useSessionLabels } from '../sessionLabels';
import { machinesModel, rowMachine } from '../machines';
import { gridRows, gridThreads } from '../grid/gridInput';

export interface CoordinatorLine {
  id: string;
  entry: InboxCoordinatorThread;
  row: InboxListRow;
  thread: GridThreadIn;
  place: CoordinatorPlace;
  /** The computer's name when another computer's thread. */
  machine: string | null;
}

export interface CoordinatorLines {
  lines: CoordinatorLine[];
  groups: { group: CoordinatorGroup; lines: CoordinatorLine[] }[];
  byId: ReadonlyMap<string, CoordinatorLine>;
  /** It holds threads and the Inbox list is not read yet: nothing is counted, so nothing may be said of the counts. */
  pending?: boolean;
}

/** The time, again each minute: the groups move with the clock (Grid's thresholds). */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The entries drawn: not let go of, the newest entry per thread. */
export function heldEntries(coordinator: InboxCoordinator): InboxCoordinatorThread[] {
  const byThread = new Map<string, InboxCoordinatorThread>();
  for (const entry of coordinator.managed) if (!entry.released_at) byThread.set(entry.thread_id, entry);
  return [...byThread.values()];
}

export function useCoordinatorLines(coordinator: InboxCoordinator | null): CoordinatorLines {
  const list = useListModel(useQueryClient());
  const groups = useInboxAgents();
  const labels = useSessionLabels();
  const now = useMinuteClock();
  const sections = list?.sections ?? null;
  const machines = useMemo(() => machinesModel(list?.machines), [list?.machines]);
  return useMemo(() => {
    const entries = coordinator ? heldEntries(coordinator) : [];
    if (!sections || entries.length === 0) return { lines: [], groups: [], byId: new Map(), pending: entries.length > 0 };
    const rows = gridRows(sections);
    const wanted = new Set(entries.map((e) => e.thread_id));
    const threads = new Map(gridThreads({ sections, rows, groups, machines, labels, seenOf: (row) => row.grid_seen, hiddenOf: () => false }).filter((t) => wanted.has(t.id)).map((t) => [t.id, t]));
    const rowOf = new Map(rows.filter((r) => wanted.has(r.thread_id)).map((r) => [r.thread_id, r]));
    const lines: CoordinatorLine[] = [];
    for (const entry of entries) {
      const thread = threads.get(entry.thread_id);
      const row = rowOf.get(entry.thread_id);
      if (!thread || !row) continue;
      const machine = rowMachine(row, machines);
      lines.push({ id: entry.thread_id, entry, row, thread, place: coordinatorPlaceOf(thread, now, { done: !!entry.done_at, stopped: coordinator?.stopped_threads?.includes(entry.thread_id) === true, failed: coordinator?.failed_threads?.includes(entry.thread_id) === true }), machine: machine ? (machines.names.get(machine) ?? null) : null });
    }
    return { lines, groups: coordinatorGroupsOf(lines), byId: new Map(lines.map((l) => [l.id, l])) };
  }, [coordinator, sections, groups, machines, labels, now]);
}
