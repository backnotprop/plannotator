/**
 * Lookups the thread's draw makes for every message, built once per list instead of walked per message: a long
 * thread (thousands of messages) made each re-render quadratic. Each gives what the walk it replaces gave.
 */

import { useMemo } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { replacementIndex } from '../components/ReplacedQuestion';
import { NO_QUESTIONS, type FoldState } from './helpers';

/** The first item of `list` per key: what `list.find((x) => keyOf(x) === key)` returns. */
export function firstBy<T, K>(list: readonly T[], keyOf: (item: T) => K): ReadonlyMap<K, T> {
  const out = new Map<K, T>();
  for (const item of list) if (!out.has(keyOf(item))) out.set(keyOf(item), item);
  return out;
}

/** How many questions of the thread name each reply as the one that sent them (`sent_reply_id`): a reask note's picks. */
export function picksByReply(messages: readonly InboxMessageWire[]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const m of messages) for (const q of m.questions ?? []) if (q.sent_reply_id != null) out.set(q.sent_reply_id, (out.get(q.sent_reply_id) ?? 0) + 1);
  return out;
}

/** The fold run still hiding messages that starts at each message: what `fold.hidden.findIndex` per message gave. */
export function foldRunAt(fold: Pick<FoldState, 'hidden' | 'shown' | 'omitted'>): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  fold.hidden.forEach((ids, i) => {
    if (((fold.shown[i] ?? 0) < ids.length || (i === 0 && !!fold.omitted)) && !out.has(ids[0]!)) out.set(ids[0]!, i);
  });
  return out;
}

/** The thread pane's per-message lookups: each memo follows only the list it reads. */
export function useMessageWalks<S extends { message: InboxMessageWire }>(messages: readonly InboxMessageWire[], fresh: ReadonlySet<string>, sends: readonly S[], fold: Pick<FoldState, 'hidden' | 'shown' | 'omitted'>) {
  const index = useMemo(() => replacementIndex(messages), [messages]);
  const picks = useMemo(() => picksByReply(messages), [messages]);
  const firstFresh = useMemo(() => messages.findIndex((m) => fresh.has(m.id)), [messages, fresh]);
  const sendOf = useMemo(() => firstBy(sends, (d) => d.message), [sends]);
  return {
    picks, firstFresh, sendOf, runAt: foldRunAt(fold),
    /** Each question's replacement, the pick saved on it (undefined: none in this draw), and the questions it replaces. */
    replaced: (message: InboxMessageWire, pending: ReadonlyMap<string, QuestionAnswer | null>) => (message.questions ?? []).map((q) => {
      const key = `${message.id}/${q.key}`;
      return [index.replacementOf(q), pending.has(key) ? (pending.get(key) ?? null) : undefined, q.message_id ? index.replacedBy(q) : NO_QUESTIONS] as const;
    }),
  };
}
