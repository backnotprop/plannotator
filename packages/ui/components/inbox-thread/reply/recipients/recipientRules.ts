/**
 * Who gets the reply (approval "inbox-reply-recipient", option E): the pure rules behind the chip at the start of the
 * reply's words (approval "inbox-reply-target-chip") and a phone's sheet. The chip and its list are ReplyRecipient.tsx.
 * The rules that read the Inbox's own data (its live list, its threads) stay in the Inbox (`replyRecipients.ts`).
 */
import { INBOX_REPLY_DRAFT_RECIPIENTS_MAX } from '@plannotator/core/inbox-types';
import type { RecipientRow, RecipientState } from '../types';

/** Whether a session can take the reply alone: it wrote here (the reply answers its message), or `to` reaches it (live). */
export function canTakeAlone(state: RecipientState, wroteHere: boolean): boolean {
  return wroteHere || (state !== 'ended' && state !== 'reader');
}

/**
 * The most agents one reply goes to: the one it answers and as many tags as a reply takes. Counted with the
 * agents typed with `@` in the box, so ticks never take a Send past its tags.
 */
export const RECIPIENTS_MAX = INBOX_REPLY_DRAFT_RECIPIENTS_MAX;

/**
 * A tap on a circle: that agent too (while under the most), or (already in, and not the only one) not any more.
 * The first recipient stays one that can take the reply alone (`alone`): taking it away moves the next such one
 * first, and with none left the tap does nothing.
 */
export function toggleRecipient(current: readonly string[], session: string, max: number = RECIPIENTS_MAX, alone: (session: string) => boolean = () => true): string[] {
  if (!current.includes(session)) return current.length < max ? [...current, session] : [...current];
  if (current.length <= 1) return [...current];
  return aimable(current.filter((id) => id !== session), alone) ?? [...current];
}

/** The choice with a recipient that can take the reply alone first, or null when it has none. */
export function aimable(pick: readonly string[], alone: (session: string) => boolean): string[] | null {
  const lead = pick.find(alone);
  return lead === undefined ? null : [lead, ...pick.filter((id) => id !== lead)];
}

/**
 * Whether a circle can be ticked: an ended agent, or one on an older Plannotator, can't be a second recipient,
 * and none can once the reply goes to the most it takes (`chosen`: everyone it goes to, typed tags too). `rows`: the
 * list, for its start row.
 */
export function canAddRecipient(row: RecipientRow, chosen: readonly string[], rows: readonly RecipientRow[] = [], max: number = RECIPIENTS_MAX): boolean {
  if (chosen.includes(row.session)) return true;
  // A new session in place of an ended one takes the reply alone: never a second recipient, nor joined by one. "Start
  // a new one" (`adds`) is the opposite: always beside the others, once.
  if ((row.start && !row.adds) || rows.some((r) => r.start && !r.adds && chosen.includes(r.session))) return false;
  if (row.start?.choose) return true;
  return row.state !== 'ended' && row.state !== 'old' && chosen.length < max;
}
