import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decisionQueueItem, type InboxDecision, type InboxDecisionsModel, type InboxListRow } from '@plannotator/core/inbox-types';
import { get } from '../api';
import { inboxUrl, rememberDecisionMachines } from '../inboxUrl';
import { useCoordinators } from '../coordinator/coordinatorStore';
import { keepSame } from '../listSame';
import { useShownInbox } from '../inboxes/useInboxes';
import { coordinatorHolds } from '../../shared/inbox/coordinator-holds';
import { DECISIONS_RETRY_MS, DECISIONS_RETRY_MOST_MS, decideKeyOf } from './model';

type QueueItem = ReturnType<typeof decisionQueueItem>;
const queuePath = (summary = false) => inboxUrl('/decisions', 'machines=1&queue=1' + (summary ? '&summary=1' : ''));

/** What the queue's answer turns on: each asking row's key (model.ts `decideKeyOf`), never its progress. The list covers
 * both machines and includes held workers. */
export function decisionRowsKey(rows: ReadonlyMap<string, InboxListRow>): string {
  const keys: string[] = [];
  for (const row of rows.values()) {
    const key = decideKeyOf(row);
    if (key) keys.push([row.thread_id, key, row.snoozed?.until].join('/'));
  }
  return keys.sort().join('\n');
}

export function useDecisionQueue(on: boolean, opened: boolean, rows: ReadonlyMap<string, InboxListRow>, openQueue: (thread: string, opener?: HTMLElement) => void, /** Moves as a linked computer comes back: what it answered while away was its last. */ back = 0) {
  const { live } = useCoordinators();
  // A pass-up can change without a new message.
  const membership = useMemo(() => {
    const { held, passed } = coordinatorHolds(live);
    return [...held, '', ...passed].join('\n');
  }, [live]);
  const changes = useMemo(() => on ? decisionRowsKey(rows) : '', [on, rows]);
  const inbox = useShownInbox()?.id;
  const readFor = useRef(inbox);
  // The index also drives notices. Hold the actual card bodies only during a sitting.
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [behind, setBehind] = useState(false);
  const [cards, setCards] = useState<InboxDecision[] | null>(null);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!on) return false;
    const request = ++generation.current;
    try {
      const full = opened ? await get<InboxDecisionsModel>(queuePath()).then(rememberDecisionMachines) : null;
      const answer = full ?? await get<{ decisions: QueueItem[]; behind?: boolean }>(queuePath(true));
      const index = full ? full.decisions.map(decisionQueueItem) : answer.decisions as QueueItem[];
      if (request === generation.current) {
        setFailed(false);
        setItems(old => keepSame(old, index));
        setBehind(answer.behind === true);
        setCards(old => keepSame(old, full?.decisions ?? null));
      }
      return answer.behind !== true;
    } catch {
      if (request === generation.current) setFailed(true);
      return false;
    }
  }, [on, opened]);
  useEffect(() => {
    if (!opened) setCards(null);
    if (readFor.current !== inbox) setItems(null);
    readFor.current = inbox;
    if (!on) {
      setItems(null);
      return;
    }
    let retry: ReturnType<typeof setTimeout>;
    let active = true;
    let wait = DECISIONS_RETRY_MS;
    const load = async () => {
      if ((await refresh()) || !active) return;
      retry = setTimeout(load, wait);
      wait = Math.min(wait * 2, DECISIONS_RETRY_MOST_MS);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(retry);
      generation.current++;
    };
  }, [on, opened, changes, membership, back, refresh, inbox]);
  const decisionQueue = useMemo(() => !on || !items ? undefined : {
    items,
    count: items.length,
    behind,
    open(opener?: HTMLElement) {
      if (items.length) openQueue(items[0]!.thread.id, opener);
    },
  }, [on, items, behind, openQueue]);
  return { decisionQueue, cards, refresh, failed };
}
