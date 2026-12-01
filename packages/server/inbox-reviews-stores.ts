/**
 * Multiple Inboxes: the Reviews page over every Inbox store. A thread moved into another Inbox lives in that Inbox's
 * store, so its review card is read there: each store keeps its own review index (inbox-reviews.ts, rebuilt only when
 * that store changes), and the page reads them all through the router's de-dup rule (`heldOnly`: a thread caught in
 * two stores mid-move is listed once, by its holder). No Inbox named: every Inbox's rows, merged. An Inbox named
 * (`?inbox=`, as the list read): a row with a thread shows in that thread's Inbox; a PR no thread owns shows in each
 * Inbox whose store keeps a project on its repository.
 *
 * With one Inbox (every person today, the switch off) `threads()` is the first store's own index answer, the same
 * array, and the rows are not filtered.
 */
import { inboxOf } from "@plannotator/core/inbox-inboxes";
import { inboxPullRepoKey, type InboxReviewRow } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { heldOnly, type InboxRouter } from "@plannotator/shared/inbox/stores";
import { createInboxReviewIndex, type InboxReviewIndex } from "./inbox-reviews";

/** One review index per store (each made on its first read), read as one. */
export function createInboxReviewIndexes(router: InboxRouter): InboxReviewIndex {
  const indexes = new Map<InboxStore, InboxReviewIndex>();
  const indexOf = (store: InboxStore): InboxReviewIndex => {
    let index = indexes.get(store);
    if (!index) indexes.set(store, (index = createInboxReviewIndex(store)));
    return index;
  };
  return {
    threads() {
      const all = router.everywhere("switcher");
      if (all.length === 1) return indexOf(all[0]!).threads();
      return all.flatMap((store) => heldOnly(router, store, [...indexOf(store).threads()], (thread) => thread.thread_id));
    },
  };
}

/**
 * The Reviews rows of the Inbox shown, or every row when none is (`shown` null). `inboxOfThread`: the one rule for a
 * thread's Inbox (inbox-inboxes.ts). `keepsRepo`: whether Inbox `inbox`'s store keeps a project on repository `key`
 * (`inboxPullRepoKey`).
 */
export function reviewRowsIn(
  rows: InboxReviewRow[],
  shown: string | null,
  inboxOfThread: (threadId: string) => string,
  keepsRepo: (inbox: string, key: string) => boolean,
): InboxReviewRow[] {
  if (shown === null) return rows;
  return rows.filter((row) =>
    row.thread_id !== null ? inboxOfThread(row.thread_id) === shown : row.stacks.some((stack) => keepsRepo(shown, inboxPullRepoKey(stack.host, stack.repo))),
  );
}

/**
 * Whether Inbox `inbox` keeps one of `projectIds`: a project instance in a store that reads as that Inbox (the first
 * Inbox reads its own store and any store whose Inbox is not live: `live`, the live Inbox ids).
 */
export function inboxKeepsProject(router: InboxRouter & { boxOf(store: InboxStore): string }, inbox: string, projectIds: readonly string[], live: ReadonlySet<string>): boolean {
  if (projectIds.length === 0) return false;
  return router.everywhere("switcher").some((store) => inboxOf(router.boxOf(store), live) === inbox && projectIds.some((id) => store.project(id) !== null));
}
