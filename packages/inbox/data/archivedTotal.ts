import { useEffect, useState } from 'react';
import { inboxApi } from '../api';

/**
 * Settings' Archived count in its nav: read while Settings is open, again whenever the store moves (`cursor`) and
 * whenever Storage's sizes change (`storeKey`: a Delete from Inbox or "Delete old archived threads" answers new sizes
 * but moves no cursor, so the count would otherwise still name the threads it just deleted).
 */
export function useArchivedTotal(onSettings: boolean, cursor: number | null, storeKey: unknown): number | null {
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    if (!onSettings) return;
    let cancelled = false;
    inboxApi
      .archived({ limit: 1 })
      .then((model) => !cancelled && setTotal(model.total))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [onSettings, cursor, storeKey]);
  return total;
}
