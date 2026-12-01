import type { InboxCardColumn, InboxCardWire } from '@plannotator/core/inbox-types';
import { apiPost } from '../../api';
import { inboxUrl } from '../../inboxUrl';

export interface MoveCardsAnswer {
  operation_id: string | null;
  /** The answer of an operation this Inbox already did (a retry): nothing was written again. */
  replayed: boolean;
  results: { id: string; status: 'moved' | 'unchanged'; from?: { column: InboxCardColumn; lane: string | null } }[];
  /** The cards that moved, as they are now. */
  cards: InboxCardWire[];
}

/**
 * Select, then Move: several of this Inbox's cards to one column in one request, all or none (`POST /api/inbox/cards/move`).
 * `operationId` makes a retry safe. A card already in the column comes back `unchanged`.
 */
export const moveCards = (cards: readonly string[], to: { column: InboxCardColumn; lane?: string }, operationId: string) =>
  apiPost<MoveCardsAnswer>(inboxUrl('/cards/move'), { cards: [...cards], ...to, operation_id: operationId });
