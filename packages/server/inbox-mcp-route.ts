/**
 * Multiple Inboxes: an agent's call about one thread runs on that thread's own Inbox store.
 *
 * A tool handler that names a thread or a message (send_message's reply_to, read_thread, resolve_message,
 * snooze_thread, steps, thread_pulls, the guide tools) swaps the context's `store` for the store holding that id.
 * With one Inbox, or an id no Inbox holds (a new thread, a far id), the store is the first, the context the same
 * object: every call runs exactly as before.
 */
import { inboxStopNoticeReply } from "@plannotator/shared/inbox/connection";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

export interface InboxRoutedContext {
  /** The first Inbox's store; a call about one thread runs on that thread's own store (`stores`). */
  store: InboxStore;
  /** Every Inbox (multiple Inboxes, shared/inbox/stores.ts). Absent: `store` alone. */
  stores?: InboxRouter;
}

/**
 * The store a call about `id` (a thread or message id; a stop notice's id as its reply's) reads and writes: the
 * Inbox holding it, else the first (a new thread, a far id, an id no Inbox holds: the first answers as before).
 */
export function storeOfId(context: InboxRoutedContext, id: unknown): InboxStore {
  if (!context.stores || typeof id !== "string" || !id.trim()) return context.store;
  const trimmed = id.trim();
  const own = inboxStopNoticeReply(trimmed) ?? trimmed;
  return context.stores.ofMessage(own) ?? context.stores.ofMessage(trimmed) ?? context.store;
}

/**
 * The first Inbox's folder: where the person's drawings (markups) are, whichever Inbox holds the thread. With no
 * `stores`, `store`'s own.
 */
export function firstInboxDir(context: InboxRoutedContext): string {
  return (context.stores?.first ?? context.store).dir;
}

/** `context` with `store` set to `store`: the same object when it already is. */
export function onStore<C extends InboxRoutedContext>(context: C, store: InboxStore): C {
  return store === context.store ? context : { ...context, store };
}

/** `context` on the store of `id` (`storeOfId`). */
export function onStoreOf<C extends InboxRoutedContext>(context: C, id: unknown): C {
  return onStore(context, storeOfId(context, id));
}

/**
 * The ids `ids` (projects of store `from`, each with its combined group) name in store `one`: the same id where `one`
 * holds it, and `one`'s instance of the same folder (a project gets an instance of its own in each Inbox it is in),
 * each with `one`'s own group. Null (every project) stays null; `one === from`: `ids` itself.
 */
export function projectIdsIn(one: InboxStore, from: InboxStore, ids: ReadonlySet<string> | null): ReadonlySet<string> | null {
  if (ids === null || one === from) return ids;
  const out = new Set<string>();
  for (const id of ids) {
    const root = from.project(id)?.root;
    for (const own of [one.project(id), root ? one.projectByRoot(root) : null]) if (own) for (const member of one.projectGroup(own.id)) out.add(member);
  }
  return out;
}

/** Rows read from each store, as one list in a store's own order (newest activity first); one store: its own rows. */
export function newestFirst<R extends { last_at: string; thread_id: string }>(lists: readonly R[][]): R[] {
  if (lists.length === 1) return lists[0]!;
  return lists.flat().sort((a, b) => b.last_at.localeCompare(a.last_at) || b.thread_id.localeCompare(a.thread_id));
}

/** Every store an agent reads (every Inbox), the first first; `[store]` with no router. */
export function agentStores(context: InboxRoutedContext): readonly InboxStore[] {
  return context.stores?.everywhere("agent") ?? [context.store];
}
