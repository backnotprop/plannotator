/**
 * The Board's bulk move (select mode, like the Pull requests board's): the picks go to one column together, every
 * one or none (`POST /api/inbox/cards/move`, store.moveCards; an older linked computer, card by card), with the
 * window's toast and its Undo after. The rules and their words are here, so a test reads them without a page.
 */
import { INBOX_CARD_COLUMN_LABELS, type InboxCardColumn, type InboxCardWire } from '@plannotator/core/inbox-types';
import { InboxApiError, InboxHeldError, get, post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { farMachine } from './farCards';
import { cardUndoStillApplies } from './model';

/**
 * Where the picks can go with the default columns: the five, in the Board's order (never Cancelled, which takes a
 * reason). Move to lists the person's columns (boardColumns.tsx); these are what they start as.
 */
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

/** Linked computers whose Inbox has no `cards/move` (an older one: its door answers `device_route_not_found`). */
const oneByOne = new Set<string>();
/** Tests only: forget which computers are older. */
export const forgetOlderComputers = () => oneByOne.clear();

/** What a bulk move did: the cards that answered, as they are now, and why not every move went (null: every one did). */
export interface MovesSent {
  cards: InboxCardWire[];
  error: unknown;
}

/**
 * Send the moves to the computer that holds the cards. The bulk route moves every one or none; an older linked
 * computer without it gets each card's own move (the card menu's), all of them sent, so the person sees the same
 * thing. A bulk move that failed after the checks (a disk write) may have moved some: the cards are read back, so
 * the window says which moved rather than "none". Throws when nothing was written (a refusal) or the move is held.
 */
export async function sendCardMoves(moves: readonly CardMoveAsk[], machine: string | null): Promise<MovesSent> {
  if (machine === null || !oneByOne.has(machine)) {
    try {
      return { cards: await postCardMoves(moves, machine), error: null };
    } catch (cause) {
      const older = machine !== null && cause instanceof InboxApiError && cause.code === 'device_route_not_found';
      if (!older && cause instanceof InboxApiError && cause.status < 500) throw cause;
      if (!older) return { cards: await readBack(moves, machine, cause), error: cause };
      oneByOne.add(machine);
    }
  }
  const cards: InboxCardWire[] = [];
  let error: unknown = null;
  let held: InboxHeldError | null = null;
  for (const m of moves) {
    try {
      cards.push((await post<{ card: InboxCardWire }>(inboxUrl(`/cards/${encodeURIComponent(m.card)}`, undefined, machine), { op: 'move', column: m.column })).card);
    } catch (cause) {
      if (cause instanceof InboxHeldError) held ??= cause;
      else error ??= cause;
    }
  }
  // Every move held for an asleep computer: the clock toast, as for one card.
  if (held && cards.length === 0 && error === null) throw held;
  return { cards, error };
}

/** The cards asked, read again: those now in the column asked for. A read that fails leaves the first failure as it was. */
async function readBack(moves: readonly CardMoveAsk[], machine: string | null, cause: unknown): Promise<InboxCardWire[]> {
  const read = await Promise.allSettled(moves.map((m) => get<{ card: InboxCardWire }>(inboxUrl(`/cards/${encodeURIComponent(m.card)}`, undefined, machine))));
  if (read.some((answer) => answer.status === 'rejected')) throw cause;
  return read.flatMap((answer, i) => (answer.status === 'fulfilled' && answer.value.card.column === moves[i]!.column ? [answer.value.card] : []));
}

const cardsWord = (n: number) => (n === 1 ? '1 card' : `${n} cards`);

/**
 * Why the picks cannot go together before anything is sent, or null when they can. Each computer keeps its own
 * cards, and only one computer's store can move them all or none: picks on two computers move one computer at a time.
 */
export function bulkMoveRefusal(picks: readonly InboxCardWire[], machineNames: ReadonlyMap<string, string>): string | null {
  const machines = [...new Set(picks.map((card) => farMachine(card)))];
  if (machines.length <= 1) return null;
  const names = machines.map((machine) => (machine === null ? 'this computer' : (machineNames.get(machine) ?? 'another computer')));
  const some = names.map((name) => `some on ${name}`);
  return `None of the ${cardsWord(picks.length)} moved: ${some.slice(0, -1).join(', ').replace(/^some on/, 'some are on')} and ${some.at(-1)}. Move each computer’s cards on their own.`;
}

/** The one line when the route refused: nothing moved, and why when the answer names a card. */
export function bulkMoveFailed(picks: readonly InboxCardWire[], cause: unknown): string {
  const one = picks.length === 1 ? picks[0]! : null;
  if (cause instanceof InboxApiError && cause.code === 'card_not_found') {
    const gone = picks.find((card) => cause.message.includes(card.id));
    if (gone && one) return `“${gone.title}” is no longer on the Board.`;
    if (gone) return `None of the ${cardsWord(picks.length)} moved: “${gone.title}” is no longer on the Board.`;
  }
  return one ? `“${one.title}” did not move. Try again.` : `None of the ${cardsWord(picks.length)} moved. Try again.`;
}

/**
 * Some moved and some did not (an older computer's one-by-one moves, or a write that failed part way): which, in one
 * line. `column`: where they went; null: back where they were (Undo).
 */
export function bulkMovePartial(moved: number, left: readonly InboxCardWire[], column: InboxCardColumn | null, name: string | null = column && INBOX_CARD_COLUMN_LABELS[column]): string {
  const where = name ? ` to ${name}` : ' back';
  const rest = left.length === 1 ? `“${left[0]!.title}” did not.` : `${left.length} did not.`;
  return `${moved} of the ${cardsWord(moved + left.length)} moved${where}; ${rest} Try again.`;
}

/** The toast after a bulk move, with Undo: "Moved to In review · 3 cards". `name`: the person's column's. */
export function bulkMoveToast(moved: number, column: InboxCardColumn, name: string = INBOX_CARD_COLUMN_LABELS[column]): { lead: string; detail: string } {
  return { lead: `Moved to ${name}`, detail: cardsWord(moved) };
}

/** Every pick was already in the column: nothing was sent, and the toast says so (no Undo: nothing changed). */
export function bulkAlreadyToast(picks: number, column: InboxCardColumn, name: string = INBOX_CARD_COLUMN_LABELS[column]): { lead: string; detail: string } {
  return { lead: `Already in ${name}`, detail: cardsWord(picks) };
}

/** What the live region says after a bulk move (only where no toast says it). */
export function bulkMoveSaid(moved: number, column: InboxCardColumn, name: string = INBOX_CARD_COLUMN_LABELS[column]): string {
  return moved === 0 ? `Already in ${name}.` : `Moved ${cardsWord(moved)} to ${name}.`;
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
