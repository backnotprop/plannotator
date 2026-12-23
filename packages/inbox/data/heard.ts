import type { MachineView, OutboxView } from '../api';

/**
 * Whether this window knows it has heard everything from the computer that owns a thread: this one (`null`) or a linked
 * one. The one place that decides if a copy of a thread is current (queries/thread.ts `showableThread`). It is only
 * while the news stream is up and whole, that computer is online, and its own last number is heard or was read.
 * What was missed while that was not so has marked the copies held then stale (`staleThreads`, `staleMachineThreads`).
 */

type Owner = string | null;

let stream: (() => boolean) | null = null;
const states = new Map<string, MachineView['state']>();
const heard = new Map<Owner, number>();
const last = new Map<Owner, number>();
/** Writes on their way to a linked computer, and whether a record of their thread was heard since. */
const writes = new Map<string, { thread: string | null; heard: boolean }>();

const raise = (of: Map<Owner, number>, owner: Owner, seq: number | null | undefined) => {
  if (typeof seq === 'number' && Number.isSafeInteger(seq)) of.set(owner, Math.max(seq, of.get(owner) ?? 0));
};

/** The live subscription says whether it hears now (sharedEvents.ts). Returns its end. */
export function hearFrom(hears: () => boolean): () => void {
  stream = hears;
  return () => {
    if (stream === hears) stream = null;
  };
}

/** A record of `owner` arrived. */
export function noteHeard(owner: Owner, seq: number | null, threadId: string | null = null): void {
  raise(heard, owner, seq);
  if (threadId) for (const write of writes.values()) if (write.thread === threadId) write.heard = true;
}

/** `owner` said this is its last number. */
export const noteLast = (owner: Owner, seq: number | null | undefined): void => raise(last, owner, seq);

/** A `machines` frame named this computer. Returns its state before. */
export function noteMachine(machine: Pick<MachineView, 'id' | 'state'> & { list_cursor?: number | null }): MachineView['state'] | undefined {
  const before = states.get(machine.id);
  states.set(machine.id, machine.state);
  noteLast(machine.id, machine.list_cursor);
  return before;
}

export const machineState = (machine: string): MachineView['state'] | undefined => states.get(machine);

/** A write's state. True once it is delivered and its thread's record was not heard since it left: that thread's copy lacks it. */
export function noteWrite({ key, state, thread }: Pick<OutboxView, 'key' | 'state'> & { thread?: string | null }): boolean {
  if (state === 'queued' || state === 'sending') {
    if (!writes.has(key)) writes.set(key, { thread: thread ?? null, heard: false });
    return false;
  }
  const write = writes.get(key);
  writes.delete(key);
  return state === 'delivered' && !write?.heard;
}

/** `cursor`: the number the copy was read at. `known`: a last number of `owner` the caller has. */
export function heardAll(owner: Owner, cursor: number, known: number = 0): boolean {
  if (stream && !stream()) return false;
  if (owner !== null && states.get(owner) !== 'online') return false;
  return Math.max(last.get(owner) ?? 0, known) <= Math.max(heard.get(owner) ?? 0, cursor);
}

export function resetHeardForTests(): void {
  stream = null;
  for (const map of [states, heard, last, writes]) map.clear();
}
