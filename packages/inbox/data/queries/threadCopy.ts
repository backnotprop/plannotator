import { useEffect, useMemo, useState } from 'react';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { afterPaint } from '../../afterPaint';
import { machineOf } from '../../inboxUrl';
import type { HeldThread } from '../apply/record';
import { useInboxQueryClient } from '../client';
import { machineAsleep } from '../heard';
import { inboxKeys } from '../keys';
import { currentThread, listedRun, showableThread } from './thread';
import { threadBytes } from './threadKeep';

/** A run line's time is trusted this long after its read. */
const RUN_TIME_MS = 60_000;
/** About 1,000 messages. */
const SLOW_DRAW_BYTES = 2_000_000;
/** A worker's run line at rest is drawn from a copy this young while its read is out: the list does not tell how it rests. */
const RUN_SHOWN_MS = 5 * 60_000;
const LISTED_RUNS: readonly unknown[] = ['starting', 'cloning', 'working'];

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
    return {
      threadId,
      hidden: fresh && !drawn ? { at } : null,
      // A big copy takes long to draw: the press shows first, the copy in the next frame.
      after: fresh && threadBytes(held) > SLOW_DRAW_BYTES ? held : null,
      // Until a read lands. No line at all, or one without its times: the turn may be a newer one.
      altered: drawn && drawn !== held ? { at, lineless: true } : run && (run.since || run.silent) && Date.now() - at > RUN_TIME_MS ? { at, lineless: false } : null,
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
  // Records change the copy meanwhile without a read (`changeThread` keeps its time): a hidden one stays hidden, and an
  // altered one is altered as it is now.
  const shown = useMemo(() => {
    if (!data?.run || altered?.at !== dataUpdatedAt) return data;
    return { ...data, run: altered.lineless ? null : { ...data.run, since: null, silent: undefined, silent_since: undefined } };
  }, [data, dataUpdatedAt, altered]);
  if (!threadId || !data || hidden?.at === dataUpdatedAt || data === after) return null;
  return shown ?? null;
}

/** When the thread's last read landed, one that brought the very same thread too; a record applied in place does not count (`changeThread`). */
export function useThreadReadAt(threadId: string): number {
  return useQuery<HeldThread>({ queryKey: inboxKeys.thread(threadId), queryFn: skipToken, notifyOnChangeProps: ['dataUpdatedAt'] }, useInboxQueryClient()).dataUpdatedAt;
}
