/** MessageBody's quiet list (parts/SentFeedback): the person's own reply's rows, whether the stored text shows, where a row goes. */
import { useMemo, useState } from 'react';
import type { InboxReplyBodyParts } from '@plannotator/core/inbox-questions';
import { sentFeedbackGroups, type SentRowJump } from '../../thread/sentFeedbackRows';
import type { MessageBodyProps } from './types';

export function useSentRows({ ownReply, replyParts, actionsSent, feedbackShown, sentAnswers, sentActions, sentComments, onOpenSentRow, onJumpQuestion }: Pick<MessageBodyProps, 'sentAnswers' | 'sentActions' | 'sentComments' | 'onOpenSentRow' | 'onJumpQuestion'> & {
  ownReply: boolean;
  replyParts: InboxReplyBodyParts | null;
  actionsSent: boolean;
  feedbackShown: string;
}) {
  // The rows, or null to draw the reply as before (no answers, action items or comments drawn from their records).
  const sent = useMemo(() => {
    if (!ownReply) return null;
    const answers = replyParts && sentAnswers ? sentAnswers : [];
    const { groups, commentsAsRows } = sentFeedbackGroups({ answers, actions: actionsSent ? sentActions! : [], comments: sentComments?.groups ?? null, feedbackText: feedbackShown !== '' });
    return groups.length > 0 ? { groups, commentsAsRows, agent: sentComments?.agent ?? 'the agent' } : null;
  }, [ownReply, replyParts, sentAnswers, actionsSent, sentActions, sentComments, feedbackShown]);
  const [showRaw, setRaw] = useState(false);
  // A host with no way to a file or a quote (the tour) still opens the cards and the message.
  const openRow = onOpenSentRow ?? (onJumpQuestion && ((jump: SentRowJump) => void (jump.kind !== 'file' && onJumpQuestion(jump.kind === 'quote' ? { kind: 'message', messageId: jump.messageId } : jump))));
  return { sent, raw: showRaw && sent !== null, toggleRaw: () => setRaw((was) => !was), openRow };
}
