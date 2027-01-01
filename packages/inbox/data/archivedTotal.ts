import { useEffect, useState } from 'react';
import { inboxApi, type OutboxView } from '../api';
import type { MachinesModel } from '../machines';

/** Moves when an archived thread may have come or gone, here or on a linked computer (a write held for one is drawn at once). Null: the list is not read yet. */
export const archivedKey = (cursor: number | null, machines: MachinesModel, outbox: ReadonlyMap<string, OutboxView>): string | null =>
  cursor === null ? null : [cursor, ...machines.linked.map((m) => `${m.id}:${m.state}:${m.list_cursor ?? ''}`), ...[...outbox.values()].map((held) => `${held.key}:${held.state}`)].join('|');

/**
 * Settings' Archived count in its nav: read while Settings is open, again whenever a store moves (`key`, `archivedKey`; every linked computer's archived threads counted too) and
 * whenever Storage's sizes change (`storeKey`: a Delete from Inbox or "Delete old archived threads" answers new sizes
 * but moves no cursor, so the count would otherwise still name the threads it just deleted).
 */
export function useArchivedTotal(onSettings: boolean, key: string | null, merged: boolean, storeKey: unknown): number | null {
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    if (!onSettings) return;
    let cancelled = false;
    inboxApi
      .archived({ limit: 1, machines: merged })
      .then((model) => !cancelled && setTotal(model.total))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [onSettings, key, merged, storeKey]);
  return total;
}
