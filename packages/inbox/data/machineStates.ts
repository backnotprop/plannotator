import type { QueryClient } from '@tanstack/react-query';
import type { MachineView } from '../api';
import { staleMachineThreads } from './queries/thread';
import { runStepsMachineBack } from './runSteps';

/**
 * Each linked machine's state as the latest `machines` frame said it (App.tsx `onMachines`).
 *
 * A linked machine's held thread copy is drawn at an open only while that machine is online (panes/paneReads.ts): while
 * it is anything else its records are not heard here, so every copy of its threads is marked stale as the frame says so,
 * and a read sent before that lands stale (data/queries/thread.ts `readMark`). A thread of a machine that is away is read
 * again on the window's steady retry while it fails (THREAD_READ_RETRY_MS: each read pokes the link, so the server
 * redials that machine), not on records here, and at once when a frame says that machine is online again.
 */
const states = new Map<string, MachineView['state']>();

/** The machine is linked and online now: its records reach this window. */
export const machineOnline = (machine: string): boolean => states.get(machine) === 'online';

/** The machine is linked and not online (asleep, connecting, out of date, removed). */
export const machineAway = (machine: string): boolean => {
  const state = states.get(machine);
  return state !== undefined && state !== 'online';
};

/** A `machines` frame: copies of an away machine's threads go stale, and again as it is back, when its agents' steps on screen are read again too. Returns the machines seen again (away before, online now). */
export function hearMachines(client: QueryClient, next: readonly MachineView[]): string[] {
  const back: string[] = [];
  for (const machine of next) {
    if (machine.self) continue;
    const before = states.get(machine.id);
    states.set(machine.id, machine.state);
    if (machine.state !== 'online') staleMachineThreads(client, machine.id);
    else if (before !== undefined && before !== 'online') {
      // Back: its server says so before it replays the records missed meanwhile, so a copy read while it was away (the
      // forward still sends) is not drawn until a read after this frame (`machineBack` reads the ones on screen).
      staleMachineThreads(client, machine.id);
      runStepsMachineBack(machine.id);
      void client.invalidateQueries({ queryKey: ['coordinator-artifacts'], predicate: (query) => query.state.status === 'error' });
      back.push(machine.id);
    }
  }
  return back;
}

/** Tests: no machine heard. */
export function resetMachineStates(): void {
  states.clear();
}
