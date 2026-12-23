import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import { splitInboxReplyBody } from "@plannotator/core/inbox-questions";
import { inboxSavedResume, isInboxCoordinatorPick, isInboxNote, type InboxMessage, type InboxQuestionRecord, isPersonAuthor } from "@plannotator/core/inbox-types";

export interface InboxHolder {
  by: "delivered" | "read" | "handed" | "handing";
  session: string | null;
  host: string | null;
}

/**
 * `comments`: the reply sent review comments (annotations), which stay with it. Answers to questions and marks on
 * action items do not stop a take-back: they go back to unsent with it (`inboxUnsentRecord`).
 */
export function inboxTakeBackRefusal(message: InboxMessage, facts: { comments: boolean; loneRoot: boolean }): string | null {
  if (!isPersonAuthor(message.author) || isInboxNote(message) || (message.reask?.length ?? 0) > 0) return "Only your own reply or message can be taken back.";
  // A saved reply's Resume not taken yet (starting, or failed) leaves it the saved reply it was: it can be taken back.
  if (message.launch && !inboxSavedResume(message.launch)) return "The first message of a session started from the Inbox can't be taken back.";
  // A plan's Start or Send back (`plan_result`) is not taken back: Start already wrote the agent's checklist.
  if (message.handoff || message.review_verdict || message.plan_result || message.guide || facts.comments) return "Only a message of words and files can be taken back.";
  if (message.id === message.thread_id && !facts.loneRoot) return "Take back the later messages of this thread first.";
  return null;
}

/**
 * A reply's body while the answers and action item marks it sent can still be taken back, as a reader that marks
 * nothing (a linked computer's read, an agent's search) gets it: its words, without the "Answered…" line, the answers
 * section and the action items' report, which read not sent yet on their cards (`InboxStore.heldReplyBody`).
 */
export function inboxHeldReplyBody(body: string): string {
  const parts = splitInboxReplyBody(withoutInboxActionsSection(body));
  return [parts.words, parts.rest].filter((part) => part !== "").join("\n\n");
}

/**
 * Whether `record`'s answer (or action item mark) rides on a reply that can still be taken back (`takeBackable`: the
 * store's own take-back rule). Until it cannot, a surface any agent reads (export-decisions) shows the record as that
 * take-back would leave it (`inboxUnsentRecord`), so Take back's "never got it" stays true. The thread's own read
 * marks the reply read instead (inbox-mcp-read-answers.ts), which ends the take-back.
 */
export function inboxAnswerStillHeld(record: InboxQuestionRecord, takeBackable: (replyId: string) => boolean): boolean {
  return record.sent_reply_id !== null && takeBackable(record.sent_reply_id);
}

/** A record's link to the reply that sent it: none (`sent_reply_id` null, `sent_revision` 0) before any Send. */
export interface InboxSentLink {
  sent_revision: number;
  sent_reply_id: string | null;
}

const NOT_SENT: InboxSentLink = { sent_revision: 0, sent_reply_id: null };

/**
 * Per question record, per reply that sent it: the link the record had just before that reply's Send. A question
 * answered by one Send and again by a later one (a pick on a sent question, then Send) names only the later reply;
 * taking that reply back goes back to the earlier one. Derived from the log in seq order, like the store's other
 * order-dependent indexes, so a restart reads the same.
 */
export type InboxSentBefore = Map<string, Map<string, InboxSentLink>>;

/**
 * A question line lands (`before`: the record until now). Only a reply's first line counts: the line a take-back
 * writes to name an earlier reply again is not that reply's Send.
 */
export function inboxNoteSentBefore(index: InboxSentBefore, before: InboxQuestionRecord | undefined, next: InboxQuestionRecord): void {
  const reply = next.sent_reply_id;
  if (reply === null || reply === (before?.sent_reply_id ?? null)) return;
  const links = index.get(next.id) ?? new Map<string, InboxSentLink>();
  if (!links.has(reply)) links.set(reply, before ? { sent_revision: before.sent_revision, sent_reply_id: before.sent_reply_id } : NOT_SENT);
  index.set(next.id, links);
}

/**
 * The link `record` goes back to once the reply it names is taken back: the one before that reply's Send, past any
 * reply since taken back or never written (`live` says which still stand).
 */
export function inboxSentLinkBefore(index: InboxSentBefore, record: InboxQuestionRecord, live: (replyId: string) => boolean): InboxSentLink {
  const links = index.get(record.id);
  const seen = new Set<string>();
  for (let reply = record.sent_reply_id; reply !== null && !seen.has(reply); ) {
    seen.add(reply);
    const link = links?.get(reply) ?? NOT_SENT;
    if (link.sent_reply_id === null || live(link.sent_reply_id)) return link;
    reply = link.sent_reply_id;
  }
  return NOT_SENT;
}

/**
 * A question or action item a taken-back reply carried, as it reads once that reply is gone: unsent, its pick (an
 * answer, a note, Other's words, an action item's mark, staged) kept as the person's pick again, so the next Send carries
 * it. A question the reply only skipped ("Skip them": it was open) is open again. The revision goes up, so a window
 * holding the sent card answers again from this one. `earlier`: the Send before it (`inboxSentLinkBefore`), whose
 * answer the agent may have: the record names it again, as it did before the taken-back Send. The same record a
 * take-back writes and a start reads for a record still naming a taken-back reply (the process stopped between the
 * two writes). The person's coordinator's answer is not kept: the question is open again.
 */
export function inboxUnsentRecord(record: InboxQuestionRecord, earlier: InboxSentLink = NOT_SENT): InboxQuestionRecord {
  const skippedByReply = record.answer?.skipped === true && record.answer.by_reply === true;
  // A card skip (closed with no reply) the reply only carried: closed and untold again, so the next Send carries it.
  if (record.answer?.skipped && !skippedByReply && earlier.sent_reply_id === null && earlier.sent_revision === record.revision) {
    return { ...record, revision: record.revision + 1, sent_revision: record.revision + 1, sent_reply_id: null };
  }
  // A mark the timer sent (the phone door, an older window) waits in the draft now, as a staged mark does: the timer
  // (`settleActions`) never sends it again, only the person's next Send.
  const timed = record.action_result?.by === "person" && !record.action_result.staged;
  // "Don't ask again" the taken-back reply carried: it waits for the next Send again, which asks (or tells) anew.
  const told = record.dont_ask?.reply_id === record.sent_reply_id && record.dont_ask?.rule?.by !== "agent";
  return {
    ...record,
    revision: record.revision + 1,
    sent_revision: earlier.sent_revision,
    sent_reply_id: earlier.sent_reply_id,
    // A skip the reply made, or the person's coordinator's answer (`isInboxCoordinatorPick`): taking it back opens the
    // question again, so neither stands as the person's pick nor holds the coordinator's.
    ...(skippedByReply || isInboxCoordinatorPick(record.picked_by) ? { answer: null, picked_by: null, picked_at: null } : {}),
    // The worker's agent lost the answer with it (`InboxStore.takeBack`).
    ...(record.stand_in?.passed ? { stand_in: { ...record.stand_in, passed: null } } : {}),
    ...(timed ? { action_result: { ...record.action_result!, staged: true } } : {}),
    ...(told ? { dont_ask: { ...record.dont_ask!, reply_id: null } } : {}),
  };
}
