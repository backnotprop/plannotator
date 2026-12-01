import type { InboxCardWire, InboxInitiative } from '@plannotator/core/inbox-types';
import { cardLine, sentTo, waitingThread } from './model';

/**
 * Which optional rows the Board's cards have room for. A row is reserved on every card when any card on the Board uses it, so
 * all cards stay the same height: a tag chip row (a card in a tag), and a line row ("You: …", "Waiting on you", "Sent to …").
 */
export interface CardRows {
  tag: boolean;
  line: boolean;
}

export function cardRows(cards: readonly InboxCardWire[], rowOf: (threadId: string) => { section?: string } | null | undefined): CardRows {
  return {
    tag: cards.some((card) => card.initiative),
    line: cards.some((card) => cardLine(card)?.you || sentTo(card) || waitingThread(card, rowOf)),
  };
}

/** The name of the card's tag (initiative), or null. */
export function tagNameOf(card: Pick<InboxCardWire, 'initiative'>, tags: readonly Pick<InboxInitiative, 'id' | 'name' | 'deleted_at'>[]): string | null {
  if (!card.initiative) return null;
  const tag = tags.find((t) => t.id === card.initiative && t.deleted_at === null);
  return tag ? tag.name : null;
}
