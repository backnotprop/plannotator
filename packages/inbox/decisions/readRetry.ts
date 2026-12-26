/**
 * A read that fails or runs out goes again, a little later each time, and only once every try failed is the person
 * told (decision mode's thread read: one slow or failed read used to leave "Reading the question…" forever).
 */
import type { QueryClient } from '@tanstack/react-query';
import { InboxApiError } from '../api';
import { THREAD_READ_RETRY_MS } from '../app/constants';
import { isThreadStale, landsStale } from '../data/queries/thread';
import { tabShown, whenShown } from '../data/shownPoll';
import { STALE_AGAIN_MAX } from '../threadFlights';

/** What a thread pane waits between tries once it has tried a few times (panes/paneReads.ts). */
export const READ_AGAIN_MS = THREAD_READ_RETRY_MS[THREAD_READ_RETRY_MS.length - 1]!;
/** The thread is gone, or two computers claim it: no later read changes that. */
const forGood = (cause: unknown) => cause instanceof InboxApiError && (cause.code === 'thread_not_found' || cause.code === 'machine_conflict');

export interface ReadRetryTimers {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const realTimers: ReadRetryTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Runs `read` up to `tries` times; `onRead` gets the first success, `onFailed` runs once all failed. With `again` it
 * then goes on every READ_AGAIN_MS while the tab is shown: `again` says each time whether to read, to wait (a read of
 * it is out) or that it is no longer needed. Returns a stop.
 */
export function readWithRetries<T>(read: () => Promise<T>, handlers: { onRead: (value: T) => void; onFailed: () => void }, options: { tries: number; waitMs: number; again?: () => 'read' | 'wait' | 'stop'; timers?: ReadRetryTimers }): () => void {
  const timers = options.timers ?? realTimers;
  let stopped = false;
  let timer: unknown;
  let unwatch = () => {};
  const later = () => void (timer = timers.set(more, READ_AGAIN_MS));
  const more = () => {
    if (!tabShown()) return void (unwatch = whenShown(more));
    const next = options.again!();
    if (next === 'wait') later();
    if (next !== 'read') return;
    void read().then(
      (value) => {
        if (!stopped) handlers.onRead(value);
      },
      (cause) => {
        if (!stopped && !forGood(cause)) later();
      },
    );
  };
  const attempt = (n: number) => {
    void read().then(
      (value) => {
        if (!stopped) handlers.onRead(value);
      },
      (cause) => {
        if (stopped) return;
        if (n + 1 >= options.tries) {
          handlers.onFailed();
          if (options.again && !forGood(cause)) later();
        } else timer = timers.set(() => attempt(n + 1), options.waitMs * (n + 1));
      },
    );
  };
  attempt(0);
  return () => {
    stopped = true;
    unwatch();
    if (timer !== undefined) timers.clear(timer);
  };
}

/**
 * Calls `read` as the copy of `threadId` goes stale. When it is a read that lands stale, at once only STALE_AGAIN_MAX
 * times in a row (the pane's rule, threadFlights.ts), then READ_AGAIN_MS apart. Returns a stop.
 */
export function onThreadStale(client: QueryClient, threadId: string, read: () => void): () => void {
  let landed = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unwatch = () => {};
  const later = () => {
    if (!tabShown()) unwatch = whenShown(later);
    else if (isThreadStale(client, threadId)) read();
  };
  const stop = client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'invalidate') return;
    const [, kind, key] = event.query.queryKey;
    if (kind !== 'thread' || key !== threadId) return;
    landed = landsStale(threadId) ? landed + 1 : 0;
    clearTimeout(timer);
    unwatch();
    if (landed <= STALE_AGAIN_MAX) read();
    else timer = setTimeout(later, READ_AGAIN_MS);
  });
  return () => {
    stop();
    clearTimeout(timer);
    unwatch();
  };
}
