import { isInboxNote, type InboxMessageWire, isPersonAuthor } from '@plannotator/core/inbox-types';

/**
 * The joined wake asks for one reply to its newest message. Each member carries the size
 * of that turn, not a turn id. Only use whole runs in send order, and prefer a separate
 * reply to any earlier member over guessing that one answer covered the turn.
 * Single replies (including hosts that don't join wakes) keep their own reply_to.
 */
export function replyGroups(messages: readonly InboxMessageWire[]): Map<string, InboxMessageWire[]> {
  const groups = new Map<string, InboxMessageWire[]>();
  const firstReply = new Map<string, InboxMessageWire>();
  for (const m of messages) {
    if (m.author.kind === 'agent' && m.reply_to && !m.taken_back_at && !firstReply.has(m.reply_to)) firstReply.set(m.reply_to, m);
  }
  for (let start = 0; start < messages.length;) {
    const first = messages[start]!;
    const delivery = first.delivery;
    const count = delivery?.together;
    if (!delivery || !count || count < 2 || !Number.isInteger(count)) {
      start++;
      continue;
    }
    let end = start + 1;
    while (end < messages.length) {
      const next = messages[end]!;
      if (next.thread_id !== first.thread_id || next.delivery?.session !== delivery.session || next.delivery.together !== count) break;
      end++;
    }
    // Adjacent turns can have the same size. A partial run (e.g. delivery still
    // being acknowledged) doesn't give us reliable boundaries.
    if ((end - start) % count === 0) {
      for (let i = start; i < end; i += count) {
        const last = messages[i + count - 1]!;
        const reply = firstReply.get(last.id);
        if (reply?.author.kind !== 'agent' || reply.author.session !== delivery.session || reply.thread_id !== first.thread_id) continue;
        const members = messages.slice(i, i + count);
        if (members.some(m => !isPersonAuthor(m.author) || m.taken_back_at || isInboxNote(m) ||
          m.delivery!.at < last.created_at || (m !== last && firstReply.has(m.id)))) continue;
        groups.set(reply.id, members);
      }
    }
    start = end;
  }
  return groups;
}
