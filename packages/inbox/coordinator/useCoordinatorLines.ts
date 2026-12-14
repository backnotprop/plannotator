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

/** When the thread's agent last took something in it: it wrote there, or a message there reached it. 0: never. */
function agentTookAt(row: InboxListRow): number {
  // `sent`: the person's message is the last one, so only its delivery counts; else the last message is the agent's, or a note to it.
  const times = [row.last_agent_at, row.sent ? row.sent.checked_at : row.last_at];
  return Math.max(0, ...times.map((at) => (at ? Date.parse(at) : 0)).filter(Number.isFinite));
}

type LinesFrom = Omit<Parameters<typeof gridThreads>[0], 'rows' | 'seenOf' | 'outbox' | 'hiddenOf'>;

/** The lines as the list, the agents and the clock have them now. */
export function coordinatorLinesOf(coordinator: InboxCoordinator, from: LinesFrom, now: number): CoordinatorLine[] {
  const rows = gridRows(from.sections);
  const rowOf = new Map(rows.map((r) => [r.thread_id, r]));
  const threads = new Map(gridThreads({ ...from, rows, seenOf: (row) => row.grid_seen, hiddenOf: () => false }).map((t) => [t.id, t]));
  // The thread each agent took something in last, of all it has: what it works on now.
  const current = new Map<string, { id: string; at: number }>();
  for (const t of threads.values()) {
    const at = agentTookAt(rowOf.get(t.id)!);
    if (t.agent && at > (current.get(t.agent.key)?.at ?? 0)) current.set(t.agent.key, { id: t.id, at });
  }
  const lines: CoordinatorLine[] = [];
  for (const entry of heldEntries(coordinator)) {
    const thread = threads.get(entry.thread_id);
    const row = rowOf.get(entry.thread_id);
    if (!thread || !row) continue;
    const machine = rowMachine(row, from.machines);
    const place = coordinatorPlaceOf(thread, now, {
      done: !!entry.done_at,
      current: row.run === 'starting' || (!!thread.agent && current.get(thread.agent.key)?.id === thread.id),
      stopped: coordinator.stopped_threads?.includes(entry.thread_id) === true,
      failed: coordinator.failed_threads?.includes(entry.thread_id) === true,
    });
    lines.push({ id: entry.thread_id, entry, row, thread, place, machine: machine ? (from.machines.names.get(machine) ?? null) : null });
  }
  return lines;
}

export function useCoordinatorLines(coordinator: InboxCoordinator | null): CoordinatorLines {
  const list = useListModel(useQueryClient());
  const groups = useInboxAgents(true);
  const labels = useSessionLabels();
  const now = useMinuteClock();
  const sections = list?.sections ?? null;
  const machines = useMemo(() => machinesModel(list?.machines), [list?.machines]);
  return useMemo(() => {
    const held = coordinator ? heldEntries(coordinator).length > 0 : false;
    if (!coordinator || !sections || !held) return { lines: [], groups: [], byId: new Map(), pending: held };
    const lines = coordinatorLinesOf(coordinator, { sections, groups, machines, labels }, now);
    return { lines, groups: coordinatorGroupsOf(lines), byId: new Map(lines.map((l) => [l.id, l])) };
  }, [coordinator, sections, groups, machines, labels, now]);
}
