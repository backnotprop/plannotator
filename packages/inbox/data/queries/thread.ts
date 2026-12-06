import { useState } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { inboxApi, type ThreadModel } from '../../api';
import { reconcileRead, type HeldThread } from '../apply/record';
import { THREAD_KEEP, THREAD_KEEP_MS } from '../client';
import { inboxKeys } from '../keys';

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

export function putThread(client: QueryClient, threadId: string, read: ThreadModel): HeldThread {
  const held = reconcileRead(heldThread(client, threadId), read);
  client.setQueryData<HeldThread>(inboxKeys.thread(threadId), held);
  trimThreads(client);
  if (read.cursor < (missed.get(threadId) ?? 0)) staleThread(client, threadId);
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
  void client.invalidateQueries({ queryKey: inboxKeys.thread(threadId), exact: true, refetchType: 'none' });
}

export function staleThreads(client: QueryClient, which?: (threadId: string) => boolean): void {
  void client.invalidateQueries({ queryKey: inboxKeys.threads(), refetchType: 'none', ...(which ? { predicate: (query) => typeof query.queryKey[2] === 'string' && which(query.queryKey[2]) } : {}) });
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
