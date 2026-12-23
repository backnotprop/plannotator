/**
 * What started each list read, counted for the Inbox's debug log: one `list_reads` line for each minute that had one.
 * It only counts: no read starts, waits or joins another because of it.
 *
 * A caller names the cause right before it calls `refreshList` (`because`), which takes it in the same step
 * (`listAsked`; a call nobody named is `unnamed`, a gap to close). Calls that share one request
 * (listRead.ts) are all on it: the request takes what was asked when it goes out (`listReadSent`). What gathers behind
 * a timer waits in its own `owedCauses` until that timer's read starts. A request nobody asked for is `again`: the
 * reader's own second try.
 */
import type { InboxReadCause } from '../shared/inbox/debug-log';
import { debugLogOn, debugNote } from './debugLog';

export type { InboxReadCause };

export const READ_COUNT_MS = 60_000;

const named = new Set<InboxReadCause>();
const asked = new Set<InboxReadCause>();
let lists: Record<string, number> = {};
let others = { launched: 0, steps: 0 };
let timer: ReturnType<typeof setTimeout> | null = null;

export function because(...causes: InboxReadCause[]): void {
  for (const cause of causes) named.add(cause);
}

export function owedCauses() {
  const owed = new Set<InboxReadCause>();
  return {
    add: (cause: InboxReadCause): void => void owed.add(cause),
    drop: (cause: InboxReadCause): void => void owed.delete(cause),
    /** Their read starts now. */
    due: (): void => {
      because(...owed);
      owed.clear();
    },
  };
}
/** The stream's frames that share App's one trailing read. */
export const eventCauses = owedCauses();
/** The records that share one pause, and the looks that join it. */
export const recordCauses = owedCauses();

function write(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (typeof window !== 'undefined') window.removeEventListener('pagehide', write, true);
  const n = Object.values(lists).reduce((sum, count) => sum + count, 0);
  debugNote('list_reads', { n, lists, launched: others.launched || undefined, steps: others.steps || undefined });
  lists = {};
  others = { launched: 0, steps: 0 };
}

function counted(): void {
  if (timer) return;
  timer = setTimeout(write, READ_COUNT_MS);
  // Capture: before the log's own `pagehide` listener, which saves what was noted.
  if (typeof window !== 'undefined') window.addEventListener('pagehide', write, true);
}

export function listAsked(): void {
  if (named.size === 0) asked.add('unnamed');
  for (const cause of named) asked.add(cause);
  named.clear();
}

/** Takes the request just sent, so the page's first one counts too: sending it is what starts the log. */
export function listReadSent<T>(read: T): T {
  const key = [...asked].sort().join('+') || 'again';
  asked.clear();
  if (debugLogOn()) {
    lists[key] = (lists[key] ?? 0) + 1;
    counted();
  }
  return read;
}

/** Reads the live sessions' frame (`onDeliveries`) started besides the list: launched threads, steps lists. */
export function noteDeliveriesReads(what: 'launched' | 'steps', n = 1): void {
  if (n === 0 || !debugLogOn()) return;
  others[what] += n;
  counted();
}
