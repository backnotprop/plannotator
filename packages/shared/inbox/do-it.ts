/**
 * send_message's note after a question its agent could settle (the owner, 2026-12-15: agents "come back only with
 * decisions that need true decision-making"). The question is sent as written and stays open: a hint, never a refusal.
 * The agent reads it at the one moment it has both the question and its own recommendation in hand, and takes the
 * question back with `supersedes` when it can do the thing and undo it.
 *
 * Not for a question that is the person's by its own lines: choices shown as pictures (a look), `Reversible: no`, no
 * recommendation, or free text.
 */
import type { InboxQuestion } from "@plannotator/core/inbox-types";

/** Agent-facing words: swap them here only. */
export const INBOX_DO_IT_TEXT =
  'You already know what you would do. Where that can be undone (moving, archiving, keeping, a draft, a setting, code), do it now and take the question back: send_message, reply_to this thread, one line `Decided: <what you did, and how it can be undone>`, supersedes ["<id above>"]. Keep what is truly theirs: a look, a price, what they want their product to do for people, something sent in their name, or a step with no way back.';

const oneLine = (text: string, most: number): string => {
  const line = text.replace(/[*_`"]+/g, "").replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};

/**
 * How long such a message's alert waits for its agent to take the questions back, so a question withdrawn a moment later
 * never rings (the owner's coordinator, 2026-12-15). In tests agents took one back 4 to 50 seconds after asking.
 */
export const INBOX_ALERT_HOLD_MS = 60_000;

type Asked = Pick<InboxQuestion, "key" | "kind" | "prompt" | "choices" | "reversible">;

/** The recommended labels of a question the note is about, or null when it is the person's by its own lines. */
export function inboxCouldDoIt(question: Asked): string[] | null {
  if (question.kind !== "single" && question.kind !== "multi") return null;
  if (question.reversible || question.choices.some((choice) => choice.image)) return null;
  const recommended = question.choices.filter((choice) => choice.recommended).map((choice) => choice.label);
  return recommended.length > 0 ? recommended : null;
}

/** The note for a message's questions, or "". */
export function inboxDoItText(messageId: string, questions: readonly Asked[]): string {
  const lines = questions.flatMap((question) => {
    const recommended = inboxCouldDoIt(question);
    return recommended ? [`- "${oneLine(question.prompt, 90)}" (${messageId}/${question.key}): you recommend "${oneLine(recommended.join(", "), 60)}".`] : [];
  });
  return lines.length > 0 ? [...lines, INBOX_DO_IT_TEXT].join("\n") : "";
}

/**
 * Whether a message's alert waits a moment: it asks, its agent could settle every question itself, and none stops the
 * agent. One question that is the person's, an action item, or a review beside them, and it alerts at once.
 */
export function inboxAlertWaits(questions: readonly (Asked & Pick<InboxQuestion, "stopped">)[]): boolean {
  return questions.length > 0 && questions.every((question) => question.stopped === null && inboxCouldDoIt(question) !== null);
}
