/**
 * Plannotator Inbox: a question that likely does not ask what the agent
 * meant: a pick-one or pick-several block with no choices, which the person
 * answers in words; or one whose `Recommended:` line names none of its
 * choices, which the card shows as an extra answer of the agent's own
 * (issue #4132). The send result (send_message, submit_guide,
 * `plannotator inbox call`) adds a line per such question. Advice only: the
 * send succeeds as it is.
 */

import { cutText } from "@plannotator/core/inbox-questions";
import type { InboxQuestionToCheck } from "@plannotator/core/inbox-questions";

/** The longest recommendation the advice quotes, in characters; a longer one is cut with "…". */
export const QUESTIONS_TO_CHECK_RECOMMENDATION_CHARS = 160;

/**
 * The send tools' advice for each such question (`inboxQuestionsToCheck`),
 * saying how to send it again in place of this one (`reply_to` the message
 * just sent, `supersedes` its `<message id>/<key>`). Never a refusal. ""
 * when there is none. The `recommended_unmatched` sentence is the owner's
 * approved wording (2026-12-01): change it only with their approval.
 */
export function questionsToCheckText(messageId: string, list: readonly InboxQuestionToCheck[]): string {
  return list
    .map((entry) => {
      const { key, position } = entry;
      if ("recommended_unmatched" in entry && typeof entry.recommended_unmatched === "string") {
        const recommendation = cutText(entry.recommended_unmatched.replace(/\s+/g, " ").trim(), QUESTIONS_TO_CHECK_RECOMMENDATION_CHARS);
        return ` Question ${position}'s Recommended line ("${recommendation}") names none of its choices, so the card shows it as an extra answer of your own. If you meant one of the choices, send it again with reply_to "${messageId}" and supersedes "${messageId}/${key}", writing that choice's label after \`Recommended:\`.`;
      }
      if (!("no_choices" in entry) || typeof entry.no_choices !== "string") return "";
      return ` Question ${position} is a \`${entry.no_choices}\` with no choices, so the person answers it in words. To offer choices, send it again with reply_to "${messageId}" and supersedes "${messageId}/${key}", each choice as \`- [ ] label\`; for an answer in words, write \`:::question-text\`.`;
    })
    .join("");
}

/**
 * The structured send result's lists: `questions_to_check` keeps only the
 * no-choices entries (its shape since it shipped, so an older `plannotator
 * inbox call` that reads it prints them right), and the unmatched
 * recommendations go in `recommended_unmatched`, which an older CLI ignores.
 */
export function questionsToCheckFields(list: readonly InboxQuestionToCheck[]): {
  questions_to_check?: InboxQuestionToCheck[];
  recommended_unmatched?: InboxQuestionToCheck[];
} {
  const noChoices = list.filter((entry) => "no_choices" in entry);
  const unmatched = list.filter((entry) => "recommended_unmatched" in entry);
  return {
    ...(noChoices.length > 0 ? { questions_to_check: noChoices } : {}),
    ...(unmatched.length > 0 ? { recommended_unmatched: unmatched } : {}),
  };
}
