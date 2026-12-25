import { useState } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { inboxApi, type ThreadModel } from '../../api';
import { reconcileRead, type HeldThread } from '../apply/record';
import { THREAD_KEEP, THREAD_KEEP_MS } from '../client';
import { inboxKeys } from '../keys';
import type { ThreadReadOptions } from '../../threadUpdates';
import { machineOf } from '../../inboxUrl';

const readsOut = new Map<string, number>();
/** Each answer `readThread` gave, with `readMark()` as it was sent: `putThread` checks it whoever stores the answer. */
const sentMarks = new WeakMap<ThreadModel, number>();

export function readThread(threadId: string, timeoutMs: number, signal?: AbortSignal, options?: ThreadReadOptions): Promise<ThreadModel> {
  readsOut.set(threadId, (readsOut.get(threadId) ?? 0) + 1);
  const sentAt = readMark();
  return inboxApi.thread(threadId, timeoutMs, signal, options).then((model) => (sentMarks.set(model, sentAt), model)).finally(() => {
    const left = (readsOut.get(threadId) ?? 1) - 1;
    if (left > 0) readsOut.set(threadId, left);
    else readsOut.delete(threadId);
  });
}

export function threadReadsOut(threadId: string): number {
  return readsOut.get(threadId) ?? 0;
}

export function heldThread(client: QueryClient, threadId: string): HeldThread | undefined {
  return client.getQueryData<HeldThread>(inboxKeys.thread(threadId));
}

const missed = new Map<string, number>();

export function noteMissed(threadId: string, seq: number): void {
  missed.set(threadId, Math.max(seq, missed.get(threadId) ?? 0));
}

/**
 * Each time a held copy is marked stale, in order: one thread (`staleThread`), one linked machine's threads
 * (`staleMachineThreads`) or every thread (`staleThreads`). A linked machine's thread read sent before a mark that
 * concerns it lands stale (`putThread`'s `sentAt`): its answer may be from before what the mark stands for (a record of
 * that machine, that machine going away, a gap in this window's stream, which never replays that machine's frames).
 * Only linked machines' threads are marked one by one (this Inbox's own never are: nothing kept for them), and a
 * thread's mark goes when its copy leaves the cache, folded into `floor` so a read sent before it still lands stale.
 */
let marks = 0;
let floor = 0;
const markedAt = new Map<string, number>();
/** At most this many marks are kept one by one (a thread marked with no copy here never leaves the cache): the oldest folds into `floor`. */
const MARKS_KEPT = 256;
const mark = (key: string) => {
  markedAt.delete(key);
  markedAt.set(key, ++marks);
  if (markedAt.size <= MARKS_KEPT) return;
  const [oldest, at] = markedAt.entries().next().value!;
  floor = Math.max(floor, at);
  markedAt.delete(oldest);
};
const ALL = '*';
const machineKey = (machine: string) => `machine:${machine}`;
const watched = new WeakSet<QueryClient>();
/** The copy of `threadId` left `client`'s cache (dropped, trimmed, collected): its mark folds into `floor`. */
function forgetOnRemove(client: QueryClient): void {
  if (watched.has(client)) return;
  watched.add(client);
  client.getQueryCache().subscribe((event) => {
    const threadId = event.type === 'removed' ? event.query.queryKey[2] : undefined;
    if (typeof threadId !== 'string' || !markedAt.has(threadId)) return;
    floor = Math.max(floor, markedAt.get(threadId)!);
    markedAt.delete(threadId);
  });
}

/** The order of the latest stale mark: a read takes it as it is sent. */
export const readMark = (): number => marks;

/** Tests: how many marks are kept one by one. */
export const marksKept = (): number => markedAt.size;

function markedSince(threadId: string, sentAt: number): boolean {
  const machine = machineOf(threadId);
  if (!machine) return false;
  return Math.max(markedAt.get(threadId) ?? 0, markedAt.get(machineKey(machine)) ?? 0, markedAt.get(ALL) ?? 0, floor) > sentAt;
}

/**
 * `sentAt`: `readMark()` when the read was sent (a `readThread` answer carries its own); a linked machine's read sent
 * before a mark of its thread lands stale, and so does one whose sending is not known.
 */
export function putThread(client: QueryClient, threadId: string, read: ThreadModel, sentAt: number | undefined = sentMarks.get(read)): HeldThread {
  const held = reconcileRead(heldThread(client, threadId), read);
  client.setQueryData<HeldThread>(inboxKeys.thread(threadId), held);
  trimThreads(client);
  const unknown = sentAt === undefined && machineOf(threadId) !== null;
  if (!(read.cursor >= (missed.get(threadId) ?? 0)) || unknown || (sentAt !== undefined && markedSince(threadId, sentAt))) staleThread(client, threadId);
  else missed.delete(threadId);
  return heldThread(client, threadId) ?? held;
}

/** The held copy is this answer, or one from further in the same Inbox's records. */
export function heldAsNew(client: QueryClient, threadId: string, answer: ThreadModel): boolean {
  const held = heldThread(client, threadId);
  return !!held && held.serverSession === answer.serverSession && held.cursor >= answer.cursor;
}

/**
 * A Send's own answer (`thread_read`), taken as the reply was written: stored unless the held copy is as new. At the
 * same place the held one stays, since a run line moves with no record.
 */
export function putSentAnswer(client: QueryClient, threadId: string, answer: ThreadModel, sentAt?: number): HeldThread {
  return heldAsNew(client, threadId, answer) ? heldThread(client, threadId)! : putThread(client, threadId, answer, sentAt);
}

export function changeThread(client: QueryClient, threadId: string, change: (held: HeldThread) => HeldThread): void {
  const key = inboxKeys.thread(threadId);
  const state = client.getQueryState<HeldThread>(key);
  if (!state?.data) return;
  client.setQueryData<HeldThread>(key, change(state.data), { updatedAt: state.dataUpdatedAt });
  if (state.isInvalidated) void client.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
}

export function showableThread(client: QueryClient, threadId: string, now: number = Date.now()): HeldThread | null {
  const state = client.getQueryState<HeldThread>(inboxKeys.thread(threadId));
  if (!state?.data || state.isInvalidated || now - state.dataUpdatedAt > THREAD_KEEP_MS) return null;
  if (state.data.run !== undefined || state.data.thread.message_window) return null;
  return state.data;
}

export function isThreadStale(client: QueryClient, threadId: string): boolean {
  return client.getQueryState(inboxKeys.thread(threadId))?.isInvalidated ?? true;
}

export function staleThread(client: QueryClient, threadId: string): void {
  if (machineOf(threadId)) {
    forgetOnRemove(client);
    mark(threadId);
  }
  void client.invalidateQueries({ queryKey: inboxKeys.thread(threadId), exact: true, refetchType: 'none' });
}

export function staleThreads(client: QueryClient): void {
  mark(ALL);
  void client.invalidateQueries({ queryKey: inboxKeys.threads(), refetchType: 'none' });
}

/** The held copy answers from this record of its thread, or a later one. */
export function heldThrough(client: QueryClient, threadId: string, seq: number): boolean {
  return !isThreadStale(client, threadId) && (heldThread(client, threadId)?.cursor ?? -1) >= seq;
}

/** A linked machine's record names this thread: only an answer from its `seq` on is current, whenever that read was sent. */
export function staleBefore(client: QueryClient, threadId: string, seq: number): void {
  if (heldThrough(client, threadId, seq)) return;
  noteMissed(threadId, seq);
  void client.invalidateQueries({ queryKey: inboxKeys.thread(threadId), exact: true, refetchType: 'none' });
}

/** Every held copy of a linked machine's threads, stale (its records were not heard here, or it is away). */
export function staleMachineThreads(client: QueryClient, machine: string): void {
  mark(machineKey(machine));
  // The mark covers what was missed before it, and that machine's numbers may start lower (its data put back from a backup).
  for (const threadId of missed.keys()) if (machineOf(threadId) === machine) missed.delete(threadId);
  void client.invalidateQueries({ queryKey: inboxKeys.threads(), refetchType: 'none', predicate: (query) => typeof query.queryKey[2] === 'string' && machineOf(query.queryKey[2]) === machine });
}

/** Tests: no read out, nothing missed, no stale mark (all module-level, so one test file's would reach the next). */
export function resetThreadReadsForTests(): void {
  readsOut.clear();
  missed.clear();
  markedAt.clear();
  marks = 0;
  floor = 0;
}

export function dropThread(client: QueryClient, threadId: string): void {
  client.removeQueries({ queryKey: inboxKeys.thread(threadId), exact: true });
}

export function pruneThreads(client: QueryClient, keep: (threadId: string) => boolean): void {
  for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.threads() })) {
    const threadId = query.queryKey[2];
    if (typeof threadId === 'string' && !keep(threadId) && query.getObserversCount() === 0) client.removeQueries({ queryKey: query.queryKey, exact: true });
  }
}

function trimThreads(client: QueryClient): void {
  const idle = client
    .getQueryCache()
    .findAll({ queryKey: inboxKeys.threads() })
    .filter((query) => query.getObserversCount() === 0)
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const query of idle.slice(THREAD_KEEP)) client.removeQueries({ queryKey: query.queryKey, exact: true });
}

/**
 * `onScreen`: the caller already shows this thread (another pane did, or this pane before it stopped being the active
 * one), so what the cache holds stays drawn; only an opening waits for a fresh read instead of drawing an old copy.
 */
export function useHeldThread(threadId: string | null, onScreen = false): HeldThread | null {
  const client = useQueryClient();
  const { data } = useQuery<HeldThread>({ queryKey: inboxKeys.thread(threadId ?? ''), queryFn: skipToken, notifyOnChangeProps: ['data'] });
  const unshowable = () => (threadId && data && !onScreen && !showableThread(client, threadId) ? data : null);
  const [opened, setOpened] = useState(() => ({ threadId, hidden: unshowable() }));
  let hidden = opened.hidden;
  if (opened.threadId !== threadId) {
    hidden = unshowable();
    setOpened({ threadId, hidden });
  }
  return threadId && data && data !== hidden ? data : null;
}
