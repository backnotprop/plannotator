import { useMutation } from '@tanstack/react-query';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { useInboxQueryClient } from '../client';
import { inboxApi, type ReplyResult } from '../../api';
import { sendReadMs } from '../../apiWrite';
import { threadDrawReady } from '../../threadDrawReady';
import { inboxKeys } from '../keys';
import { putSentAnswer, readMark } from '../queries/thread';
import { sendOverSameAnswers } from './sendSameAnswers';
import { laterSchedule } from '../later';

export type ReplyInput = Parameters<typeof inboxApi.reply>[1];

export function useSendReply() {
  const client = useInboxQueryClient();
  return useMutation(
    {
      mutationKey: inboxKeys.send(),
      /** `shown`: the thread as the window drew it; another client's save of the same answers then does not refuse the Send (sendSameAnswers.ts). */
      mutationFn: async ({ messageId, input, shown, later }: { messageId: string; input: ReplyInput; shown?: InboxThread; later?: string | null }): Promise<ReplyResult> => {
        // A time picked in the box (Send later): kept until then, nothing written to the thread now.
        if (later) {
          await laterSchedule('reply', { messageId, threadId: shown?.thread_id }, { ...input }, later);
          // The Send's own clear of the draft (the scheduled one keeps the words): that draft goes now.
          if (typeof input.clear_draft === 'string' && shown) await inboxApi.discardReplyDraft(shown.thread_id, input.clear_draft ? { base: input.clear_draft } : { base_body: input.words }).catch(() => {});
          return { reply: null, questions: [], replayed: false };
        }
        const send = (body: ReplyInput) => inboxApi.reply(messageId, body);
        const answer = shown ? await sendOverSameAnswers(messageId, input, shown, send, async () => (await inboxApi.thread(shown.thread_id, sendReadMs())).thread) : await send(input);
        if (answer.thread_read) await threadDrawReady(answer.thread_read.thread);
        return answer;
      },
      // The reply's own read of the thread is as old as the reply: a mark since (a gap, that machine away) lands it stale.
      onMutate: () => ({ sentAt: readMark() }),
      onSuccess: (answer, _input, sent) => {
        const read = answer.thread_read;
        if (read) putSentAnswer(client, read.thread.thread_id, read, sent.sentAt);
      },
    },
    client,
  );
}
