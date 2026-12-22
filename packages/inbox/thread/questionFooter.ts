/**
 * A question card's status line, as its thread shows it ("Picked 4:35 PM · in your draft", a skip with its note still
 * to go "Skipped 4:35 PM · in your draft", "Sent 4:40 PM", "Skipped · 4:41 PM"): the thread pane's own
 * (components/Thread.tsx) and a question drawn in a coordinator's chat (coordinator/PassedUp.tsx) read it from here, so
 * the card says the same in both places.
 */
import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { whenTime } from '../format';
import { endedElsewhere } from '../parts/endedElsewhere';
import { reaskedIn } from '../reask';
import { UNREAD_STATE } from '../threadReadable';

/** `sending`: the thread's own reply on its way (its `sent_reply_id`) reads "Sending…". */
export function questionFooter(messages: readonly InboxMessageWire[], message: InboxMessageWire, q: InboxQuestion, sending: (replyId: string | null) => boolean = () => false): string | null {
  const ended = endedElsewhere(q, !!messages[0]?.moved_to);
  if (ended) return ended;
  if (q.state === 'sent') {
    if (sending(q.sent_reply_id)) return 'Sending…';
    const reply = q.sent_reply_id ? messages.find((m) => m.id === q.sent_reply_id) : undefined;
    const at = reply ? reply.created_at : null;
    // Skipped on its card, with "Skip them" on the Send (approval "inbox-explicit-skip") or carried by a later Send.
    if (q.answer?.skipped) return (at ?? q.picked_at) ? `Skipped · ${whenTime((at ?? q.picked_at)!)}` : 'Skipped';
    return at ? `Sent ${whenTime(at)}` : 'Sent';
  }
  if ((q.state === 'picked' || (q.state === UNREAD_STATE && q.answer)) && q.picked_at) return `${q.answer?.skipped ? 'Skipped' : 'Picked'} ${whenTime(q.picked_at)} · in your draft`;
  // Re-ask: the person asked the agent for it again; it stays open until the agent replaces it.
  const reaskedBy = reaskedIn(messages, message.id, q);
  if (reaskedBy) return `Asked again ${whenTime(reaskedBy.created_at)}`;
  return null;
}
