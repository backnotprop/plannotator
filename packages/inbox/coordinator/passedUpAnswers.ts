/**
 * The person's answers to passed-up questions, in the coordinator's chat. The worker's question on its own Inbox is the
 * one record: a pick is saved there as it is made (the thread's own save machinery, decisions/saves.ts), and what waits
 * for the Send is read back from there (`now.picked`, packages/server/inbox-coordinator-brought.ts). A pick is held here
 * only while its save is on its way, and after it until the record read back is at least that new.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isQuestionAnswerEmpty, type QuestionAnswer } from '@plannotator/core/question-block';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { questionParts } from '../../shared/inbox/coordinator-pass-up';
import { InboxApiError, inboxApi } from '../api';
import { useInboxQueryClient } from '../data/client';
import { keepSavedQuestions, usePickSave } from '../data/actions/picks';
import { putThread, readThread } from '../data/queries/thread';
import { createDecisionSaves } from '../decisions/saves';
import { threadOfMessage } from '../forwardThread';
import { rememberMachine } from '../inboxUrl';
import { usePageLeave } from '../pageLeave';
import { readCoordinators } from './coordinatorStore';
import { PASSED_UP_READ_MS, type PassedUpItem } from './passedUpItems';

/** A pick waiting for the Send. */
export interface PassedUpPick {
  item: PassedUpItem;
  messageId: string;
  key: string;
  /** Its question's number in its message (Q1, Q2…). */
  number: number;
  answer: QuestionAnswer;
}

export interface PassedUpAnswers {
  picks: readonly PassedUpPick[];
  sending: boolean;
  /** What the card shows picked: the pick here not read back yet, else `held` (its thread's copy). */
  answerOf: (id: string, held: InboxQuestion) => QuestionAnswer | null;
  change: (q: InboxQuestion, answer: QuestionAnswer | null) => void;
  /** Undo of a Skip: the question is open again. */
  reopen: (q: InboxQuestion) => void;
  /** A change of it is on its way: the card's own copy is the newest there is. */
  saving: (id: string) => boolean;
  /** Sends every pick, each to the agent that asked, or the one on the card `only` is. Answers how many did not go. */
  send: (only?: InboxQuestion) => Promise<number>;
}

const Context = createContext<PassedUpAnswers | null>(null);
export const PassedUpAnswersProvider = Context.Provider;
export function usePassedUpAnswersHere(): PassedUpAnswers {
  const here = useContext(Context);
  if (!here) throw new Error('A passed-up card is drawn in its coordinator’s chat.');
  return here;
}

interface Saved {
  answer: QuestionAnswer | null;
  revision: number;
  number: number;
  /** Its Skip closed it: nothing is left for the Send. */
  closed: boolean;
}

export function usePassedUpAnswers(items: readonly PassedUpItem[]): PassedUpAnswers {
  const client = useInboxQueryClient();
  const pickSave = usePickSave();
  const [pending, setPending] = useState<ReadonlyMap<string, QuestionAnswer | null>>(new Map());
  const [saved, setSaved] = useState<ReadonlyMap<string, Saved>>(new Map());
  const [sending, setSending] = useState(false);
  /** The newest revision this window saw of each question it changed, from the card's own copy or a save. */
  const known = useRef(new Map<string, number>());
  const numbers = useRef(new Map<string, number>());
  /** Undone skips on their way; a pick made meanwhile opens the question too. */
  const reopening = useRef(new Set<string>());
  /** Skips that were not saved: the Send tries them again, and says so when they still do not go. */
  const unskipped = useRef(new Set<string>());
  const cards = useRef(new Map<string, { answer: QuestionAnswer; revision: number }>());
  const live = useRef({ items, pickSave, saved });
  live.current.items = items;
  live.current.pickSave = pickSave;
  const keep = (next: ReadonlyMap<string, Saved>) => {
    live.current.saved = next;
    setSaved(next);
  };
  const [saves] = useState(() =>
    createDecisionSaves({
      // Skip closes the question at once and wakes no one, as on any card (an older Inbox keeps it picked for the Send).
      pick: (save) => live.current.pickSave.mutateAsync({ ...save, card: save.answer?.skipped ? 'skip' : reopening.current.has(`${save.messageId}/${save.key}`) ? 'reopen' : undefined }),
      known: (id) => Math.max(known.current.get(id) ?? 0, live.current.items.find((i) => i.id === id)?.now?.revision ?? 0),
      onPending: setPending,
      onSaved: (id, questions) => {
        const q = questions.find((x) => `${x.message_id}/${x.key}` === id);
        if (!q) return;
        known.current.set(id, q.revision);
        reopening.current.delete(id);
        unskipped.current.delete(id);
        keep(new Map(live.current.saved).set(id, { answer: q.answer, revision: q.revision, number: q.position + 1, closed: q.state === 'sent' }));
      },
      // Not saved: the pick stays on its card and is saved again by the Send, which says what did not go.
      onFailed: (id) => void unskipped.current.add(id),
      onChanged: () => void readCoordinators(),
    }),
  );
  usePageLeave(() => saves.leave());
  useEffect(() => () => saves.flush(), [saves]);

  const picksNow = (): PassedUpPick[] => {
    const waiting = saves.pending();
    return live.current.items.flatMap((item) => {
      const parts = item.kind === 'question' && !item.permission && (item.now?.state ?? 'waiting') === 'waiting' ? questionParts(item.id) : null;
      if (!parts) return [];
      const mine = live.current.saved.get(item.id);
      const here = mine && mine.revision > (item.now?.revision ?? 0) ? mine : null;
      const answer = waiting.has(item.id) ? waiting.get(item.id)! : here ? here.answer : (item.now?.picked?.answer ?? cards.current.get(item.id)?.answer ?? null);
      if (!answer || isQuestionAnswerEmpty(answer)) return [];
      if (waiting.has(item.id) ? answer.skipped && !unskipped.current.has(item.id) : here?.closed) return [];
      return [{ item, messageId: parts.message, key: parts.key, number: here?.number ?? item.now?.picked?.number ?? numbers.current.get(item.id) ?? 1, answer }];
    });
  };

  const send = async (card?: InboxQuestion): Promise<number> => {
    setSending(true);
    const only = card ? `${card.message_id}/${card.key}` : null;
    // An older linked computer does not say what is picked: the card's own copy does.
    if (card && only && card.state === 'picked' && card.answer) cards.current.set(only, { answer: card.answer, revision: card.revision });
    try {
      const release = await saves.forSend();
      const unsaved = saves.pending();
      try {
        const byMessage = new Map<string, PassedUpPick[]>();
        let left = 0;
        for (const pick of picksNow()) {
          if (only && pick.item.id !== only) continue;
          if (unsaved.has(pick.item.id)) left += 1;
          else byMessage.set(pick.messageId, [...(byMessage.get(pick.messageId) ?? []), pick]);
        }
        const revisionOf = (id: string) => Math.max(live.current.saved.get(id)?.revision ?? 0, cards.current.get(id)?.revision ?? 0, live.current.items.find((i) => i.id === id)?.now?.revision ?? 0);
        const results = await Promise.all(
          [...byMessage].map(async ([messageId, picks]) => {
            // Its thread may never have been read here: this names the computer it lives on.
            threadOfMessage.set(messageId, picks[0]!.item.thread_id);
            rememberMachine([messageId, picks[0]!.item.thread_id], picks[0]!.item.machine);
            const questions = picks.map((p) => ({ key: p.key, revision: revisionOf(p.item.id) }));
            try {
              const result = await inboxApi.reply(messageId, {
                // The same picks always have the same key, so a Send whose answer was lost, or pressed on two devices, lands once.
                idempotency_key: `passed-up:${messageId}:${questions.map((q) => `${q.key}@${q.revision}`).sort().join(',')}`,
                words: '',
                questions,
                with_thread: true,
              });
              if (result.thread_read) putThread(client, picks[0]!.item.thread_id, result.thread_read);
              else keepSavedQuestions(client, messageId, result.questions);
              return 0;
            } catch (cause) {
              // It may have landed with only its answer lost: the thread says.
              await readThread(picks[0]!.item.thread_id, PASSED_UP_READ_MS).then((model) => putThread(client, picks[0]!.item.thread_id, model), () => {});
              // Answered or replaced somewhere else meanwhile: that stands, and the record read below says so.
              return cause instanceof InboxApiError && (cause.code === 'question_already_sent' || cause.code === 'question_superseded') ? 0 : picks.length;
            }
          }),
        );
        await readCoordinators();
        return results.reduce((sum, n) => sum + n, left);
      } finally {
        cards.current.clear();
        release?.();
      }
    } finally {
      setSending(false);
    }
  };
  const act = useRef({ send });
  act.current.send = send;

  return useMemo(
    () => ({
      picks: picksNow(),
      sending,
      answerOf: (id, held) => {
        if (pending.has(id)) return pending.get(id)!;
        const mine = saved.get(id);
        if (mine && mine.revision > held.revision) return mine.answer;
        return held.state === 'picked' ? held.answer : null;
      },
      change: (q, answer) => {
        const id = `${q.message_id}/${q.key}`;
        known.current.set(id, Math.max(known.current.get(id) ?? 0, q.revision));
        numbers.current.set(id, q.position + 1);
        saves.change(id, answer, q.state === 'picked' ? q.answer : null, q.suggested_text);
      },
      reopen: (q) => {
        const id = `${q.message_id}/${q.key}`;
        known.current.set(id, Math.max(known.current.get(id) ?? 0, q.revision));
        reopening.current.add(id);
        saves.put(id, null);
      },
      saving: (id) => pending.has(id),
      send: (only) => act.current.send(only),
    }),
    [items, pending, saved, sending], // eslint-disable-line react-hooks/exhaustive-deps
  );
}
