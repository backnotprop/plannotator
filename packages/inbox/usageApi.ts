/**
 * The window's side of the anonymous usage totals (packages/server/inbox-usage.ts).
 *
 *  - `readUsage` / `saveUsage`: Settings → About → Privacy's switch and "See what's sent".
 *  - `countUsage(fact)`: a counter only the window sees (Grid opened, an artifact
 *    opened, a draft thrown away, a list filter used, the list view shown). Added up in memory and sent
 *    as one small batch a few seconds later (or when the page hides), fire and
 *    forget: never awaited, never retried, never an error a person sees.
 */
import { get, post } from './api';
import { inboxUrl } from './inboxUrl';

export type UsageWindowFact =
  | 'inbox.grid.opened'
  | 'inbox.artifacts.opened'
  | 'inbox.drafts.discarded'
  | 'inbox.filters.project'
  | 'inbox.filters.agent'
  | 'inbox.filters.tag'
  | 'inbox.filters.updated'
  | 'inbox.filters.not_seen'
  | 'inbox.filters.routines'
  | 'inbox.filters.pulls'
  | 'inbox.filters.board_view'
  | 'inbox.view.grouped'
  | 'inbox.view.list'
  | 'inbox.view.agents';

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

/** The switch and why it is off: cheap, nothing is worked out. */
export const readUsage = (): Promise<UsageState> => get<UsageState>(inboxUrl('/usage'));
/** The reports, worked out on the Inbox only now ("See what's sent" was pressed). */
export const readUsageShown = (): Promise<UsageShown> => get<UsageShown>(inboxUrl('/usage', 'show=1'));
export const saveUsage = (on: boolean): Promise<UsageState> => post<UsageState>(inboxUrl('/usage'), { on });

const BATCH_MS = 5_000;
let batch: Record<string, number> = {};
let timer: ReturnType<typeof setTimeout> | null = null;

function send(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (laterTimer) clearTimeout(laterTimer);
  laterTimer = null;
  const counts = batch;
  batch = {};
  if (Object.keys(counts).length === 0) return;
  try {
    // keepalive: still sent if the page is closing. The answer (204) is never read.
    void post(inboxUrl('/usage/count'), { counts }, { keepalive: true }).catch(() => {});
  } catch {
    // A count is never worth an error.
  }
}

/**
 * Tests only: drop the counts waiting to go, and their timer. A test that counts (a list filter written) would
 * otherwise send its batch five seconds later, into whatever fake `fetch` another test file has put in by then.
 */
export function resetUsageCountsForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (laterTimer) clearTimeout(laterTimer);
  laterTimer = null;
  batch = {};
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
  } catch {
    // Never.
  }
}
