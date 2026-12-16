import { withoutInboxActionsSection } from '@plannotator/core/inbox-actions';
import { cleanInline, replyWords } from '@plannotator/core/inbox-folding';
import { isInboxNote, type InboxMessageWire } from '@plannotator/core/inbox-types';

/** A person's reply_to is a delivery address. Only quotes and sent cards establish a conversation. */
export function goalHistory(messages: readonly InboxMessageWire[], source: string, key?: string) {
  const related = new Set([source]);
  const history: InboxMessageWire[] = [];
  for (const message of messages) {
    const parent = message.author.kind === 'person' ? message.quote?.of : message.reply_to;
    if (isInboxNote(message) || (message.goal_key && message.goal_key !== key)) continue;
    if (!related.has(message.id) && !(parent && related.has(parent))) {
      // A goal may start in the answer itself. Keep just the cards sent there.
      const questions = message.questions?.filter(q => q.sent_reply_id === source || q.answered_in_reply?.reply_id === source);
      if (questions?.length) history.push({ ...message, body: '', questions, attachments: [], inline_images: [] });
      continue;
    }
    related.add(message.id);
    for (const question of message.questions ?? []) {
      if (question.answered_in_reply) related.add(question.answered_in_reply.reply_id);
      if (question.sent_reply_id) related.add(question.sent_reply_id);
    }
    history.push(message);
  }
  return history;
}

export function goalWords(message: InboxMessageWire) {
  if (message.author.kind === 'person') return message.own_words ?? replyWords(withoutInboxActionsSection(message.body));
  return cleanInline(message.body.replace(/^:::(?:question[\w-]*|action)\b[^\n]*\n[\s\S]*?^:::[ \t]*$/gm, '').trim()).trim();
}
