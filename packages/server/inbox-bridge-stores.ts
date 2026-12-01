/**
 * What the agent connections' routes in inbox.ts (the bridge poll, its `delivered` and `send_now_failed` events, the
 * T3 claims, the busy-session auto send, Tidy's withdrawn wakes) and the launch tips read and write, with multiple
 * Inboxes (shared/inbox/stores.ts): an item's record in the Inbox holding it, and what a session is owed or was ever
 * started in every Inbox.
 *
 * With one Inbox every call is the first store's own call, with the same arguments, in the same order.
 */

import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxStopNoticeReply } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { heldOnly, type InboxRouter } from "@plannotator/shared/inbox/stores";
import { INBOX_TIDY_WITHDRAWN_HOST, inboxTidyIsStepsOnly, inboxTidyStepsOnlyWakes } from "@plannotator/shared/inbox/tidy";

/** The store a delivery id is recorded in: a stop notice's id (a hand-off notice) is its reply's. */
export function deliveryStoreOf(stores: InboxRouter, id: string): InboxStore {
  return stores.forMessage(inboxStopNoticeReply(id) ?? id);
}

/** The stored item `id` (a reply, a message, a note), in the Inbox holding it; null for a far wake's or stop notice's id. */
export function bridgeHeldMessage(stores: InboxRouter, id: string): InboxMessage | null {
  return stores.forMessage(id).message(id);
}

/** Send now could not go into the running turn: the item reads as queued again, in its own Inbox. */
export function bridgeClearDeliverNow(stores: InboxRouter, id: string, session: string): InboxMessage {
  return deliveryStoreOf(stores, id).clearDeliverNow(id, session);
}

/** The item entered the session as a turn: recorded in its own Inbox. */
export function bridgeRecordDelivery(stores: InboxRouter, id: string, by: Parameters<InboxStore["recordDelivery"]>[1]): InboxMessage {
  return deliveryStoreOf(stores, id).recordDelivery(id, by);
}

/** The ids every Inbox handed `session` for a send in flight (the T3 wake's), the first Inbox's first. */
export function handedToAnywhere(stores: InboxRouter, session: string): string[] {
  const every = stores.everywhere("wake");
  if (every.length === 1) return stores.first.handover.handedTo(session);
  // Each id once: mid-move a message is in two stores, and a move carries its hand-offs (move.ts).
  return [...new Set(every.flatMap((one) => one.handover.handedTo(session)))];
}

/** A poll handed `items` to `session`: each Inbox notes its own. */
export function askedWhereHeld(stores: InboxRouter, items: InboxMessage[], session: string): void {
  if (stores.everywhere("wake").length === 1) return stores.first.handover.asked(items, session);
  const byStore = new Map<InboxStore, InboxMessage[]>();
  for (const item of items) {
    const own = stores.forMessage(item.id);
    (byStore.get(own) ?? byStore.set(own, []).get(own)!).push(item);
  }
  for (const [own, mine] of byStore) own.handover.asked(mine, session);
}

/** The id an item is delivered under for `session` (its stop notice's, once handed away), read in its own Inbox. */
export function deliveryIdWhereHeld(stores: InboxRouter, item: InboxMessage, session: string): string {
  return stores.forMessage(item.id).deliveryIdOf(item, session);
}

/** A busy session's items that waited long enough go in by themselves: what it is owed in every Inbox. */
export function autoSendDueEverywhere(stores: InboxRouter, session: string, options: Parameters<InboxStore["autoSendDue"]>[1]): InboxMessage[] {
  return stores.everywhere("wake").flatMap((one) => heldOnly(stores, one, one.autoSendDue(session, options), (item) => item.thread_id));
}

/** Every Inbox's launched roots, the first's first; mid-move each once, as its holder reads it. */
export function launchedRootsEverywhere(stores: InboxRouter): InboxMessage[] {
  const every = stores.everywhere("clock");
  return every.length === 1 ? stores.first.launchedRoots() : every.flatMap((one) => heldOnly(stores, one, one.launchedRoots(), (m) => m.thread_id));
}

/** Every Inbox's routine run launches, the first's first; mid-move each once, as its holder reads it. */
export function scheduledRunLaunchesEverywhere(stores: InboxRouter): InboxMessage[] {
  const every = stores.everywhere("clock");
  return every.length === 1 ? stores.first.scheduledRunLaunches() : every.flatMap((one) => heldOnly(stores, one, one.scheduledRunLaunches(), (m) => m.thread_id));
}

/** A routine was ever made in any Inbox. */
export function scheduledEverMadeAnywhere(stores: InboxRouter): boolean {
  return stores.everywhere("clock").some((one) => one.scheduledEverMade());
}

/**
 * A Tidy wake that listed only steps, not yet delivered, once steps are off: withdrawn, so no turn goes out
 * (amendment 2: turning the switch off stops a Tidy that is already running). Recorded delivered by the Inbox
 * itself (`INBOX_TIDY_WITHDRAWN_HOST`): no connection, wake or next call hands it, and the run reads "nothing".
 * Every such wake when the switch turns off (in every Inbox); and one at a time (`withdrawnTidy`) as a poll or an MCP
 * next call is about to hand it (a switch turned off in config.json by hand), so the off state scans nothing more per
 * poll. Each note is withdrawn in the Inbox holding it.
 */
export function createInboxTidyWithdraw(deps: { stores: InboxRouter; stepsOn: () => boolean }) {
  const { stores, stepsOn } = deps;
  const withdraw = (note: InboxMessage) => {
    try {
      // Never `recordDelivery`: that would settle the person's earlier replies in the thread as read.
      stores.forMessage(note.id).recordTidyWithdrawn(note.id, INBOX_TIDY_WITHDRAWN_HOST);
    } catch {
      // Gone or no longer this session's: nothing to withdraw.
    }
  };
  const withdrawStepsOnlyTidies = () => {
    // Mid-move a thread is in two stores: its note is withdrawn once, in its holder.
    if (!stepsOn()) for (const one of stores.everywhere("wake")) for (const note of heldOnly(stores, one, [...inboxTidyStepsOnlyWakes(one)], (item) => item.thread_id)) withdraw(note);
  };
  /** Whether a pending item is a steps-only Tidy wake with steps off; if so, it is withdrawn now. */
  const withdrawnTidy = (item: InboxMessage): boolean => {
    if (!item.tidy?.wake || !inboxTidyIsStepsOnly(item.body) || stepsOn()) return false;
    withdraw(item);
    return true;
  };
  return { withdrawStepsOnlyTidies, withdrawnTidy };
}
