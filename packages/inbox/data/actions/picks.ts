import { useMutation, type QueryClient } from '@tanstack/react-query';
import { useInboxQueryClient } from '../client';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { inboxApi } from '../../api';
import { withSavedQuestions, type HeldThread } from '../apply/record';
import { inboxKeys } from '../keys';
import { changeThread } from '../queries/thread';

export interface PickSave {
  messageId: string;
  key: string;
  revision: number;
  answer: QuestionAnswer | null;
  keepalive?: boolean;
  /** Pressed on the question's card: `skip` closes the question at once (`skip_now`); `reopen` takes back a skip already closed. */
  card?: 'skip' | 'reopen';
}

function changeHeldThreads(client: QueryClient, messageId: string, change: (thread: HeldThread) => HeldThread): void {
  for (const query of client.getQueryCache().findAll({ queryKey: inboxKeys.threads() })) {
    const threadId = query.queryKey[2];
    const held = query.state.data as { thread?: { messages?: { id: string }[] } } | undefined;
    if (typeof threadId === 'string' && held?.thread?.messages?.some((m) => m.id === messageId)) changeThread(client, threadId, change);
  }
}

export function keepSavedQuestions(client: QueryClient, messageId: string, questions: readonly InboxQuestion[]): void {
  changeHeldThreads(client, messageId, (thread) => withSavedQuestions(thread, messageId, questions));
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
    // A card's Skip draws closed at once, and its Undo open, so no draft look shows while the save runs; a failed save
    // puts the question back as it was (its error line says why).
    onMutate: (save: PickSave) => {
      if (!save.card) return undefined;
      const back: { was?: InboxQuestion } = {};
      const at = new Date().toISOString();
      drawQuestion(client, save.messageId, save.key, (q) => {
        back.was = q;
        return save.card === 'skip' ? { ...q, state: 'sent', answer: save.answer, sent_reply_id: null, picked_at: at } : { ...q, state: 'open', answer: null };
      });
      return back;
    },
    // Put back only while no newer answer of it landed (one landing raises the revision).
    onError: (_cause: unknown, save: PickSave, back: { was?: InboxQuestion } | undefined) => {
      const was = back?.was;
      if (was) drawQuestion(client, save.messageId, save.key, (q) => (q.revision === was.revision ? was : q));
    },
    onSuccess: (result: { questions: InboxQuestion[] }, save: PickSave) => keepSavedQuestions(client, save.messageId, result.questions),
  };
}

export function usePickSave() {
  const client = useInboxQueryClient();
  return useMutation(pickSaveOptions(client), client);
}
