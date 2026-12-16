import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import { splitInboxReplyBody } from "@plannotator/core/inbox-questions";
import { inboxBeforeSendSections } from "@plannotator/core/inbox-last-sent";
import { withoutInboxSkillsBlock } from "@plannotator/core/skill-reference-block";

/**
 * The person's own words in a reply as stored (approval "board-hashtags"), for a card made later for its
 * thread (`threadTaggedInitiative`): without the reply's first line, the still-open line and the answers
 * section (`splitInboxReplyBody`), the action items' report (`withoutInboxActionsSection`) and the skills block, cut where a Send appends its own sections (the
 * action items, the annotations' feedback, which quote plans and files): only at those headings, each after
 * a blank line, never inside a code fence (`inboxBeforeSendSections`). The person's own headings and fenced `# comments` stay words.
 * At send time the reply's words are read directly (`sendReply`), and a New message's body is its words.
 */
export function personWords(body: string): string {
  return inboxBeforeSendSections(splitInboxReplyBody(withoutInboxActionsSection(withoutInboxSkillsBlock(body))).words);
}
