import type { QueryClient } from '@tanstack/react-query';
import type { InboxEvent, OutboxView } from '../../api';
import { threadOfRecord } from '../../openThreadReads';
import { threadDrawReady } from '../../threadDrawReady';
import { changeThread, heldThread, isThreadStale, noteMissed, staleBefore, staleMachineThreads, staleThread, staleThreads } from '../queries/thread';
import { drawSoon } from './drawGap';
import { noteWrite } from '../heard';
import { machineOf } from '../../inboxUrl';
import { applyRecord, recordMovesFiles, type HeldThread } from './record';

export type StreamOutcome = { threadId: string; kind: 'applied' | 'none' | 'reread' | 'unheld'; files?: boolean } | { threadId: null; kind: 'any' };

const fallbacks = new Map<string, number>();
export function applierFallbacks(): Record<string, number> {
  return Object.fromEntries(fallbacks);
}
const fellBack = (event: InboxEvent | null, why: 'reread' | 'any') => {
  const key = `${event?.kind ?? 'unplaced'}:${why}`;
  fallbacks.set(key, (fallbacks.get(key) ?? 0) + 1);
};

const ahead = new Map<string, HeldThread>();
const gates = new Map<string, Promise<unknown>>();
const returns = new Map<string, number>();

/** A linked machine is back: its records not drawn yet carry its old numbers, and the read that follows has them. */
export function dropWaiting(machine: string): void {
  returns.set(machine, (returns.get(machine) ?? 0) + 1);
  for (const threadId of ahead.keys()) if (machineOf(threadId) === machine) ahead.delete(threadId);
}

export function applyStreamRecord(client: QueryClient, event: InboxEvent | null): StreamOutcome {
  const threadId = event ? threadOfRecord(event) : null;
  if (!event || threadId === null) {
    fellBack(event, 'any');
    ahead.clear();
    staleThreads(client);
    return { threadId: null, kind: 'any' };
  }
  // Nor does a read on its way miss anything by it.
  if (event.kind === 'swarm' && event.quiet) return { threadId, kind: 'none' };
  const held = heldThread(client, threadId);
  if (!held || isThreadStale(client, threadId)) {
    ahead.delete(threadId);
    if (!machineOf(threadId) && 'seq' in event && typeof event.seq === 'number') noteMissed(threadId, event.seq);
    return { threadId, kind: 'unheld' };
  }
  // A linked machine's read on its way is judged by its number as it lands, not by when it left (`staleBefore`).
  const stale = () => (machineOf(threadId) && 'seq' in event && typeof event.seq === 'number' ? staleBefore(client, threadId, event.seq) : staleThread(client, threadId));
  const base = ahead.get(threadId) ?? held;
  const outcome = applyRecord(base, event);
  const files = recordMovesFiles(base, event);
  if (outcome.kind === 'reread') {
    fellBack(event, 'reread');
    ahead.delete(threadId);
    stale();
  }
  if (outcome.kind !== 'applied') return { threadId, kind: outcome.kind, files };
  const mine = outcome.model;
  const owner = machineOf(threadId) ?? '';
  const since = returns.get(owner);
  ahead.set(threadId, mine);
  const ready = event.kind === 'message' ? threadDrawReady(mine.thread) : null;
  const write = () => {
    if (returns.get(owner) !== since) return;
    if (ahead.get(threadId) === mine) ahead.delete(threadId);
    const now = heldThread(client, threadId);
    if (!now || isThreadStale(client, threadId)) return;
    const again = applyRecord(now, event);
    if (again.kind === 'applied') changeThread(client, threadId, () => again.model);
    else if (again.kind === 'reread') stale();
  };
  const before = gates.get(threadId);
  const gate = before && ready ? Promise.allSettled([before, ready]) : (before ?? ready);
  if (!gate) {
    drawSoon(write);
    return { threadId, kind: 'applied', files };
  }
  const queued = gate.then(() => drawSoon(write), () => drawSoon(write));
  gates.set(threadId, queued);
  void queued.then(() => {
    if (gates.get(threadId) === queued) gates.delete(threadId);
  });
  return { threadId, kind: 'applied', files };
}

/**
 * A linked machine's record (an `event: machine` frame). A current copy takes it in place, as this Inbox's own do: its
 * seq and the copy's cursor are both that machine's, and a frame missed (the machine away, a gap in this stream) has
 * marked the copy stale. What cannot be applied makes the copy it names stale until read again, and every copy of that
 * machine's threads when it names none (a project, a kind this build does not know). A read already on its way that
 * answers from before this record is stale as it lands, one from it on is current (`staleBefore`): the thread read
 * through the forward carries that machine's cursor.
 */
export function staleMachineRecord(client: QueryClient, machine: string, seq: number, record: InboxEvent | null): void {
  // Only the Board reads these, as App.tsx has it for this Inbox's own.
  if (record?.kind === 'card' || record?.kind === 'initiative') return;
  const threadId = record ? threadOfRecord(record) : null;
  if (threadId === null) {
    staleMachineThreads(client, machine);
    return;
  }
  if (Number.isSafeInteger(seq)) {
    const { kind } = applyStreamRecord(client, { ...record!, seq } as InboxEvent);
    // A read on its way is judged by its cursor as it lands, not by when it left: one from after this record has it.
    if (kind === 'unheld') noteMissed(threadId, seq);
    return;
  }
  staleThread(client, threadId);
}

/** A held write's state (an `outbox` frame): delivered or not. Its thread's copy waits for its record (data/heard.ts). */
export function outboxDelivered(client: QueryClient, entry: Pick<OutboxView, 'key' | 'state' | 'machine'> & { thread?: string | null; route?: string }): boolean {
  if (noteWrite(entry)) staleMachineThreads(client, entry.machine);
  return entry.state === 'delivered';
}

export { staleMachineThreads };
