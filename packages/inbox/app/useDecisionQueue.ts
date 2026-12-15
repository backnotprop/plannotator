import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InboxDecision, InboxListRow } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { useCoordinators } from '../coordinator/coordinatorStore';
import { keepSame } from '../listSame';

/** A busy agent's progress mustn't cause a scan of every decision. The list covers
 * both machines and includes held workers. A pass-up can change without a new message. */
export function decisionRowsKey(rows: ReadonlyMap<string, InboxListRow>): string {
  const keys: string[] = [];
  for (const row of rows.values()) {
    const { open, picked, staged } = row.questions;
    if (open || picked || staged) keys.push([row.thread_id, row.last_at, open, picked, staged, row.snoozed?.until].join('/'));
  }
  return keys.sort().join('\n');
}

export function useDecisionQueue(on: boolean, opened: boolean, rows: ReadonlyMap<string, InboxListRow>) {
  const { live } = useCoordinators();
  const membership = useMemo(() => live.flatMap(c => c.managed.flatMap(t => t.released_at ? [] :
    [t.thread_id, ...(t.passed_up ?? []).map(q => q.id + '/' + q.now?.state)])).join('\n'), [live]);
  const changes = useMemo(() => on ? decisionRowsKey(rows) : '', [on, rows]);
  // The index also drives notices. Hold the actual card bodies only during a sitting.
  const [items, setItems] = useState<{ id: string; thread: { id: string } }[] | null>(null);
  const [cards, setCards] = useState<InboxDecision[] | null>(null);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!on) return false;
    const request = ++generation.current;
    try {
      const full = opened ? await inboxApi.decisionQueue() : null;
      const index = full ? full.decisions.map(({ id, thread }) => ({ id, thread: { id: thread.id } })) : (await inboxApi.decisionIndex()).decisions;
      if (request === generation.current) {
        setFailed(false);
        setItems(old => keepSame(old, index));
        setCards(old => keepSame(old, full?.decisions ?? null));
      }
      return true;
    } catch {
      if (request === generation.current) setFailed(true);
      return false;
    }
  }, [on, opened]);
  useEffect(() => {
    if (!opened) setCards(null);
    if (!on) {
      setItems(null);
      return;
    }
    let retry: ReturnType<typeof setTimeout>;
    let active = true;
    const load = async () => {
      if (!(await refresh()) && active) retry = setTimeout(load, 5000);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(retry);
      generation.current++;
    };
  }, [on, opened, changes, membership, refresh]);
  return { items, cards, refresh, failed };
}
