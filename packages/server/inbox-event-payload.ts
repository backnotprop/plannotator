/**
 * A store line as the event stream's `record` event writes it (moved out of inbox.ts): the window, the phone's door,
 * a linked machine and the phone relay read it. Multiple Inboxes: the stream carries every Inbox's lines, so each
 * line's facts (a message's first line, a question's thread and state, a card's wire, a project's shown name) are
 * read in the Inbox that holds its record. With one Inbox every read is the first store's, as before.
 */
import { displayInboxSubject, type InboxLine, type InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxRouter } from "@plannotator/shared/inbox/stores";

/** A message line as served: its subject as shown (one line, no leaked tool-call text), never as stored. */
export const shownSubject = (record: InboxMessage): InboxMessage => (record.subject ? { ...record, subject: displayInboxSubject(record.subject) } : record);

/** The store holding `read`'s record (the first store that answers non-null); one Inbox: the first, unasked. */
export function storeHolding(router: InboxRouter, read: (store: InboxStore) => unknown): InboxStore {
  const all = router.everywhere("feed");
  if (all.length === 1) return router.first;
  return all.find((store) => read(store) !== null && read(store) !== undefined) ?? router.first;
}

/**
 * A line as a window's event stream gives it (the phone's door and a linked machine get `eventPayload`): a thread's
 * line also says which Inbox the thread is in (`inbox`, multiple Inboxes), and a message's or a question's line its
 * thread's subject and project name, so a notification for a thread in another Inbox still names it, and
 * `thread_snoozed: true` while its thread is snoozed, so a thread snoozed in another Inbox rings nothing. Off: the line as
 * before the feature. Every window's stream is handed the same line at once, so a line is made (and the switch read,
 * config.json) once, not once per window.
 */
export function createInboxStreamPayload(stores: InboxRouter, eventPayload: (line: InboxLine) => object, on: () => boolean, inboxOf: (threadId: string) => string) {
  let last: { line: InboxLine; payload: object } | null = null;
  const make = (line: InboxLine): object => {
    const payload = eventPayload(line);
    const threadId = line.kind === "message" || line.kind === "steps" || line.kind === "thread_pull" ? line.record.thread_id : line.kind === "question" ? (payload as { thread_id: string | null }).thread_id : null;
    if (!threadId || !on()) return payload;
    const inbox = inboxOf(threadId);
    if (line.kind !== "message" && line.kind !== "question") return { ...payload, inbox };
    const own = stores.forThread(threadId);
    const root = own.message(threadId);
    const subject = root?.subject ? displayInboxSubject(root.subject) : null;
    // A snoozed thread rings nothing (notify.ts); the window's list says so only for the Inbox it shows.
    const snoozed = own.snoozedThreads().has(threadId) ? { thread_snoozed: true } : {};
    return { ...payload, inbox, thread_subject: subject, thread_project: root ? (own.project(root.project_id)?.name ?? null) : null, ...snoozed };
  };
  return (line: InboxLine): object => {
    if (last?.line === line) return last.payload;
    const payload = make(line);
    last = { line, payload };
    return payload;
  };
}

export function createInboxEventPayload(stores: InboxRouter) {
  return (line: InboxLine) => {
    switch (line.kind) {
      case "project":
        // The display name (the folder's real name), as every other read gives it.
        return { seq: line.seq, kind: line.kind, id: line.id, project: { ...line.record, name: storeHolding(stores, (one) => one.project(line.id)).project(line.id)?.name ?? line.record.name } };
      case "message":
        // `first` (additive): this line is the message's first, not a later rewrite (a look, a resolve, an Unarchive).
        return { seq: line.seq, kind: line.kind, id: line.id, first: stores.forMessage(line.id).messageCursor(line.id) === line.seq, message: shownSubject(line.record) };
      case "question": {
        // The store's one question state: a question an agent asked after the archive line is live (notifications, the sound).
        // `thread_id` (additive): its message's thread, so a window re-reads its open thread only for that thread's records.
        const own = stores.forMessage(line.record.message_id);
        return { seq: line.seq, kind: line.kind, id: line.id, thread_id: own.message(line.record.message_id)?.thread_id ?? null, question: own.questionWire(line.record) };
      }
      case "annotation":
        return { seq: line.seq, kind: line.kind, id: line.id, annotation: line.record };
      case "card":
        // A Board card (approval "inbox-board"). A reader that does not know the kind skips it.
        return { seq: line.seq, kind: line.kind, id: line.id, card: storeHolding(stores, (one) => one.card(line.id)).cardWire(line.record) };
      case "steps":
        // A session's steps in a thread (approval "inbox-thread-steps"): silent, never a notification or unread.
        // `thread_id` so a window reads the open thread's steps again only for its own. A reader that does not know the kind skips it.
        return { seq: line.seq, kind: line.kind, id: line.id, thread_id: line.record.thread_id };
      case "initiative":
        // A Board initiative (approval "board-initiatives"): silent. A reader that does not know the kind skips it.
        return { seq: line.seq, kind: line.kind, id: line.id, initiative: line.record };
      case "thread_pull":
        // A thread's PRs changed (approval "inbox-pr-binding"): silent, never a notification or unread. `thread_id` so a
        // window reads that thread's PRs again (and its row). A reader that does not know the kind skips it.
        return { seq: line.seq, kind: line.kind, id: line.id, thread_id: line.record.thread_id };
      case "scheduled":
        // A routine changed: its id only, never its prompt or folder. A reader that does not know the kind skips it.
        return { seq: line.seq, kind: line.kind, id: line.id };
    }
  };
}
