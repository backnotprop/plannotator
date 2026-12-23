/**
 * What started each list read, counted for the Inbox's debug log: one `list_reads` line for each minute that had one.
 * It only counts: no read starts, waits or joins another because of it, and with the log off nothing is kept.
 *
 * A caller names the cause right before it calls `refreshList` (`because`), which takes it in the same step
 * (`noteListRead`). What gathers behind a timer waits in its own `owedCauses` until that timer's read starts, so causes
 * that joined one read are all on it. A read nobody named is `own-act`: something done in this window.
 */
import type { InboxReadCause } from '../shared/inbox/debug-log';
import { debugLogOn, debugNote } from './debugLog';

export type { InboxReadCause };

export const READ_COUNT_MS = 60_000;

const named = new Set<InboxReadCause>();
let lists: Record<string, number> = {};
let others = { launched: 0, steps: 0 };
let timer: ReturnType<typeof setTimeout> | null = null;

export function because(...causes: InboxReadCause[]): void {
  if (debugLogOn()) for (const cause of causes) named.add(cause);
}

function owedCauses() {
  const owed = new Set<InboxReadCause>();
  return {
    add: (cause: InboxReadCause): void => void (debugLogOn() && owed.add(cause)),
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

function counted(): void {
  timer ??= setTimeout(() => {
    timer = null;
    const n = Object.values(lists).reduce((sum, count) => sum + count, 0);
    debugNote('list_reads', { n, lists, launched: others.launched || undefined, steps: others.steps || undefined });
    lists = {};
    others = { launched: 0, steps: 0 };
  }, READ_COUNT_MS);
}

export function noteListRead(): void {
  if (!debugLogOn()) return;
  const key = named.size > 0 ? [...named].sort().join('+') : 'own-act';
  named.clear();
  lists[key] = (lists[key] ?? 0) + 1;
  counted();
}

/** Reads the live sessions' frame (`onDeliveries`) started besides the list: launched threads, steps lists. */
export function noteDeliveriesReads(what: 'launched' | 'steps', n = 1): void {
  if (n === 0 || !debugLogOn()) return;
  others[what] += n;
  counted();
}
