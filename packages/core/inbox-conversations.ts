/**
 * Plannotator Inbox: what the unified conversation list reads off a thread's row. Pure and free of node: imports, so
 * the window and the server share it. The list's paging lives in shared's inbox/conversations.ts.
 *
 * Three facts are independent, per thread (the section stays what it always was; the classic grouped list uses it):
 *
 *   unread     something new to the person that asks something of them: `row.unread` with an unseen agent message that
 *              carries a question, an action item or a guided review (`unseen_actionable`). A status message the person
 *              has nothing to do about updates the thread quietly: it does not make it unread and does not move it.
 *   attention  something genuinely waits on the person: an open question or action item, a guided review not yet
 *              answered, or answers picked and not sent. It does not depend on `unread`: a thread the person read
 *              still needs attention while its question is open, and answering the last one clears it with the
 *              thread staying in the list. (Mark read is the existing action that sets open questions aside, so it
 *              ends attention where it is used; the Conversations list never uses it on a thread that needs attention,
 *              it only moves that thread's look: the window's `data/safeRead.ts`.)
 *   archived   resolved and not come back (`inboxRowArchived`): out of the list, in Settings' Archived block.
 */

import type { InboxListRow } from "./inbox-types";

/** The list's quick filters: every conversation, those with something new, those that wait on the person. */
export type InboxConversationFilter = "all" | "unread" | "attention";
export const INBOX_CONVERSATION_FILTERS: readonly InboxConversationFilter[] = ["all", "unread", "attention"];

/** A page's default size and the most one request may ask for (the list shows a screenful at a time). */
export const INBOX_CONVERSATIONS_PAGE = 40;
export const INBOX_CONVERSATIONS_PAGE_MAX = 100;

/**
 * Whether the conversation is unread in the Conversations list: new to the person and asking something of them. A row
 * from an Inbox that does not send `unseen_actionable` falls back to the existing `unread`.
 */
export function inboxConversationUnread(row: Pick<InboxListRow, "unread"> & { unseen_actionable?: number }): boolean {
  return row.unread === true && (row.unseen_actionable === undefined || row.unseen_actionable > 0);
}

/** A new agent message the person has nothing to do about: the quiet updates a row counts instead of going unread. */
export function inboxConversationUpdates(row: Pick<InboxListRow, "unread" | "unseen"> & { unseen_actionable?: number }): number {
  if (row.unread !== true || row.unseen_actionable === undefined) return 0;
  return Math.max(row.unseen - row.unseen_actionable, 0);
}

/** The time the Conversations list places a row by: when the thread last needed or involved the person (else its last message). */
export function inboxConversationAt(row: Pick<InboxListRow, "last_at"> & { activity_at?: string }): string {
  return row.activity_at ?? row.last_at;
}

/** What waits on the person in a thread, read off its row: independent of whether the row is unread. */
export interface InboxAttention {
  /** Open questions and action items (a row's `questions.open`). */
  decisions: number;
  /** A guided review the person has not answered. */
  review: boolean;
  /** Answers picked, none left to answer: they wait only for Send. */
  unsent: boolean;
}

type AttentionFacts = Pick<InboxListRow, "questions" | "answered_not_sent"> & { guide_unanswered?: boolean };

export function inboxAttentionOf(row: AttentionFacts): InboxAttention {
  return {
    decisions: row.questions.open,
    review: row.guide_unanswered === true,
    unsent: row.answered_not_sent === true,
  };
}

/** Whether something waits on the person (the Needs attention filter and its count). */
export function inboxNeedsAttention(row: AttentionFacts): boolean {
  const attention = inboxAttentionOf(row);
  return attention.decisions > 0 || attention.review || attention.unsent;
}

/** The row's chip in words: "Needs attention", "3 decisions pending", "Review requested", "Response not sent". Null: none. */
export function inboxAttentionWords(attention: InboxAttention): string | null {
  if (attention.decisions > 1) return `${attention.decisions} decisions pending`;
  if (attention.decisions === 1) return "Needs attention";
  if (attention.review) return "Review requested";
  if (attention.unsent) return "Response not sent";
  return null;
}

/** The hosts of the agents on a thread: every session when several, else its one agent (the addressee, else the author). */
export function inboxRowHosts(row: Pick<InboxListRow, "participants" | "author" | "addressee">): string[] {
  const hosts =
    row.participants && row.participants.length > 0
      ? row.participants.map((p) => p.host)
      : [row.addressee ? row.addressee.host : row.author.kind === "agent" ? (row.author.host ?? null) : null];
  return [...new Set(hosts.filter((host): host is string => !!host))];
}

export interface InboxConversationCounts {
  /** Every conversation in the scope (before the quick filter). */
  all: number;
  unread: number;
  attention: number;
  /** The scope's projects and agents with their conversation counts (for the filter menus); the scope's own pick included. */
  projects: Array<{ id: string; name: string; count: number }>;
  agents: Array<{ host: string; count: number }>;
}

