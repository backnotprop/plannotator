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
import { inboxCardColumnIndex, inboxInitiativeNameKey, inboxTagLookOf, type InboxCard, type InboxCardWire, type InboxInitiative, type InboxTagLook } from "@plannotator/core/inbox-types";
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

/**
 * The tags of `stores` as the person sees them (plan §2.3): each Inbox keeps its own, by id, but a live name is one tag
 * across Inboxes, as the first store to keep it has it (its id and spelling), in the colour today's look rule picks
 * among them (`inboxTagLookOf`, as across linked machines); a deleted tag stays its own, by id. `idOf`: the shown id
 * of any store's tag id. One store: its own `initiatives()`, each with its own look, `idOf` the id itself.
 */
export function tagsByName(stores: readonly InboxStore[]): { tags: { tag: InboxInitiative; store: InboxStore; look: InboxTagLook | undefined }[]; idOf: (id: string) => string } {
  if (stores.length === 1) return { tags: stores[0]!.initiatives().map((tag) => ({ tag, store: stores[0]!, look: stores[0]!.tagLook(tag.id) })), idOf: (id) => id };
  type Entry = { tag: InboxInitiative; store: InboxStore; look: InboxTagLook | undefined; held: Parameters<typeof inboxTagLookOf>[0][number][] };
  const byKey = new Map<string, Entry>();
  // Each store's tag id to the id shown for it.
  const shown = new Map<string, string>();
  const out: Entry[] = [];
  for (const store of stores)
    for (const tag of store.initiatives()) {
      if (shown.has(tag.id)) continue;
      const look = store.tagLook(tag.id);
      const key = tag.deleted_at === null ? inboxInitiativeNameKey(tag.name) : "";
      const named = key ? byKey.get(key) : undefined;
      shown.set(tag.id, named?.tag.id ?? tag.id);
      if (named) {
        named.held.push({ machine: store.dir, created_at: tag.created_at, look });
        continue;
      }
      const entry = { tag, store, look, held: [{ machine: store.dir, created_at: tag.created_at, look }] };
      if (key) byKey.set(key, entry);
      out.push(entry);
    }
  for (const entry of byKey.values()) if (entry.held.length > 1) entry.look = inboxTagLookOf(entry.held);
  return { tags: out.map(({ tag, store, look }) => ({ tag, store, look })), idOf: (id) => shown.get(id) ?? id };
}

/** Every tag of `stores` as one set (`tagsByName`), the first store's first; one store: its own `initiatives()`. */
export function boardTags(stores: readonly InboxStore[]): InboxInitiative[] {
  if (stores.length === 1) return stores[0]!.initiatives();
  return tagsByName(stores).tags.map(({ tag }) => tag);
}

/** The cards of `stores` on the wire (`boardCards`), each card's tag read as its shown tag (`tagsByName`). */
export function boardCardWires(router: InboxRouter, stores: readonly InboxStore[], filter: CardFilter): InboxCardWire[] {
  const read = boardCards(router, stores, filter);
  if (stores.length === 1) return read.map(({ card, store }) => store.cardWire(card));
  const { idOf } = tagsByName(stores);
  return read.map(({ card, store }) => {
    const wire = store.cardWire(card);
    return wire.initiative ? { ...wire, initiative: idOf(wire.initiative) } : wire;
  });
}

/**
 * Each store's `initiativeThreads`, under the shown tag of its name (`tagsByName`), a thread listed by its holder only,
 * the first store's first; one store: its own answer.
 */
export function boardTagThreads(
  router: InboxRouter,
  stores: readonly InboxStore[],
  options: Parameters<InboxStore["initiativeThreads"]>[0],
): Record<string, { threads: string[]; total: number }> {
  if (stores.length === 1) return stores[0]!.initiativeThreads(options);
  const { idOf } = tagsByName(stores);
  const out: Record<string, { threads: string[]; total: number }> = {};
  const limit = options?.limit ?? Infinity;
  for (const store of stores)
    for (const [id, read] of Object.entries(store.initiativeThreads({ ...options, linked: (own) => options?.linked?.(idOf(own)) }))) {
      const threads = read.threads.filter((thread) => router.holds(store, thread));
      const total = read.total - (read.threads.length - threads.length);
      if (total <= 0) continue;
      const shown = idOf(id);
      const had = out[shown];
      out[shown] = had ? { threads: [...had.threads, ...threads].slice(0, limit), total: had.total + total } : { threads, total };
    }
  return out;
}
