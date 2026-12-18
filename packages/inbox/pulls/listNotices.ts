/**
 * The notices Reviews' list shows now, by key: the board beside it (SheetPage in Reviews' pane) leaves those out, so
 * no line is said twice on one page, and says the ones only its own list has (its "everywhere" read's failures and cap).
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { PullsNotice } from './notices';

const NONE: ReadonlySet<string> = new Set();
let shown: ReadonlySet<string> = NONE;
const listeners = new Set<() => void>();

function publish(next: ReadonlySet<string>): void {
  if (next.size === shown.size && [...next].every((key) => shown.has(key))) return;
  shown = next;
  for (const listener of listeners) listener();
}

/** The list's notices, while it is drawn. */
export function useShowListNotices(notices: readonly PullsNotice[]): void {
  const keys = notices.map((n) => n.key).join('\n');
  useEffect(() => {
    publish(keys ? new Set(keys.split('\n')) : NONE);
    return () => publish(NONE);
  }, [keys]);
}

/** The keys of the notices Reviews' list shows now (none while it is not drawn). */
export function useListNoticeKeys(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
    () => NONE,
  );
}
