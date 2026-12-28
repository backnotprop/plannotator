import type { QueryClient } from '@tanstack/react-query';
import { machineOf } from '../../inboxUrl';
import { isPhone } from '../../phone';
import { forgetThreadMessages } from '../../threadUpdates';
import type { HeldThread } from '../apply/record';
import { THREAD_KEEP, THREAD_KEEP_BYTES, THREAD_KEEP_BYTES_LOW, THREAD_KEEP_BYTES_PHONE, THREAD_KEEP_LOW, THREAD_KEEP_MS } from '../client';
import { inboxKeys } from '../keys';

/** What dropped copies left for their next read to start from (threadUpdates.ts): it takes memory as they did. */
const bases = new WeakMap<QueryClient, Map<string, { bytes: number; at: number }>>();
const basesOf = (client: QueryClient) => bases.get(client) ?? bases.set(client, new Map()).get(client)!;

/** `threadId` has a copy again, which counts by itself. */
export const copyIsHeld = (client: QueryClient, threadId: string): void => void basesOf(client).delete(threadId);

/** `reads`: the next read may still ask only for what changed since this copy. */
export function dropThread(client: QueryClient, threadId: string, reads = false): void {
  const state = client.getQueryState<HeldThread>(inboxKeys.thread(threadId));
  if (!reads) {
    forgetThreadMessages(threadId);
    basesOf(client).delete(threadId);
  } else if (state?.data) basesOf(client).set(threadId, { bytes: threadBytes(state.data), at: state.dataUpdatedAt });
  client.removeQueries({ queryKey: inboxKeys.thread(threadId), exact: true });
}

export function pruneThreads(client: QueryClient, keep: (threadId: string) => boolean): void {
  for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.threads() })) {
    const threadId = query.queryKey[2];
    if (typeof threadId === 'string' && !keep(threadId) && query.getObserversCount() === 0) dropThread(client, threadId);
  }
}

/** A copy marked stale that nothing shows is let go: whoever opens the thread next reads it, for what changed since. */
export function dropUnshown(client: QueryClient, threadId: string): void {
  const query = client.getQueryCache().find({ queryKey: inboxKeys.thread(threadId), exact: true });
  if (query && query.getObserversCount() === 0) dropThread(client, threadId, true);
}
export function dropAllUnshown(client: QueryClient, machine?: string, but?: ReadonlySet<string>): void {
  for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.threads() })) {
    const threadId = query.queryKey[2];
    if (typeof threadId === 'string' && (machine === undefined || machineOf(threadId) === machine) && !but?.has(threadId)) dropUnshown(client, threadId);
  }
}

const weights = new WeakMap<object, number>();
/** About what a held thread takes in memory: its words, and each message's own fields. */
export function threadBytes(held: HeldThread): number {
  const { messages } = held.thread;
  let bytes = weights.get(messages);
  if (bytes === undefined) {
    bytes = messages.reduce((sum, m) => sum + m.body.length + MESSAGE_BYTES + ((m.questions?.length ?? 0) + (m.attachments?.length ?? 0) + (m.inline_images?.length ?? 0)) * PART_BYTES, 0);
    weights.set(messages, bytes);
  }
  return bytes;
}
const MESSAGE_BYTES = 1_500;
const PART_BYTES = 800;

/** Chromium alone says how full the page's memory is. */
function memoryLow(): boolean {
  const memory = (globalThis.performance as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } } | undefined)?.memory;
  return !!memory && memory.usedJSHeapSize > memory.jsHeapSizeLimit * 0.6;
}

/** The least recently read go first; a thread on screen never does, and one too big to keep goes alone. */
export function trimThreads(client: QueryClient, low = memoryLow(), now = Date.now()): void {
  const keep = low ? THREAD_KEEP_LOW : THREAD_KEEP;
  const most = low ? THREAD_KEEP_BYTES_LOW : isPhone() ? THREAD_KEEP_BYTES_PHONE : THREAD_KEEP_BYTES;
  const idle = client
    .getQueryCache()
    .findAll({ queryKey: inboxKeys.threads() })
    .filter((query) => query.getObserversCount() === 0)
    .map(({ queryKey, state }) => ({ threadId: queryKey[2] as string, at: state.dataUpdatedAt, bytes: state.data ? threadBytes(state.data as HeldThread) : 0 }))
    .concat([...basesOf(client)].map(([threadId, base]) => ({ threadId, ...base })))
    .sort((a, b) => b.at - a.at);
  let kept = 0;
  let left = most;
  for (const { threadId, at, bytes } of idle) {
    if (bytes <= most && now - at <= THREAD_KEEP_MS) {
      kept += 1;
      left -= bytes;
      if (kept <= keep && left >= 0) continue;
    }
    dropThread(client, threadId);
  }
}
