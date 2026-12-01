/**
 * Multiple Inboxes: the Board over every Inbox store. A card lives in one Inbox's store (a card whose only thread moved
 * went with it), so the Board reads the stores of the Inbox shown (`?inbox=`, as the list read), or every store when no
 * Inbox is named (the switch off, the phone, a linked computer). The first Inbox reads its own store and any store
 * whose Inbox is gone. Each card, tag and tagged thread is said once: a card caught in two stores mid-move is kept from
 * the store holding its thread, and a tagged thread is listed by its holder (`holds`).
 *
 * With one Inbox (every person today, the switch off) every reader is the first store's own call with the same
 * arguments: no card, order or field changes.
 */
import { inboxOf } from "@plannotator/core/inbox-inboxes";
import { inboxCardColumnIndex, type InboxCard, type InboxInitiative } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

/** The router the Board reads: an open store's Inbox id (`InboxStores.boxOf`). */
export type InboxBoardRouter = InboxRouter & { boxOf(store: InboxStore): string };

/** The stores of Inbox `shown` (the first: its own and any whose Inbox is not `live`), or every store when `shown` is null. */
export function boardStores(router: InboxBoardRouter, shown: string | null, live: ReadonlySet<string>): readonly InboxStore[] {
  const all = router.everywhere("switcher");
  if (shown === null) return all;
  return all.filter((store) => inboxOf(router.boxOf(store), live) === shown);
}

type CardFilter = Parameters<InboxStore["listCards"]>[0];

/**
 * The cards of `stores`, each once with the store it is read in, in the Board's order (one store: its own order).
 * `filter`: one for every store, or each store's own (a scope each Inbox names by its own project instances).
 */
export function boardCards(router: InboxRouter, stores: readonly InboxStore[], filter: CardFilter | ((store: InboxStore) => CardFilter)): { card: InboxCard; store: InboxStore }[] {
  const of = (store: InboxStore) => (typeof filter === "function" ? filter(store) : filter);
  if (stores.length === 1) return stores[0]!.listCards(of(stores[0]!)).map((card) => ({ card, store: stores[0]! }));
  const byId = new Map<string, { card: InboxCard; store: InboxStore }>();
  for (const store of stores)
    for (const card of store.listCards(of(store))) {
      const had = byId.get(card.id);
      // Mid-move a card is in two stores: the copy whose store holds its thread is the one said.
      if (!had || (!card.threads.some((id) => router.holds(had.store, id)) && card.threads.some((id) => router.holds(store, id)))) byId.set(card.id, { card, store });
    }
  return [...byId.values()].sort(
    (a, b) => inboxCardColumnIndex(a.card.column) - inboxCardColumnIndex(b.card.column) || b.card.moved_at.localeCompare(a.card.moved_at) || a.card.id.localeCompare(b.card.id),
  );
}

/** Every tag of `stores` (each Inbox keeps its own, by id), the first store's first; one store: its own `initiatives()`. */
export function boardTags(stores: readonly InboxStore[]): InboxInitiative[] {
  if (stores.length === 1) return stores[0]!.initiatives();
  const seen = new Set<string>();
  return stores.flatMap((store) => store.initiatives()).filter((tag) => !seen.has(tag.id) && !!seen.add(tag.id));
}

/** Each store's `initiativeThreads`, a thread listed by its holder only; one store: its own answer. */
export function boardTagThreads(
  router: InboxRouter,
  stores: readonly InboxStore[],
  options: Parameters<InboxStore["initiativeThreads"]>[0],
): Record<string, { threads: string[]; total: number }> {
  if (stores.length === 1) return stores[0]!.initiativeThreads(options);
  const out: Record<string, { threads: string[]; total: number }> = {};
  for (const store of stores)
    for (const [id, read] of Object.entries(store.initiativeThreads(options))) {
      if (id in out) continue;
      const threads = read.threads.filter((thread) => router.holds(store, thread));
      const total = read.total - (read.threads.length - threads.length);
      if (total > 0) out[id] = { threads, total };
    }
  return out;
}
