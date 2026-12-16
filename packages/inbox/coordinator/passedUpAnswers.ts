/**
 * The person's answers to passed-up questions, in the coordinator's chat. The worker's question on its own Inbox is the
 * one record: a pick is saved there as it is made (the thread's own save machinery, decisions/saves.ts), and what waits
 * for the Send is read back from there (`now.picked`, packages/server/inbox-coordinator-brought.ts). A pick is held here
 * only while its save is on its way, and after it until the record read back is at least that new.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { inboxSkipUntold } from '@plannotator/core/inbox-questions';
import { isQuestionAnswerEmpty, type QuestionAnswer } from '@plannotator/core/question-block';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { questionParts } from '../../shared/inbox/coordinator-pass-up';
import { InboxApiError, inboxApi } from '../api';
import { failedCommentWrite, watchCommentWrites } from '../commentSaves';
import { useInboxQueryClient } from '../data/client';
import { keepSavedQuestions, skipCloses, unskipAnswer, usePickSave } from '../data/actions/picks';
import { rereadThreadFiles } from '../data/queries/files';
import { heldThread, putThread, readThread } from '../data/queries/thread';
import { farMachine, heldSendLine, outboxNotApplied } from '../decisions/farThread';
import { createDecisionSaves } from '../decisions/saves';
import { threadOfMessage } from '../forwardThread';
import { rememberMachine } from '../inboxUrl';
import { usePageLeave } from '../pageLeave';
import { questionUploading } from '../questionUploads';
import { useWindowOutbox } from '../windowOutbox';
import { readCoordinators } from './coordinatorStore';
import { carriedComments, type CarriedComments } from './passedUpComments';
import { PASSED_UP_READ_MS, unanswered, type PassedUpItem } from './passedUpItems';

/** A pick waiting for the Send. */
export interface PassedUpPick {
  item: PassedUpItem;
  messageId: string;
  key: string;
  /** Its question's number in its message (Q1, Q2…). */
  number: number;
  answer: QuestionAnswer;
}

/** How many answers did not go (they stay picked, with their comments), and how many wait for a linked computer. */
export interface PassedUpSent {
  left: number;
  held: number;
  /** Nothing went: a file is still uploading into one of the cards. */
  uploading?: true;
}

export interface PassedUpAnswers {
  picks: readonly PassedUpPick[];
  sending: boolean;
  /** What the card shows picked: the pick here not read back yet, else `held` (its thread's copy). */
  answerOf: (id: string, held: InboxQuestion) => QuestionAnswer | null;
  change: (q: InboxQuestion, answer: QuestionAnswer | null) => void;
  /** Undo of a Skip on its folded line: the question is open again, with the note the skip carried. */
  reopen: (q: InboxQuestion) => void;
  /** Skipped on its card here: the card stays, for a note or its Send, until its agent is told. */
  stays: (id: string) => boolean;
  /** A change of it is on its way: the card's own copy is the newest there is. */
  saving: (id: string) => boolean;
  /** What its card says instead of where it goes: it waits for a linked computer, or never applied there. */
  lineOf: (id: string) => string | null;
  /** Its Send waits for the linked computer it lives on: nothing more to answer until that is settled. */
  sentAway: (id: string) => boolean;
  /** Whether it still counts as waiting, this window's own press first: one made here leaves the count at once, its linked computer away or not. */
  waits: (item: PassedUpItem) => boolean;
  /**
   * Sends every pick, each to the agent that asked, or the one on the card `only` is; with each go the person's
   * comments on that question (passedUpComments.ts). A card with comments and no answer sends those alone.
   */
  send: (only?: InboxQuestion) => Promise<PassedUpSent>;
}

const Context = createContext<PassedUpAnswers | null>(null);
export const PassedUpAnswersProvider = Context.Provider;
/** How many wait on the person, as this window has them; outside the chat, as the record says. */
export function usePassedUpCount(items: readonly PassedUpItem[]): number {
  const here = useContext(Context);
  return items.filter(here ? here.waits : unanswered).length;
}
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

/** A Send held for the linked computer its question lives on, by the outbox's key. */
interface HeldSend {
  outboxKey: string;
  messageId: string;
  revision: number;
  /** It never applied there: the answer is a pick again. */
  lost: boolean;
}

export function usePassedUpAnswers(items: readonly PassedUpItem[]): PassedUpAnswers {
  const client = useInboxQueryClient();
  const pickSave = usePickSave();
  const [pending, setPending] = useState<ReadonlyMap<string, QuestionAnswer | null>>(new Map());
  const [saved, setSaved] = useState<ReadonlyMap<string, Saved>>(new Map());
  const [sending, setSending] = useState(false);
  const [heldSends, setHeldSends] = useState<ReadonlyMap<string, HeldSend>>(new Map());
  /** Why a pick waits for a linked computer, or was not saved there. */
  const [notes, setNotes] = useState<ReadonlyMap<string, string>>(new Map());
  const note = (id: string, words: string | null) =>
    setNotes((now) => {
      if ((now.get(id) ?? null) === words) return now;
      const next = new Map(now);
      if (words === null) next.delete(id);
      else next.set(id, words);
      return next;
    });
  const outbox = useWindowOutbox();
  /** Per message, how many of its Sends never applied there: the next one needs a key the outbox has not settled. */
  const lostSends = useRef(new Map<string, number>());
  /** The newest revision this window saw of each question it changed, from the card's own copy or a save. */
  const known = useRef(new Map<string, number>());
  const numbers = useRef(new Map<string, number>());
  /** Changes to a question its Skip closed, on their way: each opens it again. */
  const reopening = useRef(new Set<string>());
  /** Each question's newest Skip that closes it at once; a later change is another answer, saved as its own. */
  const closing = useRef(new Map<string, QuestionAnswer>());
  const [skippedHere, setSkippedHere] = useState<ReadonlySet<string>>(new Set());
  /** Skips that were not saved: the Send tries them again, and says so when they still do not go. */
  const unskipped = useRef(new Set<string>());
  const cards = useRef(new Map<string, { answer: QuestionAnswer; revision: number }>());
  const live = useRef({ items, pickSave, saved, outbox, heldSends });
  live.current.outbox = outbox;
  live.current.items = items;
  live.current.pickSave = pickSave;
  const keepHeldSends = (next: ReadonlyMap<string, HeldSend>) => {
    live.current.heldSends = next;
    setHeldSends(next);
  };
  const keep = (next: ReadonlyMap<string, Saved>) => {
    live.current.saved = next;
    setSaved(next);
  };
  const closes = (id: string, answer: QuestionAnswer | null) => answer !== null && closing.current.get(id) === answer;
  const [saves] = useState(() =>
    createDecisionSaves({
      // Skip closes the question at once and wakes no one, as on any card (an older Inbox keeps it picked for the Send).
      pick: (save) => live.current.pickSave.mutateAsync({ ...save, card: closes(`${save.messageId}/${save.key}`, save.answer) ? 'skip' : reopening.current.has(`${save.messageId}/${save.key}`) ? 'reopen' : undefined }),
      known: (id) => Math.max(known.current.get(id) ?? 0, live.current.items.find((i) => i.id === id)?.now?.revision ?? 0),
      onPending: setPending,
      onSaved: (id, questions) => {
        const q = questions.find((x) => `${x.message_id}/${x.key}` === id);
        if (!q) return;
        known.current.set(id, q.revision);
        // The Skip an Undo takes back may land first: that Undo is still owed.
        if (q.state !== 'sent') reopening.current.delete(id);
        note(id, null);
        unskipped.current.delete(id);
        keep(new Map(live.current.saved).set(id, { answer: q.answer, revision: q.revision, number: q.position + 1, closed: q.state === 'sent' }));
      },
      // Not saved: the pick stays on its card and is saved again by the Send, which says what did not go.
      // Held there and never applied (`refused`): the pick is gone from its card, which says why.
      onFailed: (id, words, refused) => (refused ? note(id, words) : void unskipped.current.add(id)),
      onHeld: note,
      outbox: () => live.current.outbox?.values() ?? [],
      machine: farMachine,
      onChanged: () => void readCoordinators(),
    }),
  );
  usePageLeave(() => saves.leave());
  useEffect(() => () => saves.flush(), [saves]);
  // The outbox's frames settle what waited for a linked computer: a pick there, and a Send.
  useEffect(() => {
    if (!outbox) return;
    saves.settleHeld(outbox.values());
    const refused = [...live.current.heldSends].filter(([, send]) => !send.lost && outboxNotApplied(outbox.get(send.outboxKey)));
    if (refused.length === 0) return;
    for (const messageId of new Set(refused.map(([, send]) => send.messageId))) lostSends.current.set(messageId, (lostSends.current.get(messageId) ?? 0) + 1);
    keepHeldSends(new Map([...live.current.heldSends, ...refused.map(([id, send]) => [id, { ...send, lost: true }] as const)]));
  }, [outbox, saves]);
  const isSentAway = (id: string) => {
    const send = live.current.heldSends.get(id);
    return !!send && !send.lost && (live.current.items.find((i) => i.id === id)?.now?.revision ?? 0) <= send.revision;
  };

  const picksNow = (): PassedUpPick[] => {
    const waiting = saves.pending();
    return live.current.items.flatMap((item) => {
      const parts = item.kind === 'question' && !item.permission ? questionParts(item.id) : null;
      if (!parts || isSentAway(item.id)) return [];
      const mine = live.current.saved.get(item.id);
      const here = mine && mine.revision > (item.now?.revision ?? 0) ? mine : null;
      // A skip opened again here reads answered until the record says so.
      if ((item.now?.state ?? 'waiting') !== 'waiting' && !reopening.current.has(item.id) && (!here || here.closed)) return [];
      const answer = waiting.has(item.id) ? waiting.get(item.id)! : here ? here.answer : (item.now?.picked?.answer ?? cards.current.get(item.id)?.answer ?? null);
      if (!answer || isQuestionAnswerEmpty(answer)) return [];
      if (waiting.has(item.id) ? closes(item.id, answer) && !unskipped.current.has(item.id) : here?.closed) return [];
      return [{ item, messageId: parts.message, key: parts.key, number: here?.number ?? item.now?.picked?.number ?? numbers.current.get(item.id) ?? 1, answer }];
    });
  };

  const send = async (card?: InboxQuestion): Promise<PassedUpSent> => {
    const only = card ? `${card.message_id}/${card.key}` : null;
    const going = only ? live.current.items.filter((i) => i.id === only) : picksNow().map((pick) => pick.item);
    if (going.some((item) => questionUploading(item.thread_id))) return { left: 0, held: 0, uploading: true };
    setSending(true);
    // A comment still on its way when Send was pressed goes with it.
    const comments = watchCommentWrites();
    // An older linked computer does not say what is picked: the card's own copy does.
    if (card && only && card.state === 'picked' && card.answer) cards.current.set(only, { answer: card.answer, revision: card.revision });
    // A skip its agent was not told of: sent now, so it opens again as a draft and goes.
    if (card && only) {
      const answer = act.current.answerOf(only, card);
      if (answer?.skipped && isClosed(only, card)) {
        reopening.current.add(only);
        saves.put(only, { ...answer });
      }
    }
    try {
      const release = await saves.forSend();
      const unsaved = saves.pending();
      // Held for a linked computer: the reply waits behind it there, and names the revision it makes.
      const heldPicks = new Map(saves.heldPicks().map((pick) => [pick.id, pick]));
      const isHeld = (id: string) => heldPicks.has(id) && heldPicks.get(id)!.answer === unsaved.get(id);
      try {
        const writes = await comments.settled();
        const byMessage = new Map<string, { item: PassedUpItem; keys: string[]; picks: PassedUpPick[] }>();
        let left = 0;
        for (const pick of picksNow()) {
          if (only && pick.item.id !== only) continue;
          if (unsaved.has(pick.item.id) && !isHeld(pick.item.id)) left += 1;
          else {
            const to = byMessage.get(pick.messageId) ?? { item: pick.item, keys: [], picks: [] };
            byMessage.set(pick.messageId, { ...to, keys: [...to.keys, pick.key], picks: [...to.picks, pick] });
          }
        }
        // Comments on a question not answered yet go from its own card; it stays open.
        if (card && left === 0 && byMessage.size === 0 && going[0]) byMessage.set(card.message_id, { item: going[0], keys: [card.key], picks: [] });
        const revisionOf = (id: string) => isHeld(id) ? heldPicks.get(id)!.revision + 1 : Math.max(live.current.saved.get(id)?.revision ?? 0, cards.current.get(id)?.revision ?? 0, live.current.items.find((i) => i.id === id)?.now?.revision ?? 0);
        const deliver = async (messageId: string, threadId: string, picks: readonly { pick: PassedUpPick; revision: number }[], carried: CarriedComments): Promise<PassedUpSent> => {
          const questions = picks.map((p) => ({ key: p.pick.key, revision: p.revision }));
          const again = lostSends.current.get(messageId);
          const what = questions.length > 0 ? questions.map((q) => `${q.key}@${q.revision}`).sort().join(',') : `comments:${(carried.input.annotation_ids ?? []).join(',')}`;
          try {
            const result = await inboxApi.reply(messageId, {
              // The same picks always have the same key, so a Send whose answer was lost, or pressed on two devices, lands once.
              idempotency_key: `passed-up:${messageId}:${what}${again ? `:${again}` : ''}`,
              words: '',
              questions,
              ...carried.input,
              with_thread: true,
            });
            if (result.held) {
              const outboxKey = result.held.key;
              keepHeldSends(new Map([...live.current.heldSends, ...picks.map((p) => [p.pick.item.id, { outboxKey, messageId, revision: p.revision, lost: false }] as const)]));
              return { left: 0, held: picks.length };
            }
            if (result.thread_read) putThread(client, threadId, result.thread_read);
            else keepSavedQuestions(client, messageId, result.questions);
            if (carried.records.length > 0) await rereadThreadFiles(threadId);
            return { left: 0, held: 0 };
          } catch (cause) {
            // It may have landed with only its answer lost: the thread says.
            const model = await readThread(threadId, PASSED_UP_READ_MS).catch(() => null);
            if (model) putThread(client, threadId, model);
            if (carried.records.length > 0) await rereadThreadFiles(threadId);
            if (!(cause instanceof InboxApiError) || (cause.code !== 'question_already_sent' && cause.code !== 'question_superseded')) return { left: Math.max(picks.length, 1), held: 0 };
            // One was answered or replaced somewhere else meanwhile, and that stands. The rest of the message's did not go with it.
            const now = model?.thread.messages.find((m) => m.id === messageId)?.questions;
            if (!now) return { left: picks.length, held: 0 };
            const rest = picks.flatMap((p) => {
              const q = now.find((x) => x.key === p.pick.key);
              return q?.state === 'picked' ? [{ ...p, revision: q.revision }] : [];
            });
            return rest.length === 0 ? { left: 0, held: 0 } : rest.length < picks.length ? deliver(messageId, threadId, rest, carried) : { left: rest.length, held: 0 };
          }
        };
        const results = await Promise.all(
          [...byMessage].map(async ([messageId, { item, keys, picks }]): Promise<PassedUpSent> => {
            const { thread_id: threadId, machine } = item;
            // Its thread may never have been read here: this names the computer it lives on.
            threadOfMessage.set(messageId, threadId);
            rememberMachine([messageId, threadId], machine);
            // A comment that was not saved is not left behind in silence.
            const thread = heldThread(client, threadId)?.thread ?? null;
            const files = (thread?.messages ?? []).flatMap((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].map((file) => file.id));
            if (failedCommentWrite(writes, new Set([messageId, threadId, ...files]))) return { left: Math.max(picks.length, 1), held: 0 };
            const carried = await carriedComments(thread, messageId, keys, writes);
            if (picks.length === 0 && carried.records.length === 0) return { left: 0, held: 0 };
            return deliver(messageId, threadId, picks.map((pick) => ({ pick, revision: revisionOf(pick.item.id) })), carried);
          }),
        );
        await readCoordinators();
        return results.reduce((sum, r) => ({ left: sum.left + r.left, held: sum.held + r.held }), { left, held: 0 });
      } finally {
        cards.current.clear();
        release?.();
      }
    } finally {
      comments.stop();
      setSending(false);
    }
  };
  /** Its Skip closed it, as far as this window knows: in the thread's copy, or pressed or saved here since. */
  const isClosed = (id: string, held: InboxQuestion): boolean => {
    const waiting = saves.pending();
    if (waiting.has(id)) return closes(id, waiting.get(id)!);
    const mine = live.current.saved.get(id);
    return mine && mine.revision > held.revision ? mine.closed : inboxSkipUntold(held);
  };
  const answerOf = (id: string, held: InboxQuestion): QuestionAnswer | null => {
    const waiting = saves.pending();
    if (waiting.has(id)) return waiting.get(id)!;
    const mine = live.current.saved.get(id);
    if (mine && mine.revision > held.revision) return mine.answer;
    return held.state === 'picked' || inboxSkipUntold(held) ? held.answer : null;
  };
  const act = useRef({ send, answerOf });
  act.current = { send, answerOf };

  return useMemo(
    () => ({
      picks: picksNow(),
      sending,
      answerOf,
      change: (q, answer) => {
        const id = `${q.message_id}/${q.key}`;
        known.current.set(id, Math.max(known.current.get(id) ?? 0, q.revision));
        note(id, null);
        if (live.current.heldSends.has(id)) keepHeldSends(new Map([...live.current.heldSends].filter(([other]) => other !== id)));
        numbers.current.set(id, q.position + 1);
        const before = answerOf(id, q);
        if (answer && skipCloses(q, before, answer)) {
          closing.current.set(id, answer);
          setSkippedHere((now) => new Set(now).add(id));
        } else if (isClosed(id, q)) reopening.current.add(id);
        saves.change(id, answer, before, q.suggested_text);
      },
      reopen: (q) => {
        const id = `${q.message_id}/${q.key}`;
        known.current.set(id, Math.max(known.current.get(id) ?? 0, q.revision));
        reopening.current.add(id);
        saves.put(id, unskipAnswer(answerOf(id, q)));
      },
      stays: (id) => skippedHere.has(id),
      saving: (id) => pending.has(id),
      lineOf: (id) => {
        const send = heldSends.get(id);
        return (send && (send.lost || isSentAway(id)) ? heldSendLine([send.outboxKey], outbox)?.text : null) ?? notes.get(id) ?? null;
      },
      sentAway: isSentAway,
      waits: (item) => {
        if (item.now && item.now.state !== 'waiting') return false;
        if (isSentAway(item.id)) return false;
        const empty = (answer: QuestionAnswer | null) => !answer || isQuestionAnswerEmpty(answer);
        if (pending.has(item.id)) return empty(pending.get(item.id)!);
        const mine = saved.get(item.id);
        if (mine && mine.revision > (item.now?.revision ?? 0)) return !mine.closed && empty(mine.answer);
        return !item.now || unanswered(item);
      },
      send: (only) => act.current.send(only),
    }),
    [items, pending, saved, sending, heldSends, notes, outbox, skippedHere], // eslint-disable-line react-hooks/exhaustive-deps
  );
}
