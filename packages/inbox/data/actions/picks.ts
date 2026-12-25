import { useEffect } from 'react';
import { MutationObserver, useMutation, type QueryClient } from '@tanstack/react-query';
import { useInboxQueryClient } from '../client';
import { inboxSkipUntold } from '@plannotator/core/inbox-questions';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { InboxHeldError, inboxApi } from '../../api';
import { withSavedQuestions, type HeldThread } from '../apply/record';
import { picksWait } from '../heard';
import { inboxKeys } from '../keys';
import { changeThread } from '../queries/thread';
import { onInboxReconnected } from '../../sessionAdopt';
import { keepPick, keptPicks, letPickGo, pickSettledBy } from './keptPicks';

export interface PickSave {
  messageId: string;
  key: string;
  revision: number;
  answer: QuestionAnswer | null;
  keepalive?: boolean;
  /**
   * Pressed on the question's card: `skip` closes the question at once (`skip_now`); `reopen` takes back a skip already
   * closed (its `answer` the draft in its place: the skip with a note, another pick, or null).
   */
  card?: 'skip' | 'reopen';
}

function changeHeldThreads(client: QueryClient, messageId: string, change: (thread: HeldThread) => HeldThread): void {
  for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.threads() })) {
    const threadId = query.queryKey[2];
    const held = query.state.data as { thread?: { messages?: { id: string }[] } } | undefined;
    if (typeof threadId === 'string' && held?.thread?.messages?.some((m) => m.id === messageId)) changeThread(client, threadId, change);
  }
}

/** A card's press on its way (`was`: the question as the Inbox last answered it), drawn until its own save answers. */
interface Press {
  card: 'skip' | 'reopen';
  answer: QuestionAnswer | null;
  at: string;
  was: InboxQuestion;
}
const pressesByClient = new WeakMap<QueryClient, Map<string, Press>>();
function pressesOf(client: QueryClient): Map<string, Press> {
  const known = pressesByClient.get(client);
  if (known) return known;
  const presses = new Map<string, Press>();
  pressesByClient.set(client, presses);
  return presses;
}
const drawnBy = (press: Press, q: InboxQuestion): InboxQuestion =>
  press.card === 'skip' ? { ...q, state: 'sent', answer: press.answer, sent_reply_id: null, picked_at: press.at } : { ...q, state: press.answer ? 'picked' : 'open', answer: press.answer };

/** This save's press, taken out of the drawn ones (none: a newer press of its card decides). */
function takePress(client: QueryClient, save: PickSave): Press | undefined {
  const id = `${save.messageId}/${save.key}`;
  const press = pressesOf(client).get(id);
  if (!press || press.card !== save.card || press.answer !== save.answer) return undefined;
  pressesOf(client).delete(id);
  return press;
}

/**
 * Whether this press of Skip closes the question at once, waking no one. One with a note on the card is a draft, as a
 * pick is: the person wrote to the agent, so it waits for their Send. A Stopped one goes at once, note and all.
 */
export function skipCloses(q: Pick<InboxQuestion, 'stopped'>, before: QuestionAnswer | null | undefined, answer: QuestionAnswer | null): boolean {
  return !!answer?.skipped && !before?.skipped && (!!q.stopped || !answer.note?.trim());
}

/** How a pick is saved: as a Skip that closes its question at once, as a change that opens a skipped one again, or plainly. */
export function pickAs(q: InboxQuestion | null | undefined, before: QuestionAnswer | null | undefined, answer: QuestionAnswer | null, onCard: boolean): 'skip' | 'reopen' | undefined {
  if (!q) return undefined;
  if (onCard && skipCloses(q, before, answer)) return 'skip';
  return inboxSkipUntold(q) ? 'reopen' : undefined;
}

/** What Undo on a card's Skip saves: the question opens again, keeping the note the person wrote with the skip. */
export function unskipAnswer(answer: QuestionAnswer | null | undefined): QuestionAnswer | null {
  if (!answer?.note?.trim() && !answer?.unread?.includes('note')) return null;
  const { skipped: _s, by_reply: _b, ...rest } = answer;
  return rest;
}

/**
 * A card's Skip draws closed at the press, and its Undo open, even while another question's save runs ahead of it in
 * the line; an earlier save landing meanwhile does not draw it back. A plain pick over an Undo still on its way goes as
 * that Undo (it opens the question too, its answer in it); any other plain pick ends the press. Answers the save's `card`.
 */
export function drawCardPress(client: QueryClient, save: Pick<PickSave, 'messageId' | 'key' | 'answer' | 'card'>): Pick<PickSave, 'card'> {
  const id = `${save.messageId}/${save.key}`;
  const earlier = pressesOf(client).get(id);
  const card = save.card ?? (earlier?.card === 'reopen' ? 'reopen' : undefined);
  if (!card) {
    pressesOf(client).delete(id);
    return {};
  }
  drawQuestion(client, save.messageId, save.key, (q) => {
    const press: Press = { card, answer: save.answer, at: new Date().toISOString(), was: earlier?.was ?? q };
    pressesOf(client).set(id, press);
    return drawnBy(press, q);
  });
  return { card };
}

export function keepSavedQuestions(client: QueryClient, messageId: string, questions: readonly InboxQuestion[]): void {
  const presses = pressesOf(client);
  const drawn = questions.map((q) => {
    const press = presses.get(`${messageId}/${q.key}`);
    if (!press) return q;
    press.was = q;
    return drawnBy(press, q);
  });
  changeHeldThreads(client, messageId, (thread) => withSavedQuestions(thread, messageId, drawn));
}

/** One question of the held threads changed in place, its revision kept (the save's answer replaces it). */
function drawQuestion(client: QueryClient, messageId: string, key: string, change: (q: InboxQuestion) => InboxQuestion): void {
  changeHeldThreads(client, messageId, (held) => ({
    ...held,
    thread: { ...held.thread, messages: held.thread.messages.map((m) => (m.id === messageId ? { ...m, questions: m.questions?.map((q) => (q.key === key ? change(q) : q)) } : m)) },
  }));
}

export function pickSaveOptions(client: QueryClient) {
  return {
    mutationKey: inboxKeys.pickSave(),
    mutationFn: (save: PickSave) => inboxApi.pick(save.messageId, save.key, save.revision, save.answer, { unsentOnly: save.card !== 'reopen', keepalive: save.keepalive, skipNow: save.card === 'skip' }),
    // Drawn at the press already (`drawCardPress`); again here for a save that goes once more after a conflict.
    onMutate: (save: PickSave) => {
      keepPick(save);
      if (save.card) drawCardPress(client, save);
    },
    // A failed save puts the question back as the Inbox last answered it (its error line says why), while no newer
    // answer of it landed (one landing raises the revision). A held one stays closed: it applies when that machine takes it.
    onError: (cause: unknown, save: PickSave) => {
      if (pickSettledBy(cause)) letPickGo(save);
      const press = takePress(client, save);
      if (!press || cause instanceof InboxHeldError) return;
      drawQuestion(client, save.messageId, save.key, (q) => (q.revision === press.was.revision ? press.was : q));
    },
    onSuccess: (result: { questions: InboxQuestion[] }, save: PickSave) => {
      letPickGo(save);
      takePress(client, save);
      keepSavedQuestions(client, save.messageId, result.questions);
    },
  };
}

/** A pick of this question (`message/key`) has not reached its computer yet: pressed, being saved, or held for it. */
export function pickOnItsWay(client: QueryClient, mark: string): boolean {
  const saving = client.getMutationCache().findAll({ mutationKey: inboxKeys.pickSave(), status: 'pending' }).map((m) => m.state.variables as PickSave | undefined);
  return pressesOf(client).has(mark) || saving.some((save) => save && `${save.messageId}/${save.key}` === mark) || picksWait(mark.split('/')[0]!);
}

export function usePickSave() {
  const client = useInboxQueryClient();
  return { ...useMutation(pickSaveOptions(client), client), press: (save: Pick<PickSave, 'messageId' | 'key' | 'answer' | 'card'>) => drawCardPress(client, save) };
}

/** Saves the picks an earlier load kept, each once. */
export async function saveKeptPicks(client: QueryClient): Promise<void> {
  for (const save of keptPicks()) await new MutationObserver(client, pickSaveOptions(client)).mutate(save).catch(() => {});
}

/** Once per page load, when the page knows its Inbox. */
export function useKeptPicks(client: QueryClient): void {
  useEffect(() => {
    const stop = onInboxReconnected(() => {
      stop();
      void saveKeptPicks(client);
    });
    return stop;
  }, [client]);
}
