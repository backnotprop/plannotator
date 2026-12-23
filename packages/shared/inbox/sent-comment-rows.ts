/**
 * The comments a Send carried on messages' text, as the thread's files read serves them for the window's quiet list
 * (packages/inbox/thread/sentFeedbackRows.ts). A row shows one line and its Tip the words, so a long selection or
 * comment is cut here to what a row can show, marked `shown_cut` (the Tip ends it with an ellipsis): a thread with
 * many long comments never sends them whole on every read. The stored records, and what the agent got, are whole.
 */
import type { InboxAnnotationRecord } from "@plannotator/core/inbox-types";

/** The most characters of a sent comment's selection, and of its words, the files read serves for a row. */
export const SENT_COMMENT_SHOWN_CHARS = 400;

/** What the files read cut of a sent comment for its row: its words, its selection (`originalText`). */
export interface InboxSentCommentCut {
  words?: true;
  quote?: true;
}

/** A sent comment as the files read serves it: `shown_cut` names what was cut for the row. */
export type InboxSentCommentShown = InboxAnnotationRecord & { shown_cut?: InboxSentCommentCut };

const cutText = (text: string) => text.slice(0, SENT_COMMENT_SHOWN_CHARS).trimEnd();
const tooLong = (text: unknown): text is string => typeof text === "string" && text.length > SENT_COMMENT_SHOWN_CHARS;

/** The record cut to what a row shows (the same object when nothing needed cutting). */
export function sentCommentShown(record: InboxAnnotationRecord): InboxSentCommentShown {
  const a = record.annotation;
  const words = tooLong(a.text);
  const quote = tooLong(a.originalText);
  if (!words && !quote) return record;
  return {
    ...record,
    annotation: { ...a, ...(words ? { text: cutText(a.text as string) } : {}), ...(quote ? { originalText: cutText(a.originalText as string) } : {}) },
    shown_cut: { ...(words ? { words: true as const } : {}), ...(quote ? { quote: true as const } : {}) },
  };
}
