/**
 * The Inbox's report of a command the person ran (a `:::run` card, an action item's command, a lost run's word) or
 * of a secret they saved: a person message (`run_note`, the store's `appendPersonNote`) that goes to the agent like
 * any reply, and that no one sees as a message. The card already shows the run (the owner, 2026-12-17: "did each
 * output become a message in the thread? That's way unnecessary"). Read from the words, so the notes 0.29.38 and
 * 0.29.39 wrote are left out too, unchanged on disk. The "Don't ask again" note, also `run_note`, stays drawn.
 */
import { isPersonAuthor } from "./inbox-author";
import { INBOX_RUN_REPORT_HEADING } from "./inbox-run-guide";

const SECRET_NOTE_RE = /^(?:Saved|Replaced) [A-Z][A-Z0-9_]{1,63} on this computer\. A :::run in this project /;

export function isInboxRunNote(message: { author: { kind: string }; run_note?: boolean | null; body?: string }): boolean {
  if (!isPersonAuthor(message.author) || !message.run_note) return false;
  const body = message.body ?? "";
  return body.startsWith(`${INBOX_RUN_REPORT_HEADING}: `) || SECRET_NOTE_RE.test(body);
}
