/**
 * Multiple Inboxes: the sidebar's stars in one order across Inboxes. Each Inbox keeps its own pins (pins.json, in its
 * own order), so the order the person drags across Inboxes is kept beside them, in the first Inbox's folder:
 *
 *   inbox/pins-order.json   { v: 1, order: [thread ids] }, 0600, written whole (temp, then rename)
 *
 * written only while more than one Inbox store is open. The list and every pin write answer the same order: the threads
 * the file names first, in its order, then every other star in the order it was starred (a new star goes at the
 * bottom). An id no Inbox pins any more is skipped, and a thread starred again starts at the bottom again.
 *
 * With one Inbox (every person today, the switch off) nothing here reads or writes a file: the order is the store's own.
 */
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isInboxId, type InboxPin } from "@plannotator/core/inbox-types";
import { heldOnly, type InboxRouter } from "@plannotator/shared/inbox/stores";

export const INBOX_PINS_ORDER_FILE = "pins-order.json";

function readOrder(dir: string): string[] {
  try {
    const value = JSON.parse(readFileSync(join(dir, INBOX_PINS_ORDER_FILE), "utf8")) as { v?: unknown; order?: unknown } | null;
    if (!value || value.v !== 1 || !Array.isArray(value.order)) return [];
    return [...new Set(value.order.filter((id): id is string => isInboxId("msg", id)))];
  } catch {
    return [];
  }
}

function writeOrder(dir: string, order: readonly string[]): void {
  const file = join(dir, INBOX_PINS_ORDER_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ v: 1, order })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

/** Every Inbox's stars, each once (from the Inbox holding its thread), in the person's order. One Inbox: `first.pins()`. */
export function pinsInOrder(router: InboxRouter): readonly InboxPin[] {
  const all = router.everywhere("switcher");
  if (all.length === 1) return all[0]!.pins();
  const pins = all.flatMap((store) => heldOnly(router, store, [...store.pins()], (pin) => pin.thread_id));
  const rank = new Map(readOrder(router.first.dir).map((id, i) => [id, i]));
  return pins.sort((a, b) => (rank.get(a.thread_id) ?? Infinity) - (rank.get(b.thread_id) ?? Infinity) || a.pinned_at.localeCompare(b.pinned_at));
}

/** The order kept as `ids` (the stars as they show, top first). One Inbox: nothing kept. */
function keep(router: InboxRouter, ids: readonly string[]): void {
  if (router.everywhere("switcher").length === 1) return;
  writeOrder(router.first.dir, ids);
}

/**
 * Move up and Move down (`order`, after each Inbox ordered its own): the stars it names first, in that order, every other
 * star keeping its place after them, as one Inbox orders its own.
 */
export function pinsOrdered(router: InboxRouter, order: readonly string[]): void {
  if (router.everywhere("switcher").length === 1) return;
  const shown = pinsInOrder(router).map((pin) => pin.thread_id);
  const pinned = new Set(shown);
  const named = order.filter((id) => pinned.has(id));
  const first = new Set(named);
  keep(router, [...named, ...shown.filter((id) => !first.has(id))]);
}

/** A star put on or taken off thread `threadId`: it keeps no place, so starred again it goes to the bottom. */
export function pinChanged(router: InboxRouter, threadId: string): void {
  if (router.everywhere("switcher").length === 1) return;
  const order = readOrder(router.first.dir);
  if (order.includes(threadId)) keep(router, order.filter((id) => id !== threadId));
}

/** Unpin's Undo: thread `threadId` back at `index` of the stars as they show (clamped). */
export function pinRestored(router: InboxRouter, threadId: string, index: number): void {
  if (router.everywhere("switcher").length === 1) return;
  const others = pinsInOrder(router).map((pin) => pin.thread_id).filter((id) => id !== threadId);
  const at = Math.max(0, Math.min(index, others.length));
  keep(router, [...others.slice(0, at), threadId, ...others.slice(at)]);
}
