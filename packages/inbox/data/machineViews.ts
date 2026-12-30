/**
 * Linked machines (docs/agent-guides/inbox-machines.md): every machine and its state, from the merged list, the
 * machines read and the stream's `machines` frames. Nothing draws from it while no machine is linked (machines.ts).
 *
 * The server sends a `machines` frame on every change of a machine's state, so a read that began before the latest
 * frame can carry an older state: a list read built while an update still said Failed lands after the frame that
 * said Updating, and no later frame corrects it until the state moves again. Such a read leaves the views as they are.
 */
import { useRef, useState } from 'react';
import type { MachineView } from '../api';

export interface MachineViewsGate {
  /** A `machines` frame: always the newest state. */
  frame(next: MachineView[]): void;
  /** Taken as a read starts; `read` gets it back with the read's answer. */
  mark(): number;
  /** A read's machines, kept only when no frame came while it ran. */
  read(mark: number, next: MachineView[]): void;
}

/** `machines` frames, with the computers that came back in one counted. */
export interface MachineViewsFrames extends MachineViewsGate {
  back(machines: readonly string[]): readonly string[];
}

export function createMachineViewsGate(put: (next: MachineView[]) => void): MachineViewsGate {
  let frames = 0;
  return {
    frame(next) {
      frames += 1;
      put(next);
    },
    mark: () => frames,
    read(mark, next) {
      if (mark === frames) put(next);
    },
  };
}

/** The third: linked computers come back so far. What was read of one while it was away was its last (decisions). */
export function useMachineViews(): [MachineView[] | null, MachineViewsFrames, number] {
  const [views, setViews] = useState<MachineView[] | null>(null);
  const [back, setBack] = useState(0);
  const gate = useRef<MachineViewsFrames | null>(null);
  // Every list read carries the machines; the same ones keep the same model, so a list read rebuilds nothing.
  gate.current ??= {
    ...createMachineViewsGate((next) => setViews((current) => (current && JSON.stringify(current) === JSON.stringify(next) ? current : next))),
    back: (machines) => {
      if (machines.length > 0) setBack((n) => n + 1);
      return machines;
    },
  };
  return [views, gate.current, back];
}
