/**
 * The coordinator reads regular, snoozed and archived workers together. Their work state still comes from Grid.
 * Only the two window lists fold work away. A coordinator's commands and watch continue to see its actual state.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { inboxRowArchived, type InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import { coordinatorGroupsOf, coordinatorPlaceOf, type CoordinatorGroup, type CoordinatorPlace } from '../../shared/inbox/coordinator-groups';
import { correctionOf } from '../../shared/inbox/coordinator-correct';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { useListModel } from '../data/queries/list';
import { useInboxAgents } from '../agentsList';
import { useSessionLabels } from '../sessionLabels';
import { rowAgentMachine } from '../agentsView/model';
import { machinesModel, rowMachine } from '../machines';
import { gridRows, gridThreads } from '../grid/gridInput';

export interface CoordinatorLine {
  id: string;
  entry: InboxCoordinatorThread;
  row: InboxListRow;
  thread: GridThreadIn;
  place: CoordinatorPlace;
  /** The computer its agent runs on, by name, when not this one (`agentComputer`). */
  machine: string | null;
  /** That computer's id, also when its name is not known. */
  machineId?: string | null;
  /** That computer cannot be reached now. */
  machineAway?: boolean;
}

export interface CoordinatorLines {
  lines: CoordinatorLine[];
  groups: { group: CoordinatorGroup | 'quiet'; lines: CoordinatorLine[] }[];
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
export function heldEntries(coordinator: Pick<InboxCoordinator, 'managed'>): InboxCoordinatorThread[] {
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

type LinesFrom = Omit<Parameters<typeof gridThreads>[0], 'rows' | 'seenOf' | 'outbox' | 'hiddenOf'> & {
  snoozed?: readonly InboxListRow[];
  coordinator_rows?: readonly InboxListRow[];
};

/** What its lines are worked out from: nothing else of the coordinator (its Tot, its summary, its pass) works them out again. */
/** `says_now` is never left out: without it a question nobody brought up puts its thread under Needs you. */
type LinesOwner = InboxCoordinator | (Pick<InboxCoordinator, 'managed' | 'stopped_threads' | 'failed_threads' | 'stuck_threads'> & { says_now: InboxCoordinator['says_now'] });

/**
 * The other computer a row's agent runs on, by name and id; null for this one. The agent's own, when it works from another
 * computer in a thread held here (or there): its messages say which. Else the thread's.
 */
function agentComputer(row: InboxListRow, machines: LinesFrom['machines']): Pick<CoordinatorLine, 'machine' | 'machineId' | 'machineAway'> {
  const own = rowAgentMachine(row);
  const machineId = own ? (own === machines.self ? null : own) : rowMachine(row, machines);
  const said = row.author.kind === 'agent' && row.author.machine === machineId ? row.author.machine_name : null;
  return { machineId, machineAway: !!machineId && machines.away.has(machineId), machine: machineId ? (machines.names.get(machineId) ?? said ?? null) : null };
}

/** Whether the thread is stuck, and why, as its Inbox decided it for the commands and the notices too. An older one says only which failed. */
function stuckIn(c: LinesOwner, { id, running }: GridThreadIn): { why: string | null } | null {
  if (!c.stuck_threads) return c.failed_threads?.includes(id) ? { why: 'Failed' } : null;
  const why = Object.hasOwn(c.stuck_threads, id) ? c.stuck_threads[id]! : undefined;
  // The list already has it running again and the record was read before that. One that hangs runs too, and has no words.
  return why === undefined || (running && why !== null) ? null : { why };
}

/** The lines as the list, the agents and the clock have them now. */
export function coordinatorLinesOf(coordinator: LinesOwner, from: LinesFrom, now: number): CoordinatorLine[] {
  const rows = gridRows(from.sections);
  const rowOf = new Map(rows.map((r) => [r.thread_id, r]));
  // A list read and a local snooze/undo can overlap. Prefer the visible row, and count an id once.
  for (const extra of [from.snoozed, from.coordinator_rows]) {
    for (const row of extra ?? []) if (!rowOf.has(row.thread_id)) rowOf.set(row.thread_id, row);
  }
  const threads = new Map(gridThreads({ ...from, coordinator: true, rows: [...rowOf.values()], seenOf: (row) => row.grid_seen, hiddenOf: () => false }).map((t) => [t.id, t]));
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
    const place = coordinatorPlaceOf(thread, now, {
      done: !!entry.done_at,
      // Put in Quiet by a coordinator who looked: only a question or an action item brings it back.
      stepsWaiting: row.steps_waiting && !entry.quiet_at,
      current: row.run === 'starting' || (!!thread.agent && current.get(thread.agent.key)?.id === thread.id),
      unasked: coordinator.says_now === true && !entry.passed_up?.some((p) => p.now?.state === 'waiting'),
      stopped: coordinator.stopped_threads?.includes(entry.thread_id) === true,
      stuck: stuckIn(coordinator, thread),
      // The coordinator looked and corrected how it reads, until its agent does something new or fails.
      corrected: correctionOf(entry, thread, coordinator.failed_threads?.includes(entry.thread_id) === true)?.as ?? null,
    });
    // Picking is still a draft. Keep the row visible until Send closes the question in the worker.
    if (row.answered_not_sent && place.group !== 'needs_you') {
      place.group = 'needs_you';
      place.mark = 'question';
      place.why = 'Draft, not sent';
    }
    if (place.group !== 'needs_you') {
      // A worker's archive is separate from a coordinator marking it done. A message after archive
      // returns it to normal placement. Keep a merged PR's own mark even in the archive.
      if (inboxRowArchived(row) && row.resolved_at) {
        if (place.group !== 'merged') {
          place.group = 'done';
          place.mark = 'archived';
          place.why = null;
        }
        place.at = Math.max(Date.parse(row.resolved_at), place.group === 'merged' ? place.at : 0);
      }
      if ((place.group === 'merged' || place.group === 'done') && entry.done_at) {
        const done = Date.parse(entry.done_at);
        if (Number.isFinite(done)) place.at = row.resolved_at || place.group === 'merged' ? Math.max(place.at, done) : done;
      }
    }
    lines.push({ id: entry.thread_id, entry, row, thread, place, ...agentComputer(row, from.machines) });
  }
  return lines;
}

/** Both the main Inbox and the Threads tab must surface a question, even on quiet or finished work. */
export function panelGroups<T extends { place: CoordinatorPlace; entry?: Pick<InboxCoordinatorThread, 'quiet_at'> } = CoordinatorLine>(lines: readonly T[]): { group: CoordinatorGroup | 'quiet'; lines: T[] }[] {
  const quiet: T[] = [];
  const done: T[] = [];
  const active: T[] = [];
  for (const line of lines) {
    if (line.place.group === 'needs_you') active.push(line);
    else if (line.entry?.quiet_at) quiet.push(line);
    else if (line.place.group === 'done' || line.place.group === 'merged') done.push(line);
    else active.push(line);
  }
  const groups: { group: CoordinatorGroup | 'quiet'; lines: T[] }[] = coordinatorGroupsOf(active);
  if (quiet.length) groups.push({ group: 'quiet', lines: quiet.sort((a, b) => Date.parse(b.entry!.quiet_at!) - Date.parse(a.entry!.quiet_at!)) });
  if (done.length) groups.push({ group: 'done', lines: done.sort((a, b) => b.place.at - a.place.at) });
  return groups;
}

export function useCoordinatorLines(coordinator: InboxCoordinator | null): CoordinatorLines {
  const list = useListModel(useQueryClient());
  const groups = useInboxAgents(true);
  const labels = useSessionLabels();
  const now = useMinuteClock();
  const sections = list?.sections ?? null;
  const snoozed = list?.snoozed;
  const outside = list?.coordinator_rows;
  const machines = useMemo(() => machinesModel(list?.machines), [list?.machines]);
  const { managed, stopped_threads, failed_threads, stuck_threads, says_now } = coordinator ?? {};
  return useMemo(() => {
    const held = managed ? heldEntries({ managed }).length > 0 : false;
    if (!managed || !sections || !held) return { lines: [], groups: [], byId: new Map(), pending: held };
    const lines = coordinatorLinesOf({ managed, stopped_threads, failed_threads, stuck_threads, says_now }, { sections, groups, machines, labels, snoozed, coordinator_rows: outside }, now);
    return { lines, groups: panelGroups(lines), byId: new Map(lines.map((l) => [l.id, l])) };
  }, [managed, stopped_threads, failed_threads, stuck_threads, says_now, sections, groups, machines, labels, snoozed, outside, now]);
}
