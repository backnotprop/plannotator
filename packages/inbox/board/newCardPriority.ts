import { inboxCardPriorityOf, type InboxCardPriority, type InboxCardWire } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';

/**
 * New card's priority, applied once the card exists. The create body has no
 * priority field: an older Inbox would silently ignore it, while the person's
 * own `op: "priority"` is validated, answered and written to the card's
 * history. No write when the card already has the chosen priority, so a retry
 * after a lost answer keeps one history entry; a change to No priority sends
 * null.
 *
 * A failure is thrown with the card's state intact: the caller keeps the card
 * it already made and says the priority did not stick, so a retry reconciles
 * that same card instead of making a second one.
 */
export async function applyNewCardPriority(card: InboxCardWire, priority: InboxCardPriority | null, unconfirmed = false): Promise<InboxCardWire> {
  if (!unconfirmed && inboxCardPriorityOf(card) === priority) return card;
  try {
    return (await inboxApi.moveCard(card.id, { op: 'priority', priority })).card;
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : 'Try again.';
    throw new Error(`The card was made, but its priority could not be confirmed. ${why}`);
  }
}
