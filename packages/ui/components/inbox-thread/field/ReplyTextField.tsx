/** The reply box's field. */
import { useReplyText, type ReplyText } from './replyText';
import { ComposerFieldBase, type ComposerFieldProps } from './ComposerFieldBase';

/**
 * The reply box's field: it alone reads the words (replyText.ts), so a key typed re-renders it and nothing else. It is
 * the composer field's base: voice is drawn only with the `voiceParts` the box was handed (the Inbox's
 * reply/replyVoice.ts), and the host's own pieces only with the `parts` it hands in.
 */
export function ReplyTextField({ replyText, sendingWords = false, ...props }: Omit<ComposerFieldProps, 'value'> & { replyText: ReplyText; sendingWords?: boolean }) {
  const text = useReplyText(replyText);
  return <ComposerFieldBase {...props} value={sendingWords ? '' : text} />;
}
