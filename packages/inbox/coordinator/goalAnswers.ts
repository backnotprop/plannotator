import { isInboxUndrawnNote, type InboxThread } from '@plannotator/core/inbox-types';
import { isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';

export type GoalAnswer = NonNullable<InboxCoordinatorAsk['answer']>;

/**
 * Where each completed ask was answered, by key: the message `--answer` names; else, for one no thread worked on, the
 * coordinator's latest reply to the asked message, which also covers the ones answered before `--answer`. One with
 * threads and no `--answer` has none: its reply in the chat is as likely "on it" as the outcome.
 */
export function goalAnswers(asks: readonly InboxCoordinatorAsk[], chat: InboxThread): Map<string, GoalAnswer> {
  const replies = new Map<string, string>();
  for (const m of chat.messages) {
    if (!m.reply_to || m.author.kind !== 'agent' || isInboxPermissionSession(m.author.session) || isInboxUndrawnNote(m)) continue;
    replies.set(m.reply_to, m.id);
  }
  const found = new Map<string, GoalAnswer>();
  for (const ask of asks) {
    if (ask.state !== 'complete') continue;
    const reply = ask.threads?.length ? undefined : replies.get(ask.message_id);
    const answer = ask.answer ?? (reply ? { thread_id: chat.thread_id, message_id: reply } : undefined);
    if (answer) found.set(ask.key, answer);
  }
  return found;
}
