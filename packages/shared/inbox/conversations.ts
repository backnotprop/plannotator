/**
 * Plannotator Inbox: the unified conversation list's rules, per thread. Pure: rows in, a page out.
 *
 * One row per thread, newest first by the thread's latest message (`last_at`; ties on the thread id, the order
 * list.ts gives every section), whatever the thread's section is. The section stays what it always was (the classic
 * grouped list still uses it); here three independent facts are read off the row instead:
 *
 *   unread     `row.unread`: something is new to the person (the existing look/seen rule, never recomputed here)
 *   attention  something genuinely waits on the person: an open question or action item, a guided review not yet
 *              answered, or answers picked and not sent. It does not depend on `unread`: a thread the person read
 *              still needs attention while its question is open, and answering the last one clears it with the thread
 *              staying in the list. (Mark read is the existing action that sets open questions aside; the
 *              Conversations list only moves the look of a thread that needs attention, never closes its question.)
 *   archived   resolved and not come back (`inboxRowArchived`): out of the list, in Settings' Archived block.
 *
 * Snoozed threads stay out of the list while the snooze runs, as the classic list folds them in its own band.
 *
 * Pages are cursor-based: a cursor names the last row of the page (`last_at` and thread id), and the next page is the
 * rows after it in the same total order. A row that gains a message moves to the top and a row that is archived leaves,
 * so no row is read twice or skipped by a new message between two requests (a row that moved up past the cursor was
 * already behind it). This file holds no routes or storage.
 */

import { inboxRowArchived, type InboxListRow } from "@plannotator/core/inbox-types";
import {
  INBOX_CONVERSATIONS_PAGE,
  INBOX_CONVERSATIONS_PAGE_MAX,
  inboxConversationAt,
  inboxConversationUnread,
  inboxNeedsAttention,
  inboxRowHosts,
  type InboxConversationCounts,
  type InboxConversationFilter,
} from "@plannotator/core/inbox-conversations";
import { inboxRowSnoozed } from "@plannotator/core/inbox-snooze";

/**
 * The conversation list's order: most recently needed or involved first (`activity_at`: the thread's start, the person's
 * own message, an agent message that asks something; a status update does not move a row), then the thread id.
 */
export function inboxConversationOrder(left: InboxListRow, right: InboxListRow): number {
  return inboxConversationAt(right).localeCompare(inboxConversationAt(left)) || left.thread_id.localeCompare(right.thread_id);
}

export interface InboxConversationScope {
  /** A project id: only its threads. Absent: every project. */
  project?: string | null;
  /** An agent's host (`claude-code`): only threads it is on. Absent: every agent. */
  agent?: string | null;
}

/** The rows the list can show at all (not archived, not snoozed now), in the conversation order, narrowed by the scope. */
export function inboxConversationRows(rows: readonly InboxListRow[], scope: InboxConversationScope = {}, now: Date = new Date()): InboxListRow[] {
  return rows
    .filter((row) => !inboxRowArchived(row) && !inboxRowSnoozed(row, now))
    .filter((row) => !scope.project || row.project.id === scope.project)
    .filter((row) => !scope.agent || inboxRowHosts(row).includes(scope.agent))
    .sort(inboxConversationOrder);
}

/** Whether a row passes a quick filter. */
export function inboxConversationPasses(row: InboxListRow, filter: InboxConversationFilter): boolean {
  if (filter === "unread") return inboxConversationUnread(row);
  if (filter === "attention") return inboxNeedsAttention(row);
  return true;
}

/** The counters for the scope, over the whole matching set (never only the page): each conversation counted once. */
export function inboxConversationCounts(rows: readonly InboxListRow[], scopeRows: readonly InboxListRow[]): InboxConversationCounts {
  const projects = new Map<string, { id: string; name: string; count: number }>();
  const agents = new Map<string, number>();
  for (const row of rows) {
    const project = projects.get(row.project.id) ?? { id: row.project.id, name: row.project.name, count: 0 };
    project.count += 1;
    projects.set(row.project.id, project);
    for (const host of inboxRowHosts(row)) agents.set(host, (agents.get(host) ?? 0) + 1);
  }
  return {
    all: scopeRows.length,
    unread: scopeRows.filter(inboxConversationUnread).length,
    attention: scopeRows.filter(inboxNeedsAttention).length,
    projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    agents: [...agents.entries()].map(([host, count]) => ({ host, count })).sort((a, b) => a.host.localeCompare(b.host)),
  };
}

/** A cursor: opaque to a client, `last_at` and the thread id of the page's last row. */
export function inboxConversationCursor(row: Pick<InboxListRow, "last_at" | "thread_id"> & { activity_at?: string }): string {
  return Buffer.from(JSON.stringify([inboxConversationAt(row), row.thread_id])).toString("base64url");
}

/** The cursor's parts, or null when it is not one this module wrote. */
export function inboxConversationCursorParts(cursor: string): { last_at: string; thread_id: string } | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string") return { last_at: parsed[0], thread_id: parsed[1] };
  } catch {
    // Not a cursor.
  }
  return null;
}

export interface InboxConversationPage {
  rows: InboxListRow[];
  /** Pass it back for the next page; null when this is the last. */
  next_cursor: string | null;
  /** How many conversations match the quick filter in the scope (the page is a part of them). */
  total: number;
  counts: InboxConversationCounts;
}

/**
 * One page: the scope's conversations that pass the quick filter, after the cursor, at most `limit`. The counters
 * count the scope's whole set (the quick filter does not narrow them, so each chip shows its own number). A cursor
 * that is not valid starts from the top: the caller validates it first when it wants an error.
 */
export function inboxConversationPage(
  rows: readonly InboxListRow[],
  options: { filter?: InboxConversationFilter; cursor?: string | null; limit?: number } & InboxConversationScope,
  now: Date = new Date(),
): InboxConversationPage {
  const limit = Math.max(1, Math.min(options.limit ?? INBOX_CONVERSATIONS_PAGE, INBOX_CONVERSATIONS_PAGE_MAX));
  const everything = inboxConversationRows(rows, {}, now);
  const scoped = inboxConversationRows(rows, { project: options.project, agent: options.agent }, now);
  const matching = scoped.filter((row) => inboxConversationPasses(row, options.filter ?? "all"));
  const parts = options.cursor ? inboxConversationCursorParts(options.cursor) : null;
  const start = parts
    ? matching.findIndex((row) => inboxConversationOrder(row, { ...row, last_at: parts.last_at, activity_at: undefined, thread_id: parts.thread_id }) > 0)
    : 0;
  const from = start < 0 ? matching.length : start;
  const page = matching.slice(from, from + limit);
  const last = page[page.length - 1];
  return {
    rows: page,
    next_cursor: last && from + limit < matching.length ? inboxConversationCursor(last) : null,
    total: matching.length,
    counts: inboxConversationCounts(everything, scoped),
  };
}

export * from "@plannotator/core/inbox-conversations";
