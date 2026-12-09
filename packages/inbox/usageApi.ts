/**
 * The window's side of the anonymous usage totals (packages/server/inbox-usage.ts).
 *
 *  - `readUsage` / `saveUsage`: Settings → About → Privacy's switch and "See what's sent".
 *  - `countUsage(fact)`: a counter only the window sees (Grid opened, an artifact
 *    opened, a draft thrown away, a list filter used, the list view shown, the buttons and menu items used:
 *    usageMarks.ts, routeUsage.ts). Added up in memory and sent as small batches (at most USAGE_MAX_BATCH_KEYS
 *    facts a post) a few seconds later (or when the page hides), fire and forget: never awaited, never retried,
 *    never an error a person sees. Nothing is counted or sent once the window knows usage is off (`counting`).
 */
import { USAGE_MAX_BATCH_KEYS, type UsageWindowFact } from '@plannotator/core/usage-metrics';
import { get, post } from './api';
import { inboxUrl } from './inboxUrl';
import { forgetUsedToday, installUsageMarks } from './usageMarks';

/** The facts a window may count: core's one list (the server accepts exactly these). */
export type { UsageWindowFact };

/** One report: its day and its body. */
export interface UsageShownReport {
  day: string;
  report: Record<string, unknown>;
}

export interface UsageState {
  /** The Settings switch (config.json `usageMetrics`). */
  on: boolean;
  /** Why nothing is sent ("setting", "DO_NOT_TRACK", "NO_ANON_PING", "CI", "dev"), or null. */
  off: string | null;
}

/** "See what's sent": the state with its reports. */
export interface UsageShown extends UsageState {
  /** The reports waiting to be sent, built by the sender's own code, as they would be sent now (none when off). */
  next: UsageShownReport[];
  /** The last report sent for each group (its body, parsed). */
  last: UsageShownReport[];
}

/**
 * Whether this Inbox counts usage at all (the Settings switch, DO_NOT_TRACK, NO_ANON_PING, CI, a dev build); null until
 * known. Learned with the page's first batch (one GET, never one a press), and again each time Settings reads or
 * changes the switch. Off: the window counts and posts nothing.
 */
let counting: boolean | null = null;
let learning: Promise<boolean | null> | null = null;
function learn<T extends UsageState>(state: T): T {
  const was = counting;
  counting = state?.off === null;
  if (!counting) dropCounts();
  // Off, then on (the Settings switch): what was used while off counted nothing, so it counts at its next use today.
  else if (was === false) forgetUsedToday();
  return state;
}

/** The switch and why it is off: cheap, nothing is worked out. */
export const readUsage = (): Promise<UsageState> => get<UsageState>(inboxUrl('/usage')).then(learn);
/** The reports, worked out on the Inbox only now ("See what's sent" was pressed). */
export const readUsageShown = (): Promise<UsageShown> => get<UsageShown>(inboxUrl('/usage', 'show=1')).then(learn);
export const saveUsage = (on: boolean): Promise<UsageState> => post<UsageState>(inboxUrl('/usage'), { on }).then(learn);

const BATCH_MS = 5_000;
let batch: Record<string, number> = {};
let timer: ReturnType<typeof setTimeout> | null = null;

function dropCounts(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (laterTimer) clearTimeout(laterTimer);
  laterTimer = null;
  batch = {};
}

function send(): void {
  const entries = Object.entries(batch);
  dropCounts();
  if (entries.length === 0 || counting === false) return;
  if (counting === null) {
    // A page closing goes now (keepalive; the server counts nothing when off); otherwise ask once, then send if on.
    const hiding = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!hiding) {
      learning ??= readUsage().then(
        () => counting,
        () => null,
      );
      void learning.then((on) => {
        learning = null;
        if (on === true) postCounts(entries);
      });
      return;
    }
  }
  postCounts(entries);
}

function postCounts(entries: [string, number][]): void {
  // The server reads at most USAGE_MAX_BATCH_KEYS keys of one batch: more go in further posts, never dropped.
  for (let at = 0; at < entries.length; at += USAGE_MAX_BATCH_KEYS) {
    try {
      // keepalive: still sent if the page is closing. The answer (204) is never read.
      void post(inboxUrl('/usage/count'), { counts: Object.fromEntries(entries.slice(at, at + USAGE_MAX_BATCH_KEYS)) }, { keepalive: true }).catch(() => {});
    } catch {
      // A count is never worth an error.
    }
  }
}

/**
 * Tests only: drop the counts waiting to go, and their timer. A test that counts (a list filter written) would
 * otherwise send its batch five seconds later, into whatever fake `fetch` another test file has put in by then.
 */
export function resetUsageCountsForTests(known: boolean | null = true): void {
  dropCounts();
  counting = known;
  learning = null;
}

/** How long a count that is in no hurry waits for company before it goes by itself. */
const LATER_MS = 10 * 60_000;
let laterTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Count one use of a fact only the window sees. Cheap: an in-memory add; the batch goes a few seconds later.
 * `later` is for a count the page makes by itself as it loads (the list view it has chosen): it asks for no request
 * of its own, and goes with the next batch, when the page hides, or after ten minutes, whichever is first. So a
 * page's first seconds carry no usage request.
 */
export function countUsage(fact: UsageWindowFact, when: 'soon' | 'later' = 'soon'): void {
  try {
    if (counting === false) return;
    batch[fact] = (batch[fact] ?? 0) + 1;
    if (when === 'later') {
      if (!timer && !laterTimer) {
        laterTimer = setTimeout(() => {
          laterTimer = null;
          send();
        }, LATER_MS);
      }
      return;
    }
    if (!timer) timer = setTimeout(send, BATCH_MS);
  } catch {
    // Never.
  }
}

if (typeof document !== 'undefined') {
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') send();
    });
    // Which buttons and menu items this window used today, once each, in no hurry (usageMarks.ts).
    // A new UTC day sends what waits first, so yesterday's counts in no hurry never ride in today's batch.
    installUsageMarks(document, (fact) => countUsage(fact, 'later'), { newDay: send });
  } catch {
    // Never.
  }
}
