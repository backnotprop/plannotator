/**
 * The window's answer to the Board's `onChanged` (App.tsx): one card, or select mode's several, all taken in one
 * update of the window's cards and then one Board read, never one per card. Nothing named (a tag changed in the Tags
 * dialog): the Board and the sidebar's merged list are read again.
 */
import { inboxCardOldIds, type InboxCardWire } from '@plannotator/core/inbox-types';
import type { CardsModel } from '../cardsWire';
import { because } from '../readCauses';

export interface BoardChangedParts {
  boardCard: (card: InboxCardWire) => InboxCardWire;
  handleCard: (id: string) => void;
  setCards: (update: (model: CardsModel | null) => CardsModel | null) => void;
  refreshBoard: () => void;
  refreshList: (adopt: boolean) => unknown;
}

export function takeBoardChanged(changed: InboxCardWire | readonly InboxCardWire[] | undefined, parts: BoardChangedParts): void {
  const fresh = (!changed ? [] : 'id' in changed ? [changed] : changed).map(parts.boardCard);
  const ids = new Set(fresh.map((card) => card.id));
  ids.forEach((id) => parts.handleCard(id));
  // A card sent to another computer has a new id there: its old one goes in the same update.
  const gone = new Set([...ids, ...fresh.flatMap(inboxCardOldIds)]);
  if (ids.size > 0) parts.setCards((model) => (model ? { ...model, cards: [...fresh, ...model.cards.filter((c) => !gone.has(c.id))] } : model));
  parts.refreshBoard();
  if (!changed) void (because('own-act'), parts.refreshList(false));
}

/** The card an address names: by its id, or the id it had before it went to another computer. */
export const cardById = <T extends InboxCardWire>(cards: readonly T[] | undefined, id: string | null | undefined): T | null =>
  id ? (cards?.find((c) => c.id === id) ?? cards?.find((c) => inboxCardOldIds(c).includes(id)) ?? null) : null;
