import { useEffect, useState } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { afterPaint } from '../../afterPaint';
import { inboxApi, type ThreadModel } from '../../api';
import { reconcileRead, type HeldThread } from '../apply/record';
import { THREAD_KEEP_MS } from '../client';
import { heardAll, machineAsleep, noteThreadRead, writeTurn } from '../heard';
import { inboxKeys } from '../keys';
import type { ThreadReadOptions } from '../../threadUpdates';
import { listGroups } from '../../held';
import { heldList } from './list';
import { copyIsHeld, dropAllUnshown, dropUnshown, threadBytes, trimThreads } from './threadKeep';
import { machineOf } from '../../inboxUrl';

export { pruneThreads } from './threadKeep';

/** A run line's time is trusted this long after its read. */
const RUN_TIME_MS = 60_000;
/** About 1,000 messages. */
const SLOW_DRAW_BYTES = 2_000_000;
/** A worker's run line at rest is drawn from a copy this young while its read is out: the list does not tell how it rests. */
const RUN_SHOWN_MS = 5 * 60_000;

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
/** Copies that were current as their computer went to sleep: the newest there is until it is back or says more. */
const slept = new Set<string>();

export function noteMissed(threadId: string, seq: number): void {
  slept.delete(threadId);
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

let landing: string | null = null;
/** The stale event under way is a read's own: it landed from before what the thread has missed. */
export const landsStale = (threadId: string): boolean => landing === threadId;

/**
 * `sentAt`: `readMark()` when the read was sent (a `readThread` answer carries its own); a linked machine's read sent
 * before a mark of its thread lands stale, and so does one whose sending is not known.
 */
export function putThread(client: QueryClient, threadId: string, read: ThreadModel, sentAt: number | undefined = sentMarks.get(read)): HeldThread {
  const held = reconcileRead(heldThread(client, threadId), read);
  client.setQueryData<HeldThread>(inboxKeys.thread(threadId), held);
  copyIsHeld(client, threadId);
  trimThreads(client);
  noteThreadRead(threadId, sentTurns.get(read) ?? -1);
  const unknown = sentAt === undefined && machineOf(threadId) !== null;
  if (read.cursor < (missed.get(threadId) ?? 0) || unknown || (sentAt !== undefined && markedSince(threadId, sentAt))) {
    landing = threadId;
    markThread(client, threadId);
    landing = null;
  }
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
 * A launched thread's run line moves with no record, so a held one is as old as the last read. The list's row says only
 * that the agent starts, clones or works; stopped, failed, missing and waiting read there as at rest. So the copy is
 * drawn only when both say the same of those words.
 */
function runAsListed(client: QueryClient, threadId: string, run: NonNullable<HeldThread['run']> | null): boolean {
  const listed = listedRun(client, threadId);
  return !!listed && listed === run?.state;
}

function listedRun(client: QueryClient, threadId: string) {
  const list = heldList(client);
  return (list && listGroups(list).flatMap((group) => group.threads).find((r) => r.thread_id === threadId)?.run) ?? null;
}

const LISTED_RUNS: readonly unknown[] = ['starting', 'cloning', 'working'];

/** The held copy when it is current (data/heard.ts), whole and in its limits. `asleep`: also one its sleeping computer left current, in part if that is all there is. */
export function currentThread(client: QueryClient, threadId: string, now: number = Date.now(), asleep = true): HeldThread | null {
  const state = client.getQueryState<HeldThread>(inboxKeys.thread(threadId));
  if (!state?.data || now - state.dataUpdatedAt > THREAD_KEEP_MS) return null;
  const owner = machineOf(threadId);
  const sleeping = asleep && machineAsleep(owner);
  if (state.isInvalidated && !(sleeping && slept.has(threadId))) return null;
  if (state.data.thread.message_window && !sleeping) return null;
  if (!heardAll(owner, state.data.cursor, owner ? 0 : heldList(client)?.cursor, threadId, asleep)) return null;
  return state.data;
}

/** The copy an opening thread draws at once, or null: a current one whose run line is so now. */
export function showableThread(client: QueryClient, threadId: string, now: number = Date.now()): HeldThread | null {
  const held = currentThread(client, threadId, now, false);
  return held && (held.run === undefined || runAsListed(client, threadId, held.run)) ? held : null;
}

/** A linked machine is back: its copies are unchecked, and marked anew, so a view that read in vain while it slept reads again. */
export function staleMachineBack(client: QueryClient, machine: string): void {
  for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.threads() })) {
    if (query.state.isInvalidated && machineOf(query.queryKey[2] as string) === machine) query.setState({ isInvalidated: false });
  }
  staleMachineThreads(client, machine);
}

/** The held copies of a linked machine's threads that are current. */
export function currentOfMachine(client: QueryClient, machine: string): Set<string> {
  const ids = client.getQueryCache().findAll({ queryKey: inboxKeys.threads() }).map((query) => query.queryKey[2] as string);
  return new Set(ids.filter((id) => machineOf(id) === machine && currentThread(client, id) !== null));
}

export function isThreadStale(client: QueryClient, threadId: string): boolean {
  return client.getQueryState(inboxKeys.thread(threadId))?.isInvalidated ?? true;
}

export function staleThread(client: QueryClient, threadId: string): void {
  dropUnshown(client, threadId);
  slept.delete(threadId);
  markThread(client, threadId);
}

function markThread(client: QueryClient, threadId: string): void {
  if (machineOf(threadId)) {
    forgetOnRemove(client);
    mark(threadId);
  }
  void client.invalidateQueries({ queryKey: inboxKeys.thread(threadId), exact: true, refetchType: 'none' });
}

export function staleThreads(client: QueryClient): void {
  dropAllUnshown(client);
  slept.clear();
  mark(ALL);
  void client.invalidateQueries({ queryKey: inboxKeys.threads(), refetchType: 'none' });
}

/**
 * Every held copy of a linked machine's threads, stale (its records were not heard here, or it is away). As it goes to
 * sleep, `left` names the ones that were current: they are read again too, and stay the newest there is until it is back.
 */
export function staleMachineThreads(client: QueryClient, machine: string, left?: ReadonlySet<string>): void {
  dropAllUnshown(client, machine, left);
  for (const id of slept) if (machineOf(id) === machine) slept.delete(id);
  for (const id of left ?? []) slept.add(id);
  mark(machineKey(machine));
  void client.invalidateQueries({ queryKey: inboxKeys.threads(), refetchType: 'none', predicate: (query) => typeof query.queryKey[2] === 'string' && machineOf(query.queryKey[2]) === machine });
}

/** Tests: no read out, nothing missed, no stale mark (all module-level, so one test file's would reach the next). */
export function resetThreadReadsForTests(): void {
  readsOut.clear();
  missed.clear();
  slept.clear();
  markedAt.clear();
  marks = 0;
  floor = 0;
}

/**
 * `onScreen`: the caller already shows this thread (another pane did, or this pane before it stopped being the active
 * one), so what the cache holds stays drawn; only an opening waits for a fresh read instead of drawing an old copy.
 */
export function useHeldThread(threadId: string | null, onScreen = false): HeldThread | null {
  return useCopy(threadId, onScreen, showableThread);
}

/**
 * For a view outside the panes that reads the thread itself (Decide, a worker beside the coordinator): a copy that is
 * not current is not drawn. `run`: the view shows the run line, so one the list contradicts is not drawn, and
 * one at rest in both only just after its read or while another view shows it. While its computer sleeps it is drawn
 * with no working line: nobody knows whether the agent still works.
 */
export function useCurrentThread(threadId: string | null, run = false): HeldThread | null {
  const client = useQueryClient();
  const shown = () => threadId !== null && !!client.getQueryCache().find({ queryKey: inboxKeys.thread(threadId), exact: true })?.getObserversCount() && currentThread(client, threadId) !== null;
  const draws = (_: QueryClient, id: string) => {
    const held = currentThread(client, id);
    if (!held || !run || showableThread(client, id)) return held;
    const works = LISTED_RUNS.includes(held.run?.state);
    if (machineAsleep(machineOf(id))) return works ? { ...held, run: null } : held;
    return !works && listedRun(client, id) === null && (shown() || Date.now() - client.getQueryState(inboxKeys.thread(id))!.dataUpdatedAt <= RUN_SHOWN_MS) ? held : null;
  };
  return useCopy(threadId, run ? false : shown, draws);
}

function useCopy(threadId: string | null, onScreen: boolean | (() => boolean), draws: (client: QueryClient, threadId: string) => HeldThread | null): HeldThread | null {
  const client = useQueryClient();
  const opening = () => {
    const state = threadId ? client.getQueryState<HeldThread>(inboxKeys.thread(threadId)) : undefined;
    const held = state?.data ?? null;
    const at = state?.dataUpdatedAt ?? 0;
    const fresh = held && !(typeof onScreen === 'function' ? onScreen() : onScreen);
    const drawn = fresh ? draws(client, threadId!) : null;
    const run = drawn?.run;
    // A kept copy's run line is drawn without its times: the turn may be a newer one, and the open's read brings them.
    const as = drawn && run && (run.since || run.silent) && Date.now() - at > RUN_TIME_MS ? { ...drawn, run: { ...run, since: null, silent: undefined, silent_since: undefined } } : drawn;
    return {
      threadId,
      hidden: fresh && !drawn ? { of: held, at } : null,
      // A big copy takes long to draw: the press shows first, the copy in the next frame.
      after: fresh && threadBytes(held) > SLOW_DRAW_BYTES ? held : null,
      altered: fresh && as && as !== held ? { of: held, at, as } : null,
    };
  };
  const [opened, setOpened] = useState(opening);
  let now = opened;
  if (opened.threadId !== threadId) {
    now = opening();
    setOpened(now);
  }
  const { after, hidden, altered } = now;
  useEffect(() => (after ? afterPaint(() => setOpened((was) => (was.after === after ? { ...was, after: null } : was))) : undefined), [after]);
  // A read that brings the very same thread changes no `data`: only its time says the copy is current again.
  const { data, dataUpdatedAt } = useQuery<HeldThread>({ queryKey: inboxKeys.thread(threadId ?? ''), queryFn: skipToken, notifyOnChangeProps: altered || hidden ? ['data', 'dataUpdatedAt'] : ['data'] });
  const asOpened = (copy: { of: HeldThread; at: number } | null) => !!copy && data === copy.of && dataUpdatedAt === copy.at;
  if (!threadId || !data || asOpened(hidden) || data === after) return null;
  return altered && asOpened(altered) ? altered.as : data;
}
