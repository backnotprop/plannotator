import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import type { InboxListRow, InboxPlanLimit } from '@plannotator/core/inbox-types';

type Plan = InboxPlanLimit['plan'];
export const WaitingAgents = createContext<ReadonlyMap<string, number>>(new Map());
export function useWaitingAgents(plan: Plan, machine: string | null) {
  return useContext(WaitingAgents).get(plan + ':' + (machine ?? 'self')) ?? 0;
}
type Group = { plan: Plan; size: number; last: number; group: string };

export function recoveryGroups(rows: Iterable<InboxListRow>, self: string | null) {
  const waiting = new Map<string, number>();
  const waves = new Map<string, Group>();
  const seen = new Set<string>();
  for (const row of rows) {
    const limit = row.plan_limit;
    if (!limit || limit.state === 'near') continue;
    const key = limit.plan + ':' + (!row.machine || row.machine === self ? 'self' : row.machine);
    // Only a launch's original thread carries the wait. Pins and snoozed copies repeat it.
    const id = key + ':' + row.thread_id;
    if (seen.has(id)) continue;
    seen.add(id);
    if (limit.state === 'waiting') waiting.set(key, (waiting.get(key) ?? 0) + 1);
    if (limit.state !== 'went_on' || !limit.wave || !Number.isFinite(Date.parse(limit.at))) continue;
    const wave = (limit.login ? limit.plan + ':' + limit.login : key) + ':' + limit.wave;
    const entry = waves.get(wave) ?? { plan: limit.plan, size: 0, last: 0, group: key };
    entry.size++;
    entry.last = Math.max(entry.last, Date.parse(limit.at));
    waves.set(wave, entry);
  }
  return { waiting, waves };
}

/** Wait for a quiet interval after the last delivery. A list refresh, a pin or a linked computer
 * catching up must not make a second announcement or replay yesterday's recoveries. */
export function usePlanRecovery(rows: ReadonlyMap<string, InboxListRow>, self: string | null, readAccounts: () => void, announce: (line: string) => void) {
  const groups = useMemo(() => recoveryGroups(rows.values(), self), [rows, self]);
  const { waves } = groups;
  // The same counts keep the same map: it is the value of a context over the whole page, and a new one with every list
  // change (a thread opened marks it seen) would make React look through all of it for the few readers.
  const kept = useRef(groups.waiting);
  if (!sameCounts(kept.current, groups.waiting)) kept.current = groups.waiting;
  const waiting = kept.current;
  const opened = useRef(Date.now());
  const said = useRef(new Set<string>());
  const report = useRef(announce);
  report.current = announce;
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const [wave, { plan, size, last, group }] of waves) {
      if (said.current.has(wave) || last < opened.current) continue;
      const delay = (waiting.has(group) ? 12_000 : 2500) - (Date.now() - last);
      timers.push(
        setTimeout(
          () => {
            said.current.add(wave);
            report.current(`${plan === 'codex' ? 'Codex' : 'Claude Code'} has room again. ${size} ${size === 1 ? 'agent' : 'agents'} went on.`);
          },
          Math.max(0, delay),
        ),
      );
    }
    return () => timers.forEach(clearTimeout);
  }, [waiting, waves]);
  const anyLimitWait = waiting.size > 0;
  const lastLimitWait = useRef(false);
  useEffect(() => {
    if (lastLimitWait.current !== anyLimitWait) readAccounts();
    lastLimitWait.current = anyLimitWait;
  }, [anyLimitWait, readAccounts]);
  return waiting;
}

function sameCounts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, n] of a) if (b.get(key) !== n) return false;
  return true;
}
