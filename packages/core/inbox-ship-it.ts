/**
 * Ship it on a thread: the person approves and the agent gets it shipped (usually merged), whatever the thread is
 * about. One press in the thread's foot (or New message's Ship it) sends the agent `SHIP_IT_INSTRUCTION` as the
 * person's reply and sets `ship_it` on the root; the Inbox then reminds that session every `SHIP_IT_REMIND_MS` until it
 * says, with `thread_pulls` `ship`, that it shipped (`merged`: the thread is archived) or that it is stuck (the thread
 * waits on the person). Server: packages/server/inbox-ship-it.ts. Every word an agent reads: inbox-ship-words.ts.
 * Pure, for the server, the window and the tests.
 */
import { inboxSectionWaitsOnPerson, inboxRowArchived, isInboxNote, type InboxListRow, type InboxMessage, type InboxSectionId, type InboxShipIt } from "./inbox-types";

/**
 * How often the shipping agent is reminded: 5 minutes, the low end of the owner's "every five to ten minutes"
 * ("reminders are absolutely critical"). A reminder waits while the one before it is not delivered yet, so a busy or
 * sleeping agent finds one reminder, never a pile.
 */
export const SHIP_IT_REMIND_MS = 5 * 60_000;

/** Simple list's folded pile of threads shipping and waiting on nobody, between Snoozed and Done (the window's listView.ts). */
export const INBOX_SHIPPING_BAND = { id: "shipping", label: "Shipping" } as const;

/** The `ship_note.ship` of a thread's Ship it notes (never a pull request ship's id). */
export const shipItNoteOf = (threadId: string): string => `ship-it:${threadId}`;

/** A Ship it note (a reminder, or the line saying it is off), not a pull request ship's. */
export const isShipItNote = (message: { ship_note?: { ship: string } | null }): boolean => !!message.ship_note?.ship.startsWith("ship-it:");

/**
 * A saved reaction that means Ship it: one the person named "Ship it", or 🚢 with no name. Saved reactions are the
 * person's own (only 👍 is built in), so the name is its identity. Reacting with it ships the thread as the button does
 * (server inbox.ts, the ack route), and its own words are never sent (store `settleAcks`, `not_sent: "shipping"`).
 */
export function isShipItReaction(reaction: { emoji: string; label?: string; skill?: string } | null | undefined): boolean {
  if (!reaction || reaction.skill) return false;
  const label = reaction.label?.trim().replace(/[.!]+$/, "").replace(/\s+/g, " ").toLowerCase();
  return label ? label === "ship it" : reaction.emoji.replace(/️/g, "") === "🚢";
}

/** Ship it is on: pressed, not turned off, not shipped yet. */
export function shipItOn(shipIt: InboxShipIt | null | undefined): shipIt is InboxShipIt {
  return !!shipIt && !shipIt.shipped;
}

type Said = Pick<InboxMessage, "author" | "created_at"> & Parameters<typeof isInboxNote>[0];

/** The agent said it is stuck, and the person has written nothing in the thread since: it waits on them. */
export function shipItWaiting(shipIt: InboxShipIt | null | undefined, messages: readonly Said[]): boolean {
  const stuck = shipItOn(shipIt) ? shipIt.stuck : null;
  if (!stuck) return false;
  return !messages.some((m) => m.author.kind === "person" && !isInboxNote(m) && m.created_at > stuck.at);
}

/**
 * Where a Ship it row sits. A row that waits on the person (an agent asks, stops or holds on them) stays where it is,
 * as any thread that needs them. Otherwise, stuck: Waiting on you; shipping: Quiet. An archived thread stays archived.
 */
export function inboxSectionWhileShipping(row: Pick<InboxListRow, "section" | "resolved_at" | "back_from_archive">, waiting: boolean): InboxSectionId {
  if (inboxRowArchived(row) || inboxSectionWaitsOnPerson(row.section)) return row.section;
  return waiting ? "waiting" : "quiet";
}
