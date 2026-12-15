import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InboxDecision, InboxDecisionsModel, InboxListRow } from '@plannotator/core/inbox-types';
import { get } from '../api';
import { inboxUrl, rememberDecisionMachines } from '../inboxUrl';
import { useCoordinators } from '../coordinator/coordinatorStore';
import { keepSame } from '../listSame';

interface QueueItem { id: string; thread: { id: string } }
const queuePath = (summary = false) => inboxUrl('/decisions', 'machines=1&queue=1' + (summary ? '&summary=1' : ''));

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

export function useDecisionQueue(on: boolean, opened: boolean, rows: ReadonlyMap<string, InboxListRow>, openQueue: (thread: string, opener?: HTMLElement) => void) {
  const { live } = useCoordinators();
  const membership = useMemo(() => live.flatMap(c => c.managed.flatMap(t => t.released_at ? [] :
    [t.thread_id, ...(t.passed_up ?? []).map(q => q.id + '/' + q.now?.state)])).join('\n'), [live]);
  const changes = useMemo(() => on ? decisionRowsKey(rows) : '', [on, rows]);
  // The index also drives notices. Hold the actual card bodies only during a sitting.
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [cards, setCards] = useState<InboxDecision[] | null>(null);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!on) return false;
    const request = ++generation.current;
    try {
      const full = opened ? await get<InboxDecisionsModel>(queuePath()).then(rememberDecisionMachines) : null;
      const index = full ? full.decisions.map(({ id, thread }) => ({ id, thread: { id: thread.id } })) : (await get<{ decisions: QueueItem[] }>(queuePath(true))).decisions;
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
  const decisionQueue = useMemo(() => !on || !items ? undefined : {
    items,
    count: items.length,
    open(opener?: HTMLElement) {
      if (items.length) openQueue(items[0]!.thread.id, opener);
    },
  }, [on, items, openQueue]);
  return { decisionQueue, cards, refresh, failed };
}
