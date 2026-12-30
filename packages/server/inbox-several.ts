/** What the window's reads say about Inboxes once there are several (docs/agent-guides/inbox-several.md). With one, nothing. */
import type { InboxListRow, InboxReviewRow } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID, type InboxBoxId, type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** Each row with the Inbox its thread is in. */
export function rowsWithInbox(store: InboxStore, rows: InboxListRow[]): InboxListRow[] {
  return store.inboxes.places.active() ? rows.map((row) => ({ ...row, inbox: store.inboxes.inboxOf(row.thread_id) })) : rows;
}

/** A review is where its thread is; a pull request with no thread, wherever its projects have threads, else in the first. */
export function reviewRowsIn(store: InboxStore, inbox: InboxScope, rows: InboxReviewRow[], projectsByRepo: ReadonlyMap<string, readonly string[]>): InboxReviewRow[] {
  if (inbox === "all") return rows;
  const known = new Map<string, ReadonlySet<InboxBoxId>>();
  const homes = (project: string) => {
    const found = known.get(project) ?? new Set(store.threadsOf(project, "all").map((thread) => store.inboxes.inboxOf(thread.thread_id)));
    known.set(project, found);
    return found;
  };
  return rows.filter((row) => {
    if (row.thread_id) return store.inboxes.holds(inbox, row.thread_id);
    const at = row.stacks.flatMap((stack) => projectsByRepo.get(`${stack.host}/${stack.repo}`.toLowerCase()) ?? []).map(homes);
    return at.some((inboxes) => inboxes.size > 0) ? at.some((inboxes) => inboxes.has(inbox)) : inbox === INBOX_FIRST_ID;
  });
}
