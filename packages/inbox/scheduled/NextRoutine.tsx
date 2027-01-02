import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { useMinuteClock } from '../components/Undelivered';
import { nextRunWords, nextWhenWords } from './words';
import { routineComputer, useScheduled, type ScheduledSnapshot } from './store';
import './nextRoutine.css';

export function nextRoutine(snapshot: Pick<ScheduledSnapshot, 'on' | 'launchOn' | 'rows' | 'computers' | 'error'>, now: number): InboxScheduledRow | null {
  if (snapshot.error) return null;
  let first: InboxScheduledRow | null = null;
  let firstTime = Infinity;
  for (const row of snapshot.rows ?? []) {
    if (!row.enabled || row.state === 'off' || row.state === 'done' || !row.schedule || !row.next_run) continue;
    const time = Date.parse(row.next_run);
    if (!Number.isFinite(time) || time <= now || time >= firstTime) continue;
    if (row.machine) {
      const computer = snapshot.computers.find((item) => item.id === row.machine);
      if (!computer?.on || computer.away || !computer.launch_on) continue;
    } else if (!snapshot.on || !snapshot.launchOn) continue;
    first = row;
    firstTime = time;
  }
  return first;
}

export function NextRoutine() {
  const snapshot = useScheduled();
  const now = useMinuteClock(snapshot.rows?.some((row) => !!row.next_run) === true && !snapshot.error);
  const row = nextRoutine(snapshot, now);
  if (!row?.next_run) return null;
  const machine = routineComputer(snapshot, row);
  const countdown = nextRunWords(row, now).replace(/^In /, 'in ');
  return (
    <p className="ib-next-routine" data-next-routine="">
      Next routine: <bdi dir="auto">{row.name}</bdi>{machine ? <> · <bdi dir="auto">{machine}</bdi></> : null}
      {' · '}<time dateTime={row.next_run}>{nextWhenWords(row.next_run, new Date(now))}</time>{' ('}{countdown}{')'}
    </p>
  );
}
