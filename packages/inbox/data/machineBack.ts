import { useEffect, useState, useSyncExternalStore } from 'react';
import { machineOf } from '../inboxUrl';

/** How often each linked machine came back online while this window was open. */
const backs = new Map<string, number>();
const listeners = new Set<() => void>();

export function noteMachineBack(machine: string): void {
  backs.set(machine, (backs.get(machine) ?? 0) + 1);
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** A count that moves each time `machine` is back; this computer's own (null) never does. */
export function useMachineBacks(machine: string | null): number {
  return useSyncExternalStore(subscribe, () => (machine ? (backs.get(machine) ?? 0) : 0), () => 0);
}

/** `again` each time `machine` is back, outside a component. Returns its end. */
export function onMachineBack(machine: string, again: () => void): () => void {
  let seen = backs.get(machine);
  return subscribe(() => {
    const now = backs.get(machine);
    if (now === seen) return;
    seen = now;
    again();
  });
}

/** For shared UI (`mediaBack`): a file's address says which linked machine it is on. */
export function onMediaBack(src: string, again: () => void): () => void {
  const machine = /\/m\/(ibx_[^/]+)\//.exec(src)?.[1];
  return machine ? onMachineBack(machine, again) : () => {};
}

/** `again` each time the machine that owns `id` is back. */
export function useOnMachineBack(machine: string | null, again: () => void): void {
  const back = useMachineBacks(machine);
  const [seen, setSeen] = useState(back);
  useEffect(() => {
    if (seen === back) return;
    setSeen(back);
    again();
  });
}

/**
 * A picture or film of the file `id` at `src`: `failed` until its machine is back, then it loads again. One that was
 * still loading as the machine came back and fails after that loads again too. Its element takes `key`.
 */
export function useShownMedia(id: string | null | undefined, src: string | null | undefined): { failed: boolean; key: number; onError: () => void } {
  const back = useMachineBacks(machineOf(id));
  const [load, setLoad] = useState({ src, back, failed: false });
  const current = load.src !== src || (load.failed && load.back !== back) ? { src, back, failed: false } : load;
  if (current !== load) setLoad(current);
  return { failed: current.failed, key: current.back, onError: () => setLoad(current.back === back ? { ...current, failed: true } : { src, back, failed: false }) };
}
