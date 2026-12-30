/**
 * A routine's row in the Inbox list: the routine is the sender (the play mark in the agent tile, its
 * name where the project sits), the run is the subject ("Run 9"). A running run shows the Running pill with the dots;
 * only a run that didn't finish (or didn't start) gets the warn mark.
 *
 * The list row carries nothing that says a thread is a routine's, so this reads the routines' list and matches by
 * thread: this computer's routines and every linked computer's (the merged read), so a linked computer's routine row
 * looks the same, Running included. Running shows only while Settings → Rows' "What the agent is doing" is on. Thread ids are ULIDs, so a thread id names one computer's thread.
 */
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { clockTime } from '@plannotator/core/inbox-format';
import { Icon } from '../icons';
import { selfMachineId } from '../inboxUrl';
import { RunningDots } from './marks';

export interface RowScheduled {
  name: string;
  run: number | null;
  state: 'running' | 'failed' | 'didnt_start' | 'other';
}

const marks = new WeakMap<InboxListRow, RowScheduled>();
const looks = new WeakMap<InboxListRow, { from: InboxScheduledRow; look: InboxListRow }>();
const TIME = { format: (d: Date) => clockTime(d) };
const CHANGED = { create: 'Made', update: 'Changed', on: 'Turned on', off: 'Turned off', run: 'Run', delete: 'Deleted' } as const;
/** A routine's computer (`machine`, absent for this one) is the row's (`machine`, absent or this one's id). */
const sameComputer = (s: InboxScheduledRow, row: InboxListRow) => (s.machine ?? null) === (row.machine && row.machine !== selfMachineId() ? row.machine : null);

/** The row as the list draws it: unchanged unless it is a routine's thread, on this computer or a linked one. */
export function scheduledLook(row: InboxListRow, scheduled: readonly InboxScheduledRow[] | null): InboxListRow {
  if (!scheduled || scheduled.length === 0) return row;
  const from = scheduled.find((s) => s.thread_id === row.thread_id && sameComputer(s, row));
  if (!from) return row;
  const had = looks.get(row);
  if (had?.from === from) return had.look;
  const last = from.last_run;
  // A linked computer that is away says no running time (store.ts lastKnownRows): no Running claimed for it.
  const running = from.state === 'running' && !!from.running_since;
  const failed = !running && (last?.outcome === 'didnt_finish' || last?.outcome === 'didnt_start');
  const run = last?.run ?? null;
  // An agent's change line is the thread's latest: the row says that change, not the run.
  const change = from.last_change && from.last_change.at >= row.last_at ? from.last_change : null;
  const preview = change || row.latest_command ? row.latest_preview : running && from.running_since ? `Started at ${TIME.format(new Date(from.running_since))}.` : last?.outcome === 'didnt_start' ? "Didn't start." : failed ? 'The session ended without a reply.' : row.latest_preview;
  const title = change ? `${CHANGED[change.op]} by ${change.by}` : run ? `Run ${run}` : row.thread_name;
  const look: InboxListRow = { ...row, thread_name: title, latest_preview: preview, run: undefined, session_ended: undefined };
  marks.set(look, { name: from.name, run, state: running ? 'running' : last?.outcome === 'didnt_start' ? 'didnt_start' : failed ? 'failed' : 'other' });
  looks.set(row, { from, look });
  return look;
}

const resting = new WeakMap<InboxListRow, InboxListRow>();
/**
 * The row without what its agent is doing now (Settings → Rows, "What the agent is doing" off, the default). A failed
 * run's warn mark, an ended session, questions and drafts stay.
 */
export function restingLook(row: InboxListRow): InboxListRow {
  const routine = marks.get(row);
  if (!row.run && !row.waiting_on && routine?.state !== 'running') return row;
  const had = resting.get(row);
  if (had) return had;
  const look: InboxListRow = { ...row, run: undefined, waiting_on: undefined };
  if (routine) marks.set(look, routine.state === 'running' ? { ...routine, state: 'other' } : routine);
  resting.set(row, look);
  return look;
}

export const scheduledOf = (row: InboxListRow): RowScheduled | undefined => marks.get(row);
/** The name a row's labels give it (Select, Mark read, Unarchive…): a routine's own name, never its run. */
export const rowLabel = (row: InboxListRow, title: string): string => marks.get(row)?.name ?? title;

/** The sender's tile: the play mark in place of the agents' marks. */
export function ScheduledTile() {
  return (
    <span className="st-tile" role="img" aria-label="Routine" data-scheduled-tile="">
      <Icon name="scheduled" size={12} />
    </span>
  );
}

/** Running, with the dots; the warn mark for a run that didn't finish or didn't start; nothing else. */
export function ScheduledBadge({ row }: { row: InboxListRow }) {
  const s = marks.get(row);
  if (!s || s.state === 'other') return null;
  const run = s.run ? `Run ${s.run}` : s.name;
  if (s.state === 'running')
    return (
      <span className="ib-badge ib-bicon ib-b-act st-pill" role="status" aria-label={`${run} running`} data-scheduled-badge="running">
        <RunningDots />
        <span>Running</span>
      </span>
    );
  const words = `${run} ${s.state === 'didnt_start' ? "didn't start" : "didn't finish"}`;
  return (
    <span className="ib-badge ib-bicon ib-b-stop st-warn" aria-label={words} title={words} data-scheduled-badge="failed">
      <Icon name="warn" size={14} />
    </span>
  );
}
export { useScheduled } from './store';
/** A super thread's row look (super/rowLook.tsx), drawn in the same places as a routine's (InboxList.tsx). */
export { superLook, superOf, SuperTile, SuperCount } from '../super/rowLook';
export { useSuperOn } from '../super/superOn';
