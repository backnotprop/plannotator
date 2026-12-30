/** What the window's reads say about Inboxes once there are several (docs/agent-guides/inbox-several.md). With one, nothing. */
import type { InboxSearchAnswer, InboxSearchRow } from "@plannotator/core/inbox-search";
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

/**
 * Whether what belongs to projects and to no thread (a pull request, this computer's local work) is in the Inbox: in
 * every Inbox that has a thread of one of them, else in the first.
 */
export function projectsIn(store: InboxStore, inbox: InboxScope): (projects: readonly string[]) => boolean {
  if (inbox === "all") return () => true;
  const known = new Map<string, ReadonlySet<InboxBoxId>>();
  const homes = (project: string) => {
    const found = known.get(project) ?? new Set(store.threadsOf(project, "all").map((thread) => store.inboxes.inboxOf(thread.thread_id)));
    known.set(project, found);
    return found;
  };
  return (projects) => {
    const at = projects.map(homes);
    return at.some((inboxes) => inboxes.size > 0) ? at.some((inboxes) => inboxes.has(inbox)) : inbox === INBOX_FIRST_ID;
  };
}

/** A review is where its thread is; a pull request with no thread, where its projects are. */
export function reviewRowsIn(store: InboxStore, inbox: InboxScope, rows: InboxReviewRow[], projectsByRepo: ReadonlyMap<string, readonly string[]>): InboxReviewRow[] {
  if (inbox === "all") return rows;
  const isIn = projectsIn(store, inbox);
  return rows.filter((row) => (row.thread_id ? store.inboxes.holds(inbox, row.thread_id) : isIn(row.stacks.flatMap((stack) => projectsByRepo.get(`${stack.host}/${stack.repo}`.toLowerCase()) ?? []))));
}

/** What a search of every Inbox found, each row with the one it is in: a project's is where most of its open threads are. */
export function searchPlaced<A extends Pick<InboxSearchAnswer, "groups" | "recent">>(store: InboxStore, answer: A): A {
  if (!store.inboxes.said()) return answer;
  const placed = <R extends InboxSearchRow>(rows: readonly R[]): R[] => rows.map((row) => ({ ...row, inbox: row.type === "project" ? store.inboxes.means(store.inboxes.mostOf(row.id)) : store.inboxes.inboxOf(row.thread_id) }));
  return {
    ...answer,
    groups: answer.groups && Object.fromEntries(Object.entries(answer.groups).map(([id, rows]) => [id, placed(rows)])),
    recent: answer.recent && placed(answer.recent),
  };
}
