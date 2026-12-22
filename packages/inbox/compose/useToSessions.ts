import { useMemo } from 'react';
import type { ComposeSessionsModel, MachineView } from '../api';
import { inboxMarksHave, type InboxLinkedMark } from '@plannotator/core/inbox-types';
import { linkedToMachines } from './linkedToMachines';
import type { ComposeGroup } from './model';
import { HERE, type ToMachine } from './toMachines';
import { useLinkedTarget } from './useLinkedTarget';
import { useMachineLaunches } from './useMachineLaunches';

const NO_PROJECTS: ComposeSessionsModel['projects'] = [];

/**
 * To's list and its machine switch for a dialog that picks a running agent and starts none (the Board's New card):
 * this computer's sessions and those of each linked computer whose Inbox takes `mark`. None takes it: `machines` is
 * undefined (To's plain list) and nothing is read.
 */
export function useToSessions(input: {
  active: boolean;
  mark: InboxLinkedMark;
  all: readonly MachineView[];
  sessions: ComposeSessionsModel | null;
  groups: readonly ComposeGroup[];
  home: string | null;
  chosen: string | null;
}) {
  const { all, groups, home, mark, sessions } = input;
  const takes = useMemo(() => new Set(all.filter((m) => !m.self && m.state !== 'revoked' && inboxMarksHave(m.marks, mark)).map((m) => m.id)), [all, mark]);
  const linked = input.active && takes.size > 0;
  const there = useMachineLaunches(linked, null);
  const to = useLinkedTarget(linked, there, sessions?.projects ?? NO_PROJECTS, input.chosen);
  const { linkedSessions } = to;
  const machines = useMemo<ToMachine[] | undefined>(() => {
    if (!linked) return undefined;
    const here: ToMachine = { key: HERE, machine: null, name: all.find((m) => m.self)?.name ?? 'This computer', self: true, asleep: false, since: null, home, groups, launch: null, notice: null };
    return linkedToMachines(here, all.filter((m) => takes.has(m.id)), there.reads, linkedSessions, null, undefined).map((m) => ({ ...m, launch: null, notice: null }));
  }, [linked, all, takes, there.reads, linkedSessions, home, groups]);
  const anyLive = (sessions?.projects ?? NO_PROJECTS).some((g) => g.sessions.length > 0) || (machines ?? []).some((m) => m.machine !== null && m.groups.length > 0);
  return { ...to, machines, anyLive, settled: !linked || there.settled };
}
