/** The reply box's field. */
import { useReplyText, useReplyTextOr, type ReplyText } from './replyText';
import { ComposerFieldBase, type ComposerFieldProps } from './ComposerFieldBase';
import type { ReplyMentionsScope } from '../reply/types';

export type ReplyTextFieldProps<Scope extends ReplyMentionsScope = ReplyMentionsScope> = Omit<ComposerFieldProps<Scope>, 'value'> & { replyText: ReplyText; sendingWords?: boolean; nextWords?: ReplyText };

/**
 * The reply box's field: it alone reads the words (replyText.ts), so a key typed re-renders it and nothing else. It is
 * the composer field's base: voice is drawn only with the `voiceParts` the box was handed (the Inbox's
 * reply/replyVoice.ts), and the host's own pieces only with the `parts` it hands in.
 */
export function ReplyTextField<Scope extends ReplyMentionsScope = ReplyMentionsScope>({ replyText, sendingWords = false, nextWords, ...props }: ReplyTextFieldProps<Scope>) {
  const text = useReplyText(replyText);
  const next = useReplyTextOr(nextWords, '');
  return <ComposerFieldBase<Scope> {...props} value={sendingWords ? next : text} wordsAway={sendingWords} />;
}
