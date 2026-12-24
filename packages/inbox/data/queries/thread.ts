import { useEffect, useState } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { afterPaint } from '../../afterPaint';
import { inboxApi, type ThreadModel } from '../../api';
import { reconcileRead, type HeldThread } from '../apply/record';
import { THREAD_KEEP, THREAD_KEEP_BYTES, THREAD_KEEP_BYTES_LOW, THREAD_KEEP_BYTES_PHONE, THREAD_KEEP_LOW, THREAD_KEEP_MS } from '../client';
import { heardAll, noteThreadRead, writeTurn } from '../heard';
import { inboxKeys } from '../keys';
import { forgetThreadMessages, type ThreadReadOptions } from '../../threadUpdates';
import { listGroups } from '../../held';
import { isPhone } from '../../phone';
import { heldList } from './list';
import { machineOf } from '../../inboxUrl';

/** A run line's time is trusted this long after its read. */
const RUN_TIME_MS = 60_000;

const readsOut = new Map<string, number>();
/** Each answer `readThread` gave, with `readMark()` as it was sent: `putThread` checks it whoever stores the answer. */
const sentMarks = new WeakMap<ThreadModel, number>();
const sentTurns = new WeakMap<ThreadModel, number>();

export function readThread(threadId: string, timeoutMs: number, signal?: AbortSignal, options?: ThreadReadOptions): Promise<ThreadModel> {
  readsOut.set(threadId, (readsOut.get(threadId) ?? 0) + 1);
  const sentAt = readMark();
  const turn = writeTurn();
  return inboxApi.thread(threadId, timeoutMs, signal, options).then((model) => (sentMarks.set(model, sentAt), sentTurns.set(model, turn), model)).finally(() => {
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
  noteThreadRead(threadId, sentTurns.get(read) ?? -1);
  const unknown = sentAt === undefined && machineOf(threadId) !== null;
  if (read.cursor < (missed.get(threadId) ?? 0) || unknown || (sentAt !== undefined && markedSince(threadId, sentAt))) staleThread(client, threadId);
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

/**
 * A launched thread's run line moves with no record, so a held one is as old as the last read. The list's row says
 * what the agent does now: the copy is drawn when both say it rests, or both say the same word.
 */
function runAsListed(client: QueryClient, threadId: string, run: NonNullable<HeldThread['run']> | null): boolean {
  const list = heldList(client);
  const row = list && listGroups(list).flatMap((group) => group.threads).find((r) => r.thread_id === threadId);
  return !!row && (row.run ?? null) === (run?.state ?? null);
}

/** The copy to draw at once, or null: only one that is current (data/heard.ts) and in its limits. */
export function showableThread(client: QueryClient, threadId: string, now: number = Date.now()): HeldThread | null {
  const state = client.getQueryState<HeldThread>(inboxKeys.thread(threadId));
  if (!state?.data || state.isInvalidated || now - state.dataUpdatedAt > THREAD_KEEP_MS) return null;
  if (state.data.thread.message_window) return null;
  const owner = machineOf(threadId);
  if (!heardAll(owner, state.data.cursor, owner ? 0 : heldList(client)?.cursor, threadId)) return null;
  if (state.data.run !== undefined && !runAsListed(client, threadId, state.data.run)) return null;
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

/** Every held copy of a linked machine's threads, stale (its records were not heard here, or it is away). */
export function staleMachineThreads(client: QueryClient, machine: string): void {
  mark(machineKey(machine));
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

/** `reads`: the next read may still ask only for what changed since this copy. */
export function dropThread(client: QueryClient, threadId: string, reads = false): void {
  if (!reads) forgetThreadMessages(threadId);
  client.removeQueries({ queryKey: inboxKeys.thread(threadId), exact: true });
}

export function pruneThreads(client: QueryClient, keep: (threadId: string) => boolean): void {
  for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.threads() })) {
    const threadId = query.queryKey[2];
    if (typeof threadId === 'string' && !keep(threadId) && query.getObserversCount() === 0) dropThread(client, threadId);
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
/** About 1,000 messages. */
const SLOW_DRAW_BYTES = 2_000_000;
const PART_BYTES = 800;

/** Chromium alone says how full the page's memory is. */
function memoryLow(): boolean {
  const memory = (globalThis.performance as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } } | undefined)?.memory;
  return !!memory && memory.usedJSHeapSize > memory.jsHeapSizeLimit * 0.6;
}

/** The least recently read go first; a thread on screen never does. */
export function trimThreads(client: QueryClient, low = memoryLow(), now = Date.now()): void {
  const keep = low ? THREAD_KEEP_LOW : THREAD_KEEP;
  let left = low ? THREAD_KEEP_BYTES_LOW : isPhone() ? THREAD_KEEP_BYTES_PHONE : THREAD_KEEP_BYTES;
  const idle = client
    .getQueryCache()
    .findAll({ queryKey: inboxKeys.threads() })
    .filter((query) => query.getObserversCount() === 0)
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const [i, query] of idle.entries()) {
    const held = query.state.data as HeldThread | undefined;
    left -= held ? threadBytes(held) : 0;
    if (i >= keep || left < 0 || now - query.state.dataUpdatedAt > THREAD_KEEP_MS) dropThread(client, query.queryKey[2] as string);
  }
}

/**
 * `onScreen`: the caller already shows this thread (another pane did, or this pane before it stopped being the active
 * one), so what the cache holds stays drawn; only an opening waits for a fresh read instead of drawing an old copy.
 */
export function useHeldThread(threadId: string | null, onScreen = false): HeldThread | null {
  const client = useQueryClient();
  const opening = () => {
    const state = threadId ? client.getQueryState<HeldThread>(inboxKeys.thread(threadId)) : undefined;
    const held = state?.data ?? null;
    const run = held?.run;
    return {
      threadId,
      hidden: held && !onScreen && !showableThread(client, threadId!) ? held : null,
      // A big copy takes long to draw: the press shows first, the copy in the next frame.
      after: held && !onScreen && threadBytes(held) > SLOW_DRAW_BYTES ? held : null,
      // A kept copy's run line is drawn without its time: the turn may be a newer one, and the open's read brings it.
      timeless: held && run?.since && !onScreen && Date.now() - state!.dataUpdatedAt > RUN_TIME_MS ? { of: held, at: state!.dataUpdatedAt, as: { ...held, run: { ...run, since: null } } } : null,
    };
  };
  const [opened, setOpened] = useState(opening);
  let now = opened;
  if (opened.threadId !== threadId) {
    now = opening();
    setOpened(now);
  }
  const { after } = now;
  useEffect(() => (after ? afterPaint(() => setOpened((was) => (was.after === after ? { ...was, after: null } : was))) : undefined), [after]);
  // A read that brings the very same thread changes no `data`: only its time says the line's is known again.
  const { data, dataUpdatedAt } = useQuery<HeldThread>({ queryKey: inboxKeys.thread(threadId ?? ''), queryFn: skipToken, notifyOnChangeProps: now.timeless ? ['data', 'dataUpdatedAt'] : ['data'] });
  if (!threadId || !data || data === now.hidden || data === now.after) return null;
  return now.timeless && data === now.timeless.of && dataUpdatedAt === now.timeless.at ? now.timeless.as : data;
}
