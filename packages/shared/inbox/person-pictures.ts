/**
 * The words of a person's message whose pictures this computer reads (the image route, the decision export and the
 * capture on open, packages/server/inbox-message-images.ts): only what the person typed. Text the Inbox writes in the
 * person's name quotes other authors (a question's prompt in the answers, a Mark read's or Re-ask's list, a run's
 * report, a routine's prompt, a review's title, the first words of a message moved to a new thread, the feedback's
 * quotes, a mentioned thread's title, a Board card's title, a pull request's title), so none of it is read again as the
 * person's own.
 */
import { INBOX_STILL_OPEN_LINE } from "@plannotator/core/inbox-questions";
import { isNewThreadFromMessageAsk } from "@plannotator/core/inbox-reply-quote";
import { INBOX_THREAD_MENTION_WORDS } from "@plannotator/core/inbox-thread-mention";
import { SHIP_INSTRUCTION } from "@plannotator/core/inbox-pull-handoff";
import { inboxCardMessageNotes, PULL_DETAILS_START, PULLS_DETAILS_START, splitPullThreadDetails, type InboxMessage } from "@plannotator/core/inbox-types";
import { inboxReplyOwnWords } from "./answered-words";
import { personWords } from "./person-words";

/** A person's message the Inbox wrote itself, or whose words it wrote: it has no typed words to read pictures from. */
const WRITTEN_BY_THE_INBOX = ["set_aside", "reopened", "not_marked", "reask", "moved_note", "ship_note", "coordinator_note", "ack_of", "action_report", "tidy", "scheduled_run", "review_verdict"] as const;

type Typed = Pick<InboxMessage, "body" | "idempotency_key" | (typeof WRITTEN_BY_THE_INBOX)[number]>;

/**
 * Of a Send the window composed from other authors' text, the words the person typed in it: of one the Board wrote
 * from a card (Send to an agent, Ask for an update, Start), only the card's notes; '' for a pull request's hand-off or
 * Ship (titles and facts from the forge); only the words before the details for a PR's Start a thread. Any other body
 * as it is.
 */
function sentWords(body: string): string {
  const notes = inboxCardMessageNotes(body);
  if (notes !== null) return notes;
  const start = body.trimStart();
  if ([PULL_DETAILS_START, PULLS_DETAILS_START, SHIP_INSTRUCTION].some((opening) => start.startsWith(opening))) return "";
  return splitPullThreadDetails(body)?.words ?? body;
}

/**
 * What the person typed in their message, as far as pictures go: '' for a note the Inbox wrote (every Send of the
 * person's carries an idempotency key; the notes carry none, or one of the marks above) and for a Send the window
 * composed from a card or a pull request (`sentWords`). Otherwise their own words
 * (`inboxReplyOwnWords`: no reply sentence, quote lead, answers, action items, feedback, skills block or `>` lines),
 * cut at the first heading, still-open line or mention list, wherever it is: a picture typed after a heading of the
 * person's own is not read.
 */
export function inboxPersonTypedText(message: Typed): string {
  if (typeof message.idempotency_key !== "string" || message.idempotency_key === "") return "";
  if (WRITTEN_BY_THE_INBOX.some((mark) => message[mark] !== undefined && message[mark] !== null)) return "";
  const sent = sentWords(message.body);
  if (!sent || isNewThreadFromMessageAsk(personWords(sent))) return "";
  const lines = inboxReplyOwnWords(sent).split("\n");
  const end = lines.findIndex((line) => /^ {0,3}#{1,6}(?:\s|$)/.test(line) || INBOX_STILL_OPEN_LINE.test(line.trim()) || line.trim() === INBOX_THREAD_MENTION_WORDS.heading);
  const own = (end >= 0 ? lines.slice(0, end) : lines).join("\n");
  return isNewThreadFromMessageAsk(own) ? "" : own;
}
