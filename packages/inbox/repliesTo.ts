import { isInboxNote, type InboxMessageWire, isPersonAuthor } from '@plannotator/core/inbox-types';
import { replyGroups } from './replyGroups';

/**
 * Which replies answer each of the person's messages: the reverse of the reply-to line. A reply is an agent's
 * message whose `reply_to` is that message, or the one reply to a joined turn the message was part of
 * (replyGroups.ts). Nothing is guessed from order: a message with no `reply_to` answers nothing. Replies are in
 * send order.
 */
export function repliesTo(messages: readonly InboxMessageWire[]): Map<string, InboxMessageWire[]> {
  const groups = replyGroups(messages);
  const sources = new Map<string, InboxMessageWire>();
  const replies = new Map<string, InboxMessageWire[]>();
  for (const message of messages) {
    if (message.taken_back_at) continue;
    if (isPersonAuthor(message.author)) {
      if (!isInboxNote(message) && !message.coordinator_note) sources.set(message.id, message);
      continue;
    }
    const answered = groups.get(message.id)?.map(m => m.id) ?? (message.reply_to ? [message.reply_to] : []);
    for (const id of answered) {
      if (sources.get(id)?.thread_id !== message.thread_id) continue;
      const list = replies.get(id);
      if (list) list.push(message);
      else replies.set(id, [message]);
    }
  }
  return replies;
}

/**
 * The replies a message links down to, out of the rows the thread draws: the reply that is the very next row is
 * already in sight under it, so it gets no link (the reply-to line's own rule, the other way round).
 */
export function repliesBelow(drawn: readonly InboxMessageWire[]): Map<string, InboxMessageWire[]> {
  const next = new Map(drawn.map((m, i) => [m.id, drawn[i + 1]?.id]));
  const below = new Map<string, InboxMessageWire[]>();
  for (const [id, replies] of repliesTo(drawn)) {
    const apart = replies.filter(reply => reply.id !== next.get(id));
    if (apart.length > 0) below.set(id, apart);
  }
  return below;
}
