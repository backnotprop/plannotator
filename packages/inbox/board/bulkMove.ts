/**
 * The Board's bulk move (select mode, like the Pull requests board's): the picks go to one column together, every
 * one or none (`POST /api/inbox/cards/move`, store.moveCards), with the window's toast and its Undo after. The rules
 * are here, pure, so a test reads them without a page.
 */
import { INBOX_CARD_COLUMN_LABELS, type InboxCardColumn, type InboxCardWire } from '@plannotator/core/inbox-types';
import { InboxApiError, post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { farMachine } from './farCards';
import { cardUndoStillApplies } from './model';

/** Where the picks can go: the five Board columns, in the Board's order (never Cancelled, which takes a reason). */
export const MOVE_TO_COLUMNS: readonly InboxCardColumn[] = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];

export interface CardMoveAsk {
  card: string;
  column: InboxCardColumn;
}

/**
 * The bulk route on the machine whose Board holds the cards (null: this Inbox; a linked machine's through its forward,
 * held there while it sleeps, as one card's move is): every card named, as it is now, in the order asked.
 */
export async function postCardMoves(moves: readonly CardMoveAsk[], machine: string | null): Promise<InboxCardWire[]> {
  return (await post<{ cards: InboxCardWire[] }>(inboxUrl('/cards/move', undefined, machine), { moves: moves.map((m) => ({ card: m.card, column: m.column })) })).cards;
}

const cardsWord = (n: number) => (n === 1 ? '1 card' : `${n} cards`);

/**
 * Why the picks cannot go together before anything is sent, or null when they can. Each computer keeps its own
 * cards, and only one computer's store can move them all or none: picks on two computers move one computer at a time.
 */
export function bulkMoveRefusal(picks: readonly InboxCardWire[], machineNames: ReadonlyMap<string, string>): string | null {
  const machines = [...new Set(picks.map((card) => farMachine(card)))];
  if (machines.length <= 1) return null;
  const name = (machine: string | null) => (machine === null ? 'this computer' : (machineNames.get(machine) ?? 'another computer'));
  const [a, b] = machines;
  return `None of the ${cardsWord(picks.length)} moved: some are on ${name(a!)} and some on ${name(b!)}. Move each computer’s cards on their own.`;
}

/** The one line when the route refused: nothing moved, and why when the answer names a card. */
export function bulkMoveFailed(picks: readonly InboxCardWire[], cause: unknown): string {
  const none = picks.length === 1 ? `“${picks[0]!.title}” did not move.` : `None of the ${cardsWord(picks.length)} moved.`;
  if (cause instanceof InboxApiError && cause.code === 'card_not_found') {
    const gone = picks.find((card) => cause.message.includes(card.id));
    if (gone) return `${none.replace(/\.$/, '')}: “${gone.title}” is no longer on the Board.`;
  }
  return `${none} Try again.`;
}

/** The toast after a bulk move, with Undo: "Moved to In review · 3 cards". */
export function bulkMoveToast(moved: number, column: InboxCardColumn): { lead: string; detail: string } {
  return { lead: `Moved to ${INBOX_CARD_COLUMN_LABELS[column]}`, detail: cardsWord(moved) };
}

/** What the live region says after a bulk move. */
export function bulkMoveSaid(moved: number, column: InboxCardColumn): string {
  return `Moved ${cardsWord(moved)} to ${INBOX_CARD_COLUMN_LABELS[column]}.`;
}

/** The cards a bulk move changed (a card already in that column was left as it was): Undo puts back only these. */
export function bulkMoved(before: readonly InboxCardWire[], after: readonly InboxCardWire[]): { was: InboxCardWire; now: InboxCardWire }[] {
  const by = new Map(after.map((card) => [card.id, card]));
  return before.flatMap((was) => {
    const now = by.get(was.id);
    return now && now.column !== was.column ? [{ was, now }] : [];
  });
}

/**
 * Undo, as the card menu's Undo: every card must still be where the move put it (`cardUndoStillApplies`), or nothing
 * is sent and the toast names the first that moved since. Otherwise one bulk move puts each back in its own column.
 */
export function bulkUndoPlan(
  moved: readonly { was: InboxCardWire; now: InboxCardWire }[],
  current: readonly InboxCardWire[],
): { moves: CardMoveAsk[] } | { since: InboxCardWire } {
  for (const { now } of moved) {
    if (!cardUndoStillApplies(now, current.find((c) => c.id === now.id) ?? null)) return { since: now };
  }
  return { moves: moved.map(({ was }) => ({ card: was.id, column: was.column })) };
}

/**
 * A pick, as the Pull requests board picks: a plain click flips one card; a shift-click picks every card between the
 * last one clicked and this one, in the order on screen.
 */
export function pickCards(picked: ReadonlySet<string>, order: readonly string[], anchor: string | null, id: string, range: boolean): Set<string> {
  const next = new Set(picked);
  const a = anchor ? order.indexOf(anchor) : -1;
  const b = order.indexOf(id);
  if (range && a >= 0 && b >= 0) for (const key of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(key);
  else if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
