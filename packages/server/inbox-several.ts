/** What the window's reads say about Inboxes once there are several (docs/agent-guides/inbox-several.md). With one, nothing. */
import type { InboxListRow, InboxReviewRow } from "@plannotator/core/inbox-types";
import { INBOX_FIRST_ID, type InboxBoxId, type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** The row made from each kept one, so a row that did not change stays the same object from read to read. */
const made = new WeakMap<InboxListRow, InboxListRow>();

/** Each row with where it is (`at`); with none, a row says nothing of Inboxes. */
export function rowsPlaced<R extends InboxListRow>(rows: R[], at: ((row: R) => { inbox: InboxBoxId; moved: string | null }) | null): R[] {
  return rows.map((row) => {
    const { inbox, moved } = at ? at(row) : { inbox: undefined, moved: null };
    if (row.inbox === inbox && (row.moved ?? null) === moved) return row;
    const was = made.get(row) as R | undefined;
    if (was && was.inbox === inbox && (was.moved ?? null) === moved) return was;
    const { inbox: _inbox, moved: _moved, ...rest } = row;
    const next = { ...rest, ...(inbox ? { inbox } : {}), ...(moved ? { moved } : {}) } as R;
    made.set(row, next);
    return next;
  });
}

/** The switch, read once for everything a turn of the event loop asks: each row of a list asks it. */
export function onceATurn(read: () => boolean): () => boolean {
  let now: boolean | null = null;
  return () => {
    if (now === null) {
      now = read();
      queueMicrotask(() => (now = null));
    }
    return now;
  };
}

/** Each row with the Inbox its thread is in. */
export function rowsWithInbox(store: InboxStore, rows: InboxListRow[]): InboxListRow[] {
  if (!store.inboxes.said()) return rows;
  return rowsPlaced(rows, (row) => ({ inbox: store.inboxes.inboxOf(row.thread_id), moved: store.inboxes.places.lastMove(row.thread_id) }));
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
