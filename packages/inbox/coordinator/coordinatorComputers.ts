/**
 * "Looks after" across the person's computers (docs/agent-guides/inbox-coordinator.md, "Several projects"): the
 * coordinator's own computer's projects, then each linked computer's under its name, ticked the same way. One read for
 * the setup page and New coordinator, asked of the computer the coordinator lives on. With no linked computer, or an
 * Inbox too old to say, there are no groups and the menu is the one list it was.
 */
import { useEffect, useState } from 'react';
import type { CoordinatorComputersWire, CoordinatorLinkedProject } from '../../shared/inbox/coordinator-types';
import { get } from '../api';
import type { FolderGroup, FolderTicks } from '../compose/FolderMenu';
import type { LaunchProject } from '../compose/model';
import { inboxUrl } from '../inboxUrl';

export type Computers = CoordinatorComputersWire['computers'];
const READ_AGAIN_MS = 10_000;

/** The window's held copy of each computer's last answer (by the coordinator's machine): a card drawn again starts from it. */
const held = new Map<string, Computers>();
const keyOf = (machine: string | null) => machine ?? '';

/** One read of `/coordinators/projects`, kept in the held copy. Null when it could not be read. */
export async function readComputers(machine: string | null, signal?: AbortSignal): Promise<Computers | null> {
  const url = inboxUrl('/coordinators/projects', machine ? `machine=${encodeURIComponent(machine)}` : undefined);
  const wire = await get<CoordinatorComputersWire>(url, signal).catch(() => null);
  if (signal?.aborted || !Array.isArray(wire?.computers)) return null;
  held.set(keyOf(machine), wire.computers);
  for (const heard of listeners) heard(machine, wire.computers);
  return wire.computers;
}

/** Every card on screen takes a read any of them asked for (a full-permissions press reads again at once). */
const listeners = new Set<(machine: string | null, computers: Computers) => void>();

export const heldComputers = (machine: string | null): Computers | undefined => held.get(keyOf(machine));

/** Read while `active`, and again every few seconds: a computer that wakes shows its projects. `machine`: the coordinator's, when it is linked. */
export function useCoordinatorComputers(active: boolean, machine: string | null = null): Computers {
  const [readFor, setReadFor] = useState<{ machine: string | null; computers: Computers } | null>(null);
  useEffect(() => {
    if (!active) return;
    const heard = (from: string | null, computers: Computers) => from === machine && setReadFor({ machine, computers });
    listeners.add(heard);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let delay = READ_AGAIN_MS;
      if (document.visibilityState !== 'hidden') {
        const computers = await readComputers(machine, controller.signal);
        if (controller.signal.aborted) return;
        if (computers) {
          // A computer with a cold launch check returns projects straight away. Pick up its first answer promptly.
          if (computers.some((one) => one.workersPending)) delay = 600;
        }
      }
      timer = setTimeout(read, delay);
    };
    void read();
    return () => {
      listeners.delete(heard);
      controller.abort();
      clearTimeout(timer);
    };
  }, [active, machine]);
  return (readFor?.machine === machine ? readFor.computers : active ? heldComputers(machine) : undefined) ?? [];
}

/**
 * The menu's linked groups: what was read there, and while a computer is away the ones already ticked, so they can be
 * unticked. Undefined: no linked computer, one list.
 */
export function farTicks(computers: Computers, linked: readonly CoordinatorLinkedProject[], onToggle: (project: LaunchProject, machine: string) => void): FolderTicks['far'] {
  const [here, ...there] = computers;
  if (!here || there.length === 0) return undefined;
  const quiet = (one: Computers[number]) => (one.self ? 'this computer' : one.away ? 'away' : null);
  const groups = there.map((one): FolderGroup => {
    const projects: LaunchProject[] = one.away
      ? linked.filter((p) => p.machine === one.machine).map((p) => ({ id: p.project, name: p.name, root: '', exists: true }))
      : one.projects.map((p) => ({ ...p, exists: true }));
    const notice = one.away ? `${one.name} is away. Its projects show when it's back.` : projects.length === 0 ? 'No projects there yet.' : null;
    return { machine: one.machine, name: one.name, quiet: quiet(one), home: one.home, projects, last: null, scratch: null, notice: notice ? { line: notice, command: null } : null, far: true };
  });
  return { here: { name: here.name, quiet: quiet(here) }, groups, has: (machine, project) => linked.some((one) => one.machine === machine && one.project === project), onToggle };
}

/** A press on a linked computer's project: ticked or unticked. One deleted there since goes with it. */
export function toggleLinked(linked: readonly CoordinatorLinkedProject[], project: Pick<LaunchProject, 'id' | 'name'>, machine: string, computers: Computers): CoordinatorLinkedProject[] {
  const there = (one: CoordinatorLinkedProject) => {
    const computer = computers.find((c) => c.machine === one.machine);
    return !computer || computer.away === true || computer.projects.some((p) => p.id === one.project);
  };
  const kept = linked.filter(there);
  const same = (one: CoordinatorLinkedProject) => one.machine === machine && one.project === project.id;
  if (kept.some(same)) return kept.filter((one) => !same(one));
  return [...kept, { machine, project: project.id, name: project.name, computer: computers.find((c) => c.machine === machine)?.name ?? '' }];
}
