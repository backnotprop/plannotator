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
const writes = new Map<string, { thread: string | null; route: string; heard: boolean }>();
/** Threads a write reached whose record is not here yet (its `delivered` frame often comes milliseconds before), by turn. */
const landed = new Map<string, number>();
let turn = 0;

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
  if (!threadId) return;
  landed.delete(threadId);
  for (const write of writes.values()) if (write.thread === threadId) write.heard = true;
}

/** `owner` said this is its last number. */
export const noteLast = (owner: Owner, seq: number | null | undefined): void => raise(last, owner, seq);

/** A `machines` frame named this computer. Returns its state before. */
export function noteMachine(machine: Pick<MachineView, 'id' | 'state'> & { list_cursor?: number | null }): MachineView['state'] | undefined {
  const before = states.get(machine.id);
  states.set(machine.id, machine.state);
  // Back: its copies are all unchecked now, and its numbers may start lower (its data put back from a backup).
  if (before !== undefined && before !== 'online' && machine.state === 'online') {
    heard.delete(machine.id);
    last.delete(machine.id);
  }
  noteLast(machine.id, machine.list_cursor);
  return before;
}

export const machineState = (machine: string): MachineView['state'] | undefined => states.get(machine);

/**
 * A write's state. Delivered with no record of its thread heard since it left, that thread's copy is not current until
 * the record comes or a read sent after this lands (`noteThreadRead`). True when it names no thread: any copy of that
 * computer may lack it.
 */
export function noteWrite({ key, state, thread, route = '' }: Pick<OutboxView, 'key' | 'state'> & { thread?: string | null; route?: string }): boolean {
  if (state === 'queued' || state === 'sending') {
    if (!writes.has(key)) writes.set(key, { thread: thread ?? null, route, heard: false });
    return false;
  }
  const write = writes.get(key);
  writes.delete(key);
  if (state !== 'delivered' || write?.heard) return false;
  if (!thread) return true;
  landed.set(thread, ++turn);
  return false;
}

/** Picks of this message wait for its computer. */
export const picksWait = (messageId: string): boolean => [...writes.values()].some((write) => write.route === `messages/${messageId}/picks`);

/** The order of the latest write that landed: a thread read takes it as it is sent. */
export const writeTurn = (): number => turn;

/** A read of the thread, sent at `sentAt` (`writeTurn`), is its copy now. */
export function noteThreadRead(threadId: string, sentAt: number): void {
  if ((landed.get(threadId) ?? Infinity) <= sentAt) landed.delete(threadId);
}

/** Out of reach, with nothing newer to show meanwhile. An Inbox too old for this one (`needs_update`) or unlinked goes on without us. */
export function machineAsleep(machine: Owner): boolean {
  const state = machine === null ? undefined : states.get(machine);
  return state === 'offline' || state === 'connecting';
}

/**
 * `cursor`: the number the copy of `threadId` was read at. `known`: a last number of `owner` the caller has. `asleep`: a
 * computer asleep counts as heard too, for a copy that was current as it went (queries/thread.ts `slept`).
 */
export function heardAll(owner: Owner, cursor: number, known: number = 0, threadId: string | null = null, asleep = false): boolean {
  if (threadId && landed.has(threadId)) return false;
  if (stream && !stream()) return false;
  if (owner !== null && states.get(owner) !== 'online' && !(asleep && machineAsleep(owner))) return false;
  return Math.max(last.get(owner) ?? 0, known) <= Math.max(heard.get(owner) ?? 0, cursor);
}

export function resetHeardForTests(): void {
  stream = null;
  for (const map of [states, heard, last, writes, landed]) map.clear();
}
