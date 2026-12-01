/**
 * Multiple Inboxes: what the server reads across every Inbox store outside an agent's call (the phone's badge, the
 * Undo-window settles a stop interrupted). With one Inbox each rule is that store's own answer, the same array, so
 * nothing read or written changes (`stores-bytes.test.ts`).
 */
import type { InboxListRow } from "@plannotator/core/inbox-types";
import { heldOnly, type InboxRouter, type InboxStoresWhy } from "@plannotator/shared/inbox/stores";
import { newestFirst } from "./inbox-mcp-route";

/** Every Inbox's list rows as one list, newest activity first (the list's own order); one Inbox: its `listRows()`. */
export function everyInboxRows(router: InboxRouter, why: InboxStoresWhy): InboxListRow[] {
  return newestFirst(router.everywhere(why).map((store) => heldOnly(router, store, store.listRows(), (row) => row.thread_id)));
}
