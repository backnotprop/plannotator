/**
 * The window's decisions read (App's `refreshDecisions`): `GET /api/inbox/decisions` with the watched threads
 * (`thread=`, `counts=1`) answers their decisions and every thread's count; an older Inbox lists every open decision in
 * the store, and the window keeps only the watched threads' (`keepWatched`). True once a read landed; false when
 * decision mode is off or the read failed, so a sitting waiting on its thread's read can go again (`useDecideSitting`).
 */
import type { Dispatch, SetStateAction } from 'react';
import type { InboxDecision } from '@plannotator/core/inbox-types';
import { keepSame } from '../listSame';
import { keepWatched, type DecisionWatch } from './model';

export async function readKeptDecisions(
  read: (workers: string[], threads: string[]) => Promise<{ decisions: InboxDecision[]; snoozed_workers?: string[]; counts?: Record<string, number> }>,
  watch: DecisionWatch,
  setDecisions: Dispatch<SetStateAction<InboxDecision[] | null>>,
): Promise<boolean> {
  if (!watch.on) return false;
  try {
    const workers = [...watch.workers.keys()];
    const threads = [...new Set([...watch.threads, ...workers])];
    const result = await read(workers, threads);
    if (workers.length !== watch.workers.size || workers.some((id) => !watch.workers.has(id))) return false;
    // Threads watched since the read went out: their decisions are not in it (a later read brings them).
    const asked = new Set(threads);
    const kept = keepWatched(result.decisions, watch, result.snoozed_workers, result.counts, asked);
    // A read that brought nothing new keeps the decisions drawn (listSame.ts `keepSame`): nothing is drawn again.
    if (watch.on) setDecisions((current) => keepSame(current, kept));
    return true;
  } catch {
    // Off on the server (another window turned it off: the next settings read says so), or the read failed.
    return false;
  }
}
