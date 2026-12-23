/**
 * What a notification says and what raises one: the one rule for the open page (packages/inbox/notify.ts) and the push
 * to a phone's home-screen app (packages/server/inbox-web-push.ts).
 */
import type { InboxListRow, InboxMessage, InboxSectionId } from "./inbox-types";
import { formatCount, plural } from "./inbox-format";
import { INBOX_TURN_FAILED_WORDS } from "./inbox-run-line";

/** Thread alerts replace each other. An ordinary update must not replace the open queue. */
export const NOTIFICATION_TAG = "plannotator-inbox";
export const DECISION_NOTIFICATION_TAG = "plannotator-inbox-decisions";

/** The queue's notice: how many questions wait, and a permission's command line when it asks for one. */
export function decisionNotificationText(count: number, preview?: string): { title: string; body: string } {
  return { title: `${formatCount(count)} waiting on you`, body: preview || "Open the thread in Plannotator Inbox." };
}

/** A thread the unread count counts: agent messages not looked at, and not archived unless it came back. */
export function inboxRowUnread(row: Pick<InboxListRow, "unseen" | "resolved_at" | "back_from_archive">): boolean {
  return row.unseen > 0 && (row.resolved_at === null || row.back_from_archive === true);
}

/**
 * One thread's banner (record 6.2): "billing-svc: Claude Code stopped on you",
 * "… is waiting on you" while it asks, "… started a thread" for a new thread
 * that asks nothing; the subject is the body.
 */
export function threadNotificationText(input: {
  project: string;
  agent: string;
  subject: string;
  section: InboxSectionId | null;
  /** The notice is about a question (else a new thread that may ask nothing). Absent: a question. */
  asks?: boolean;
  /** The notice is about a launched session's turn that ended in an error (and no question): "<agent> couldn't answer". */
  failed?: boolean;
}): {
  title: string;
  body: string;
} {
  const asks = input.asks ?? true;
  // Tagged you has no banner words of its own: a person's tag is not an agent's, and only a Spaces server places it.
  const what =
    input.section === 'stopped'
      ? 'stopped on you'
      : asks || input.section === 'holding' || input.section === 'waiting'
        ? 'is waiting on you'
        : input.failed
          ? INBOX_TURN_FAILED_WORDS
          : 'started a thread';
  return { title: `${input.project}: ${input.agent} ${what}`, body: input.subject };
}

/**
 * A burst (record 6.2): "3 waiting in 2 projects", or "2 waiting in
 * billing-svc"; "3 new in …" when a thread in it asks nothing. The body names
 * the projects.
 */
export function burstNotificationText(projects: readonly string[], options: { waiting?: boolean } = {}): { title: string; body: string } {
  const distinct = [...new Set(projects)];
  const where = distinct.length === 1 ? distinct[0]! : plural(distinct.length, 'project');
  const what = options.waiting === false ? 'new' : 'waiting';
  return { title: `${projects.length} ${what} in ${where}`, body: distinct.join(', ') };
}

/**
 * A message line that is a new thread an agent started: the root's FIRST
 * line (`first` on the event; a look, an archive or an Unarchive rewrites the
 * root and is never first), an agent's, open, and not a thread this page
 * already knew. An Inbox without `first` notifies no new thread. A super thread's event (`super_event`: GitHub's
 * news, written for the person, not an agent asking) is never one, as its phone push is not (core inbox-push.ts).
 */
export function isNewAgentThread(message: InboxMessage, first: boolean | undefined, known: ReadonlySet<string>): boolean {
  return (
    first === true &&
    !message.super_event &&
    message.id === message.thread_id &&
    message.author.kind === 'agent' &&
    message.started_by_person !== true &&
    message.resolved_at === null &&
    (message.person_seen_seq ?? null) === null &&
    (message.person_read_seq ?? null) === null &&
    (message.agent_checked_seq ?? null) === null &&
    !known.has(message.thread_id)
  );
}

/**
 * A message line that is a launched session's failed-turn note (`turn_error`, written by the Inbox alone): its
 * FIRST line only (`first`), so a look or an archive rewriting it, or a catch-up after a restart, never notifies.
 */
export function isFailedTurnNote(message: InboxMessage, first: boolean | undefined): boolean {
  return first === true && message.turn_error === true && message.author.kind === 'agent' && message.resolved_at === null;
}
