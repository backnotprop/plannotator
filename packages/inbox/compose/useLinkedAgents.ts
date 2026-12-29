import { useMemo, useSyncExternalStore } from 'react';
import { linkedMachineFacts, linkedMachineIds, linkedMachinesRev, onLinkedMachines, type LinkedMachineFacts } from '../inboxUrl';
import { composeTargets, type ComposeTarget } from './model';
import { useLinkedTarget } from './useLinkedTarget';
import { useMachineLaunches } from './useMachineLaunches';

export interface LinkedAgent {
  target: ComposeTarget;
  machine: string;
  machineName: string;
}

const NONE: LinkedAgent[] = [];
const ONLINE = (facts: LinkedMachineFacts) => facts.state === 'online';

/**
 * The agents running on linked computers that can take a message now, for a list that starts none (⌘K's Actions,
 * Decision data's Ask). `takes`: which online computers count (a constant function). `waits`: some computer counts, so
 * agents may come; `settled`: each has answered or failed once. With none that counts, nothing is read.
 */
export function useLinkedAgents(active: boolean, takes: (facts: LinkedMachineFacts) => boolean = ONLINE) {
  const rev = useSyncExternalStore(onLinkedMachines, linkedMachinesRev, () => 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const taken = useMemo(() => new Set(linkedMachineIds().filter((id) => ONLINE(linkedMachineFacts(id)!) && takes(linkedMachineFacts(id)!))), [rev, takes]);
  const waits = taken.size > 0;
  const there = useMachineLaunches(active && waits, null);
  const { linkedSessions } = useLinkedTarget(waits, there, [], null);
  const agents = useMemo(
    () =>
      !waits
        ? NONE
        : there.machines
            .filter((m) => taken.has(m.id) && m.state === 'online')
            .flatMap((m) => composeTargets(linkedSessions.get(m.id) ?? []).map((target) => ({ target, machine: m.id, machineName: m.name }))),
    [waits, taken, there.machines, linkedSessions],
  );
  return { agents, waits, settled: !waits || there.settled, readOne: there.readOne };
}
