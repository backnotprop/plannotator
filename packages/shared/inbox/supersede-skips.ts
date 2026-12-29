import { inboxQuestionState } from "@plannotator/core/inbox-questions";
import type { InboxMessage, InboxQuestionRecord } from "@plannotator/core/inbox-types";

export type InboxSupersedeSkipState = "answered" | "skipped" | "replaced" | "dropped" | "closed" | "marked" | "marked_sent" | "no_open_question";

export interface InboxSupersedeSkip {
  ref: string;
  id: string;
  was: InboxSupersedeSkipState;
  new_question: string | null;
}

export type InboxStoredMessage = InboxMessage & {
  supersede_skipped?: InboxSupersedeSkip[];
  /** On a reply that sent answers: each other answer its answers section repeats, by question, with the reply that sent it. Absent on older replies. */
  repeats?: Record<string, string>;
  /** On a reply typed in a window or on a paired device of the person's: the words are theirs alone, nothing the Inbox or an agent put in. */
  typed?: true;
  /** The waking tags' sessions that read it: `read_by_agent` names one reader only. */
  read_by_tagged?: string[];
};

/** Whether `message` holds a field only the store reads. */
export const hasInboxStoreOnlyFields = (message: InboxStoredMessage): boolean => message.supersede_skipped !== undefined || message.repeats !== undefined || message.typed !== undefined || message.read_by_tagged !== undefined;

/** `message` as any reader may get it: without the fields only the store reads. */
export function withoutInboxStoreOnlyFields(message: InboxStoredMessage): InboxMessage {
  if (!hasInboxStoreOnlyFields(message)) return message;
  const { supersede_skipped: _skipped, repeats: _repeats, typed: _typed, read_by_tagged: _readBy, ...sent } = message;
  return sent;
}

export function inboxStoredSkips(message: InboxStoredMessage): InboxSupersedeSkip[] | undefined {
  return Array.isArray(message.supersede_skipped) ? message.supersede_skipped : undefined;
}

export function inboxSupersedeSkipState(record: InboxQuestionRecord, resolved: boolean, personMarked: boolean): InboxSupersedeSkipState {
  if (personMarked) return "marked";
  const state = inboxQuestionState(record, resolved);
  if (state === "superseded") return record.superseded_by?.key ? "replaced" : "dropped";
  if (state === "answered_in_reply") return "answered";
  if (state === "sent") return record.kind === "action" ? "marked_sent" : record.answer?.skipped === true ? "skipped" : "answered";
  return "closed";
}

const WAS_WORDS: Record<InboxSupersedeSkipState, string> = {
  answered: "was already answered",
  skipped: "was already skipped by the person",
  replaced: "was already replaced",
  dropped: "was already dropped",
  closed: "was already closed",
  marked: "was already marked by the person (their answer reaches you in a few seconds)",
  marked_sent: "was already marked by the person",
  no_open_question: "has no open question left",
};

export function inboxSupersedeSkipLine(skip: InboxSupersedeSkip): string {
  const alone = skip.new_question
    ? ` Your new ${/\/a-[0-9a-f]/.test(skip.new_question) ? "action item" : "question"} ${skip.new_question} is open on its own.`
    : "";
  return `${skip.id} ${WAS_WORDS[skip.was]}, so it was left as it is.${alone}`;
}

export function inboxSupersedeSkipsText(skips: readonly InboxSupersedeSkip[] | undefined): string {
  return (skips ?? []).map((skip) => `\n${inboxSupersedeSkipLine(skip)}`).join("");
}
