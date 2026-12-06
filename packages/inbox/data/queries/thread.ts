import { useState } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { inboxApi, type ThreadModel } from '../../api';
import { reconcileRead, type HeldThread } from '../apply/record';
import { THREAD_KEEP, THREAD_KEEP_MS } from '../client';
import { inboxKeys } from '../keys';
import { machineOf } from '../../inboxUrl';

const readsOut = new Map<string, number>();

export function readThread(threadId: string, timeoutMs: number, signal?: AbortSignal): Promise<ThreadModel> {
  readsOut.set(threadId, (readsOut.get(threadId) ?? 0) + 1);
  return inboxApi.thread(threadId, timeoutMs, signal).finally(() => {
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
 */
let marks = 0;
const markedAt = new Map<string, number>();
const mark = (key: string) => void markedAt.set(key, ++marks);
const ALL = '*';
const machineKey = (machine: string) => `machine:${machine}`;

/** The order of the latest stale mark: a read takes it as it is sent. */
export const readMark = (): number => marks;

function markedSince(threadId: string, sentAt: number): boolean {
  const machine = machineOf(threadId);
  if (!machine) return false;
  return Math.max(markedAt.get(threadId) ?? 0, markedAt.get(machineKey(machine)) ?? 0, markedAt.get(ALL) ?? 0) > sentAt;
}

/** `sentAt`: `readMark()` when the read was sent; a linked machine's read sent before a mark of its thread lands stale. */
export function putThread(client: QueryClient, threadId: string, read: ThreadModel, sentAt?: number): HeldThread {
  const held = reconcileRead(heldThread(client, threadId), read);
  client.setQueryData<HeldThread>(inboxKeys.thread(threadId), held);
  trimThreads(client);
  if (read.cursor < (missed.get(threadId) ?? 0) || (sentAt !== undefined && markedSince(threadId, sentAt))) staleThread(client, threadId);
  else missed.delete(threadId);
  return heldThread(client, threadId) ?? held;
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
  if (state.data.run !== undefined) return null;
  return state.data;
}

export function isThreadStale(client: QueryClient, threadId: string): boolean {
  return client.getQueryState(inboxKeys.thread(threadId))?.isInvalidated ?? true;
}

export function staleThread(client: QueryClient, threadId: string): void {
  mark(threadId);
  void client.invalidateQueries({ queryKey: inboxKeys.thread(threadId), exact: true, refetchType: 'none' });
}

export function staleThreads(client: QueryClient): void {
  mark(ALL);
  void client.invalidateQueries({ queryKey: inboxKeys.threads(), refetchType: 'none' });
}

/** Every held copy of a linked machine's threads, stale (its records were not heard here, or it is away). */
export function staleMachineThreads(client: QueryClient, machine: string): void {
  mark(machineKey(machine));
  void client.invalidateQueries({ queryKey: inboxKeys.threads(), refetchType: 'none', predicate: (query) => typeof query.queryKey[2] === 'string' && machineOf(query.queryKey[2]) === machine });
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
