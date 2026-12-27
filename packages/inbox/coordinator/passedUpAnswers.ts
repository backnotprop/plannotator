/**
 * The person's answers to passed-up questions, in the coordinator's chat. The worker's question on its own Inbox is the
 * one record: a pick is saved there as it is made (the thread's own save machinery, decisions/saves.ts), and read back
 * from there (`now.picked`, packages/server/inbox-coordinator-brought.ts). A pick is held here only while its save is on
 * its way, and after it until the record read back is at least that new. Each answer goes with its card's own Send,
 * and with the chat's own (`sendPicked`): the person, 2026-12-16, "when I hit send, they get sent as well".
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { inboxSkipUntold } from '@plannotator/core/inbox-questions';
import { isQuestionAnswerEmpty, type QuestionAnswer } from '@plannotator/core/question-block';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { InboxApiError, inboxApi } from '../api';
import { failedCommentWrite, noteLeftBehind, watchCommentWrites } from '../commentSaves';
import { notSavedWithWhy, ownWrites, saveFirst, unsavedOf, waitingWords, type ShownComment } from '../unsavedComments';
import { useInboxQueryClient } from '../data/client';
import { keepSavedQuestions, skipCloses, unskipAnswer, usePickSave } from '../data/actions/picks';
import { rereadThreadFiles } from '../data/queries/files';
import { heldThread, putSentAnswer, putThread, readThread } from '../data/queries/thread';
import { farMachine, heldSendLine, outboxNotApplied } from '../decisions/farThread';
import { createDecisionSaves } from '../decisions/saves';
import { threadOfMessage } from '../forwardThread';
import { rememberMachine } from '../inboxUrl';
import { usePageLeave } from '../pageLeave';
import { questionUploading } from '../questionUploads';
import { useWindowOutbox } from '../windowOutbox';
import { readCoordinators } from './coordinatorStore';
import { carriedComments, commentsWithQuestion } from './passedUpComments';
import { PASSED_UP_READ_MS, unanswered, type PassedUpItem } from './passedUpItems';

/** `left`: it did not go and stays picked, with its comments. */
export interface PassedUpSent {
  left: boolean;
  /** Nothing went: a file is still uploading into the card. */
  uploading?: true;
  /** Why it did not go, when that is a comment of its own. */
  line?: string;
}

export interface PassedUpAnswers {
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
  /** Whether it still waits on the person: until its Send, or its Skip. One made here counts at once, its linked computer away or not. */
  waits: (item: PassedUpItem) => boolean;
  /**
   * Sends this card's answer to the agent that asked, with the person's comments on that question (passedUpComments.ts).
   * A card with comments and no answer sends those alone.
   */
  send: (q: InboxQuestion) => Promise<PassedUpSent>;
  /** The chat's own Send: every card holding an answer sends it as its Send would, one reply each; one that did not go says so. */
  sendPicked: () => Promise<void>;
}

export const NOT_SENT = 'Couldn’t send. Try again.';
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
  /** Changes to a question its Skip closed, on their way: each opens it again. */
  const reopening = useRef(new Set<string>());
  /** Each question's newest Skip that closes it at once; a later change is another answer, saved as its own. */
  const closing = useRef(new Map<string, QuestionAnswer>());
  const [skippedHere, setSkippedHere] = useState<ReadonlySet<string>>(new Set());
  /** Skips that were not saved: the Send tries them again, and says so when they still do not go. */
  const unskipped = useRef(new Set<string>());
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
      threadOf: (id) => live.current.items.find((i) => i.id === id)?.thread_id ?? id.slice(0, id.indexOf('/')),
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
        keep(new Map(live.current.saved).set(id, { answer: q.answer, revision: q.revision, closed: q.state === 'sent' }));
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

  /** Whether the card holds an answer for its Send. */
  const answered = (item: PassedUpItem, card: InboxQuestion): boolean => {
    if (isSentAway(item.id)) return false;
    const waiting = saves.pending();
    const mine = live.current.saved.get(item.id);
    const here = mine && mine.revision > (item.now?.revision ?? 0) ? mine : null;
    // A skip opened again here reads answered until the record says so.
    if ((item.now?.state ?? 'waiting') !== 'waiting' && !reopening.current.has(item.id) && (!here || here.closed)) return false;
    // An older linked computer does not say what is picked: the card's own copy does.
    const answer = waiting.has(item.id) ? waiting.get(item.id)! : here ? here.answer : (item.now?.picked?.answer ?? (card.state === 'picked' ? card.answer : null));
    if (!answer || isQuestionAnswerEmpty(answer)) return false;
    return !(waiting.has(item.id) ? closes(item.id, answer) && !unskipped.current.has(item.id) : here?.closed);
  };

  const send = async (card: InboxQuestion): Promise<PassedUpSent> => {
    const { message_id: messageId, key } = card;
    const id = `${messageId}/${key}`;
    const item = live.current.items.find((i) => i.id === id);
    if (!item) return { left: false };
    const { thread_id: threadId, machine } = item;
    if (questionUploading(threadId)) return { left: false, uploading: true };
    setSending(true);
    // A comment still on its way when Send was pressed goes with it.
    const comments = watchCommentWrites();
    const asking = heldThread(client, threadId)?.thread ?? null;
    const goes = (records: readonly ShownComment[]) => (asking ? commentsWithQuestion(records, asking, messageId, key) : []);
    const savedFirst = saveFirst(threadId, goes);
    // A skip its agent was not told of: sent now, so it opens again as a draft and goes.
    const skipped = act.current.answerOf(id, card);
    if (skipped?.skipped && isClosed(id, card)) {
      reopening.current.add(id);
      saves.put(id, { ...skipped });
    }
    try {
      const release = await saves.forSend();
      const unsaved = saves.pending();
      // Held for a linked computer: the reply waits behind it there, and names the revision it makes.
      const heldPick = saves.heldPicks().find((pick) => pick.id === id && pick.answer === unsaved.get(id));
      try {
        const picked = answered(item, card);
        if (picked && unsaved.has(id) && !heldPick) return { left: true };
        // Its thread may never have been read here: this names the computer it lives on.
        threadOfMessage.set(messageId, threadId);
        rememberMachine([messageId, threadId], machine);
        // A comment that was not saved is not left behind in silence.
        const thread = heldThread(client, threadId)?.thread ?? null;
        const files = (thread?.messages ?? []).flatMap((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].map((file) => file.id));
        const blocked = await savedFirst;
        if (blocked) return { left: true, line: notSavedWithWhy(blocked) };
        const writes = await comments.settled();
        if (failedCommentWrite(ownWrites(writes, threadId), new Set([messageId, threadId, ...files]))) return { left: true };
        const carried = await carriedComments(thread, messageId, [key], writes);
        const waiting = goes(unsavedOf(threadId));
        if (!picked && carried.records.length === 0) return waiting.length > 0 ? { left: true, line: waitingWords(waiting[0]!) } : { left: false };
        const revision = heldPick ? heldPick.revision + 1 : Math.max(live.current.saved.get(id)?.revision ?? 0, card.state === 'picked' ? card.revision : 0, live.current.items.find((i) => i.id === id)?.now?.revision ?? 0);
        const again = lostSends.current.get(messageId);
        // Comments on a question not answered yet go alone; it stays open.
        const what = picked ? `${key}@${revision}` : `comments:${(carried.input.annotation_ids ?? []).join(',')}`;
        const replyKey = `passed-up:${messageId}:${what}${again ? `:${again}` : ''}`;
        noteLeftBehind(replyKey, waiting.length);
        try {
          const result = await inboxApi.reply(messageId, {
            // The same pick always has the same key, so a Send whose answer was lost, or pressed on two devices, lands once.
            idempotency_key: replyKey,
            words: '',
            questions: picked ? [{ key, revision }] : [],
            ...carried.input,
            with_thread: true,
            from_card: true,
          });
          if (result.held) {
            if (picked) keepHeldSends(new Map([...live.current.heldSends, [id, { outboxKey: result.held.key, messageId, revision, lost: false }]]));
            return { left: false };
          }
          if (result.thread_read) putSentAnswer(client, threadId, result.thread_read);
          else keepSavedQuestions(client, messageId, result.questions);
          if (carried.records.length > 0) await rereadThreadFiles(threadId);
          return { left: false };
        } catch (cause) {
          // It may have landed with only its answer lost: the thread says.
          const model = await readThread(threadId, PASSED_UP_READ_MS).catch(() => null);
          if (model) putThread(client, threadId, model);
          if (carried.records.length > 0) await rereadThreadFiles(threadId);
          if (!(cause instanceof InboxApiError) || (cause.code !== 'question_already_sent' && cause.code !== 'question_superseded')) return { left: true };
          // Answered or replaced somewhere else meanwhile: that stands.
          const now = model?.thread.messages.find((m) => m.id === messageId)?.questions?.find((q) => q.key === key);
          return { left: !now || now.state === 'picked' };
        } finally {
          await readCoordinators();
        }
      } finally {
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
  const sendPicked = async () => {
    for (const item of live.current.items) {
      const at = item.id.lastIndexOf('/');
      const card = item.kind === 'question' ? heldThread(client, item.thread_id)?.thread.messages.find((m) => m.id === item.id.slice(0, at))?.questions?.find((q) => q.key === item.id.slice(at + 1)) : undefined;
      if (!card || !answered(item, card)) continue;
      const sent = await send(card).catch((): PassedUpSent => ({ left: true }));
      // Its card says a comment that was not saved by itself, until it is.
      note(item.id, sent.left && !sent.line ? NOT_SENT : null);
    }
  };
  const act = useRef({ send, answerOf, sendPicked });
  act.current = { send, answerOf, sendPicked };

  return useMemo(
    () => ({
      sending,
      answerOf,
      change: (q, answer) => {
        const id = `${q.message_id}/${q.key}`;
        known.current.set(id, Math.max(known.current.get(id) ?? 0, q.revision));
        note(id, null);
        if (live.current.heldSends.has(id)) keepHeldSends(new Map([...live.current.heldSends].filter(([other]) => other !== id)));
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
        if (pending.has(item.id)) return !closes(item.id, pending.get(item.id)!);
        const mine = saved.get(item.id);
        return !(mine && mine.revision > (item.now?.revision ?? 0) && mine.closed);
      },
      send: (q) => act.current.send(q),
      sendPicked: () => act.current.sendPicked(),
    }),
    [items, pending, saved, sending, heldSends, notes, outbox, skippedHere], // eslint-disable-line react-hooks/exhaustive-deps
  );
}
