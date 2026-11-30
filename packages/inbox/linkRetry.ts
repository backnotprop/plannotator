/**
 * The page's one retry loop for a link that fails fast.
 *
 * A phone back from the background (a page over the tailnet) can find every
 * request failing at once (a TypeError in a few ms, nothing reaching the
 * Inbox) for half a minute or more, until its link heals. The page cannot
 * open a new connection by itself; it can only ask again. Before this the
 * list was asked again once per stream window (liveStream.ts, 25 s) or when
 * the person pulled, so a link that healed went unnoticed for a long time,
 * and nothing on screen said why.
 *
 * So a read that fails with no answer at all (`linkFailure`: a network
 * failure, or no byte within its time limit; never an Inbox answer, never an
 * abort) while the stream has missed a heartbeat, or the page shown again
 * while it has, starts the loop: the list is read again while the page is
 * visible, after 1, 2, 4, 8, 8, 8, 8 and 15 s, then every 30 s, until a read
 * lands, the page is hidden, or the stream brings a frame again (its own
 * connect reads what it missed). A stream heard within a missed heartbeat
 * proves the link works: a read that fails then is its reader's own to retry
 * (a slow thread), and starting the loop would tear down a working stream (or
 * take it from a healthy leader tab). A read that lands after a failure opens
 * the stream again at once (`reopen`) if it is still silent. Each failure also
 * tells the stream (`down`): with no frame for a missed heartbeat it says
 * "Reconnecting…" at once (liveStream.ts).
 *
 * One loop per page: a read that fails while it runs (a pull, a tap, a
 * thread's read) joins it, so taps never add timers. It reads the list only,
 * a GET: a write that failed is never sent again from here.
 */
import { MISSED_BEAT_MS, type LiveStreamTimers } from './liveStream';

/** The waits before each read again (fast for about a minute, the phone's case); the last one repeats. */
export const LINK_RETRY_MS = [1000, 2000, 4000, 8000, 8000, 8000, 8000, 15000, 30000] as const;

/** A read that got no answer at all: fetch's network failure (Safari "Load failed"), or no byte in its time (api.ts InboxReadTimeout). */
export function linkFailure(cause: unknown): boolean {
  return cause instanceof TypeError || (cause instanceof Error && cause.name === 'InboxReadTimeout');
}

export interface LinkRetryHooks {
  /** One read of the list: `true` when it landed, else why it failed. */
  read: () => Promise<unknown>;
  /** Open the live stream again now (a read landed after a failure). */
  reopen: () => void;
  /** Whether the stream brought a frame at or after `at`. */
  heardSince: (at: number) => boolean;
  /** A read failed fast: the stream says "Reconnecting…" if it is silent too. */
  down: () => void;
}

export interface LinkRetryEnv {
  isVisible: () => boolean;
  /** Where `visibilitychange` arrives; null where nothing drives it. */
  document: EventTarget | null;
  /** Whether the page listens yet (its first list landed); before that firstListRead.ts reads again. Default: yes. */
  active?: () => boolean;
  timers?: LiveStreamTimers;
}

export interface LinkRetry {
  /** A read of this page failed: a link failure while the page is visible starts the loop, or joins it. */
  failed: (cause: unknown) => void;
  running: () => boolean;
  stop: () => void;
}

const pageTimers: LiveStreamTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export function createLinkRetry(hooks: LinkRetryHooks, env: LinkRetryEnv): LinkRetry {
  const timers = env.timers ?? pageTimers;
  const active = env.active ?? (() => true);
  let stopped = false;
  let running = false;
  /** Each start's number: a read still out from an ended loop changes nothing. */
  let run = 0;
  let startedAt = 0;
  let step = 0;
  /** A link failure was seen in this run: a read that lands opens the stream again. */
  let hadFailure = false;
  let timer: unknown = null;

  const end = () => {
    running = false;
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  const start = () => {
    run += 1;
    running = true;
    startedAt = Date.now();
    step = 0;
    hadFailure = false;
  };
  const next = () => {
    if (!running || stopped) return;
    if (!env.isVisible()) return end();
    timer = timers.setTimeout(() => void attempt(), LINK_RETRY_MS[Math.min(step, LINK_RETRY_MS.length - 1)]!);
    step += 1;
  };
  const attempt = async () => {
    timer = null;
    const mine = run;
    if (!running || stopped) return;
    if (!env.isVisible() || hooks.heardSince(startedAt)) return end();
    let result: unknown;
    try {
      result = await hooks.read();
    } catch (cause) {
      result = cause;
    }
    if (mine !== run || !running || stopped) return;
    if (result === true) {
      // Reopened only while still silent: no frame since the loop started, and none within a missed beat.
      const reopen = hadFailure && !hooks.heardSince(Math.min(startedAt, Date.now() - MISSED_BEAT_MS));
      end();
      if (reopen) hooks.reopen();
      return;
    }
    // The Inbox answered (an error of its own): the link works, and asking again on this clock changes nothing.
    if (!linkFailure(result)) return end();
    hadFailure = true;
    next();
  };

  const onVisibility = () => {
    if (stopped) return;
    if (!env.isVisible()) return end();
    // Shown again: a stream heard lately means the link works; a silent one is checked with a read now.
    if (running || !active() || hooks.heardSince(Date.now() - MISSED_BEAT_MS)) return;
    start();
    void attempt();
  };
  env.document?.addEventListener('visibilitychange', onVisibility);

  return {
    failed: (cause) => {
      if (stopped || !linkFailure(cause) || !env.isVisible() || !active()) return;
      // A stream heard within a missed beat: the link works; the reader retries its own read.
      if (hooks.heardSince(Date.now() - MISSED_BEAT_MS)) return;
      hooks.down();
      if (running) {
        hadFailure = true;
        return;
      }
      start();
      hadFailure = true;
      next();
    },
    running: () => running,
    stop: () => {
      stopped = true;
      end();
      env.document?.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

/** The window's loop (app/useLinkRetry.ts sets it); null on a page without one. */
let page: LinkRetry | null = null;

export function setPageLinkRetry(loop: LinkRetry | null): void {
  page = loop;
}

/** A read of this page failed (App.tsx refreshList, panes/paneReads.ts): hands it to the window's loop. */
export function linkFailed(cause: unknown): void {
  page?.failed(cause);
}
