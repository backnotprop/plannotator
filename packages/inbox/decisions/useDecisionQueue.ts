import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { decisionQueueItem, type InboxDecision, type InboxDecisionsModel, type InboxListRow } from '@plannotator/core/inbox-types';
import { get } from '../api';
import { inboxUrl, rememberDecisionMachines } from '../inboxUrl';
import { useCoordinators } from '../coordinator/coordinatorStore';
import { keepSame } from '../listSame';
import { useThreadHere } from '../inboxes/useInboxes';
import { coordinatorHolds } from '../../shared/inbox/coordinator-holds';
import { DECISIONS_RETRY_MS, DECISIONS_RETRY_MOST_MS, decideKeyOf } from './model';

type QueueItem = ReturnType<typeof decisionQueueItem>;
/** A map's rows or a plain list's. */
type Rows = { values(): Iterable<InboxListRow> };
/** Every Inbox's (`readHere` adds none to it): a notice is about any of them. The window draws the shown one's. */
const queuePath = (summary = false) => inboxUrl('/decisions', 'machines=1&queue=1' + (summary ? '&summary=1' : ''));

/** What the queue's answer turns on: each asking row's key (model.ts `decideKeyOf`), never its progress. The list covers
 * both machines and includes held workers. */
export function decisionRowsKey(rows: Rows): string {
  const keys: string[] = [];
  for (const row of rows.values()) {
    const key = decideKeyOf(row);
    if (key) keys.push([row.thread_id, key, row.snoozed?.until].join('/'));
  }
  return keys.sort().join('\n');
}

export function useDecisionQueue(on: boolean, opened: boolean, rows: Rows, openQueue: (thread: string, opener?: HTMLElement) => void, /** Moves as a linked computer comes back: what it answered while away was its last. */ back = 0) {
  const { live } = useCoordinators();
  // A pass-up can change without a new message.
  const membership = useMemo(() => {
    const { held, passed } = coordinatorHolds(live);
    return [...held, '', ...passed].join('\n');
  }, [live]);
  const changes = useMemo(() => on ? decisionRowsKey(rows) : '', [on, rows]);
  const here = useThreadHere();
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
  }, [on, opened, changes, membership, back, refresh]);
  const noticeQueue = useMemo(() => !on || !items ? undefined : { items, count: items.length, behind }, [on, items, behind]);
  const decisionQueue = useMemo(() => {
    if (!noticeQueue) return undefined;
    const shown = noticeQueue.items.filter((item) => here(item.thread.id));
    return {
      items: shown,
      count: shown.length,
      behind: noticeQueue.behind,
      open(opener?: HTMLElement) {
        if (shown.length) openQueue(shown[0]!.thread.id, opener);
      },
    };
  }, [noticeQueue, here, openQueue]);
  const shownCards = useMemo(() => cards && cards.filter((card) => here(card.thread.id)), [cards, here]);
  return { decisionQueue, /** Every Inbox's questions, for the notices and their sound. */ noticeQueue, cards: shownCards, refresh, failed };
}
