/**
 * The window's decisions read (App's `refreshDecisions`): `GET /api/inbox/decisions` with the watched threads
 * (`thread=`, `counts=1`) answers their decisions and every thread's count; an older Inbox lists every open decision in
 * the store, and the window keeps only the watched threads' (`keepWatched`). True once a read landed; false when
 * decision mode is off or the read failed, so a sitting waiting on its thread's read can go again (`useDecideSitting`).
 *
 * `fresh`: linked computers are asked now. Any other read has what they last gave, at once, so one that overlaps a fresh
 * read can bring their old cards after it or push its answer aside: once the fresh one is in, a plain read has both.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { InboxDecision } from '@plannotator/core/inbox-types';
import { keepSame } from '../listSame';
import { machineOf } from '../inboxUrl';
import { keepWatched, type DecisionWatch } from './model';

/** Read again though no key moved (a snooze ends by its own computer's clock): this computer's at once, linked ones asked now. */
export function rereadDecisions(watch: DecisionWatch, refresh: (fresh?: boolean) => Promise<boolean>): void {
  void refresh();
  if ([...watch.threads, ...watch.workers.keys()].some((id) => machineOf(id) !== null)) void refresh(true);
}

export async function readKeptDecisions(
  read: (workers: string[], threads: string[], fresh: boolean) => Promise<{ decisions: InboxDecision[]; snoozed_workers?: string[]; counts?: Record<string, number>; behind?: boolean }>,
  watch: DecisionWatch,
  setDecisions: Dispatch<SetStateAction<InboxDecision[] | null>>,
  fresh = false,
): Promise<boolean> {
  if (!watch.on) return false;
  const again = () => readKeptDecisions(read, watch, setDecisions);
  const beside = !fresh && watch.freshOut > 0;
  // Numbered: two quick switches send two reads, and the first may answer last. Its answer, asked before the second
  // thread was watched, would take that thread's cards and mark it unread again (a Decide on it back to loading).
  const order = (watch.sent = (watch.sent ?? 0) + 1);
  /** The retry a read owes goes only by a later read's success; a fresh one's, only by a fresh one's. */
  const ended = (whole: boolean) => {
    if (!whole) watch.failed = Math.max(watch.failed, order);
    else if (order < watch.failed || (!fresh && watch.freshOwed)) return;
    if (fresh) watch.freshOwed = !whole;
    watch.ended?.(whole);
  };
  try {
    const workers = [...watch.workers.keys()];
    const threads = [...new Set([...watch.threads, ...workers])];
    // A linked thread counts as read by a fresh read only.
    const was = watch.readAt;
    watch.readAt = new Map(threads.flatMap((id) => (fresh || !machineOf(id) ? [[id, watch.keyOf?.(id) ?? null] as const] : was.has(id) ? [[id, was.get(id)!] as const] : [])));
    if (fresh) watch.freshOut += 1;
    const result = await read(workers, threads, fresh).finally(() => fresh && (watch.freshOut -= 1));
    const whole = result.behind !== true;
    const passed = order < (watch.applied ?? 0);
    if (passed || workers.length !== watch.workers.size || workers.some((id) => !watch.workers.has(id))) {
      if (!fresh) return passed;
      ended(whole);
      return again();
    }
    // Threads watched since the read went out: their decisions are not in it (a later read brings them).
    const asked = new Set(threads);
    watch.applied = order;
    ended(whole);
    const kept = keepWatched(result.decisions, watch, result.snoozed_workers, result.counts, asked);
    // A read that brought nothing new keeps the decisions drawn (listSame.ts `keepSame`): nothing is drawn again.
    if (watch.on) setDecisions((current) => keepSame(current, kept));
    return beside && watch.freshOut === 0 ? again() : true;
  } catch {
    // Off on the server (another window turned it off: the next settings read says so), or the read failed.
    ended(false);
    return false;
  }
}
