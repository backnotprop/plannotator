/**
 * The window's side of the anonymous usage totals (packages/server/inbox-usage.ts).
 *
 *  - `readUsage` / `saveUsage`: Settings → About → Privacy's switch.
 *  - `countUsage(fact)`: a counter only the window sees (Grid opened, an artifact
 *    opened, a draft thrown away, a list filter used, the list's view and order: listUsage.ts). Added up in memory and sent
 *    as one small batch a few seconds later (or when the page hides), fire and
 *    forget: never awaited, never retried, never an error a person sees.
 */
import { get, post } from './api';
import { inboxUrl } from './inboxUrl';
import { usageBatchesSent } from './usageBatches';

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
  | 'inbox.list.view_smart'
  | 'inbox.list.view_simple'
  | 'inbox.list.view_agents'
  | 'inbox.list.view_switched'
  | 'inbox.list.sort_recent'
  | 'inbox.list.sort_sent'
  | 'inbox.person.used'
  | 'inbox.earlier.opens'
  | 'inbox.earlier.row_opened'
  | 'inbox.earlier.show_pressed'
  | 'inbox.earlier.opens_looked_back';

export interface UsageState {
  /** The Settings switch (config.json `usageMetrics`). */
  on: boolean;
  /** Why nothing is sent ("setting", "managed", "DO_NOT_TRACK", "NO_ANON_PING", "CI", "dev"), or null. */
  off: string | null;
}

/** The switch and why it is off: cheap, nothing is worked out. */
export const readUsage = (): Promise<UsageState> => get<UsageState>(inboxUrl('/usage'));
export const saveUsage = (on: boolean): Promise<UsageState> => post<UsageState>(inboxUrl('/usage'), { on });

const BATCH_MS = 5_000;
let batch: Record<string, number> = {};
let timer: ReturnType<typeof setTimeout> | null = null;

function send(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const counts = batch;
  batch = {};
  // Off only in tests (usageBatches.ts): the DOM tests' own requests never include it.
  if (Object.keys(counts).length === 0 || !usageBatchesSent()) return;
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
  batch = {};
}

/** Tests only: the counts waiting to go, as the next batch would carry them. */
export function usageCountsWaitingForTests(): Record<string, number> {
  return { ...batch };
}

/** Count one use of a fact only the window sees. Cheap: an in-memory add; the batch goes a few seconds later. */
export function countUsage(fact: UsageWindowFact): void {
  try {
    batch[fact] = (batch[fact] ?? 0) + 1;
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
