import { inboxSavedResume, isInboxNote, type InboxMessage, type InboxQuestionRecord } from "@plannotator/core/inbox-types";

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
  if (message.author.kind !== "person" || isInboxNote(message) || (message.reask?.length ?? 0) > 0) return "Only your own reply or message can be taken back.";
  // A saved reply's Resume not taken yet (starting, or failed) leaves it the saved reply it was: it can be taken back.
  if (message.launch && !inboxSavedResume(message.launch)) return "The first message of a session started from the Inbox can't be taken back.";
  if (message.handoff || message.review_verdict || message.guide || facts.comments) return "Only a message of words and files can be taken back.";
  if (message.id === message.thread_id && !facts.loneRoot) return "Take back the later messages of this thread first.";
  return null;
}

/**
 * A question or action item a taken-back reply carried, as it reads once that reply is gone: unsent, its pick (an
 * answer, a note, Other's words, an action item's mark) kept as the person's pick again, so the next Send carries
 * it. A question the reply only skipped ("Skip them": it was open) is open again. The revision goes up, so a window
 * holding the sent card answers again from this one. The same record a take-back writes and a start reads for a
 * record still naming a taken-back reply (the process stopped between the two writes).
 */
export function inboxUnsentRecord(record: InboxQuestionRecord): InboxQuestionRecord {
  const skippedByReply = record.answer?.skipped === true && record.answer.by_reply === true;
  return {
    ...record,
    revision: record.revision + 1,
    sent_revision: 0,
    sent_reply_id: null,
    ...(skippedByReply ? { answer: null, picked_by: null, picked_at: null } : {}),
  };
}
