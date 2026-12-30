/**
 * The person's own sent reply, as the window shows it to them (display only).
 *
 * The store writes a reply's body for the agent (core's
 * `composeInboxReplyBody`): "Answered 2 questions.", the person's words, a
 * line about the questions still open, then "## Answers to your questions"
 * with `### Q1. <prompt> (line 4)` blocks. That text is what agents receive
 * and it is kept as it is. The person sees their words, then a short list of
 * what they answered, read from the questions themselves (each sent question
 * names the reply that carried it, `sent_reply_id`), then the comments and
 * files as before. `splitInboxReplyBody` takes the agent-facing parts out of
 * the words. The folded line (`replyWords`) and search read the words with
 * their own, looser rule; for a body the store wrote they give the same text.
 */
import { isInboxActionReport, isInboxNote, type InboxMessageWire, isAgentAuthor, isPersonAuthor } from '@plannotator/core/inbox-types';
import { inboxQuestionPlace, inboxQuestionsInPlaceOrder, splitInboxReplyBody, type InboxReplyBodyParts } from '@plannotator/core/inbox-questions';
import { withoutInboxActionsSection } from '@plannotator/core/inbox-actions';
import { withoutInboxSkillsBlock } from '@plannotator/core/skill-reference-block';
import { cleanInline } from './folding';
import { hasUnsplitFeedback, splitReplyFeedback } from './replyFeedback';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { pickWords } from './components/ReplacedQuestion';

/** One answer a sent reply carried. */
export interface SentAnswer {
  /** `<message id>/<key>`. */
  id: string;
  messageId: string;
  key: string;
  /** The question's number in its message (Q1, Q2…), as its card numbers it. */
  number: number;
  /** The prompt as plain text (the row cuts it with an ellipsis; its tooltip shows it whole). */
  prompt: string;
  /** The answer's words: the pick, Other, the text, a note; "Skipped" for a skip. */
  answer: string;
  skipped: boolean;
  /** The pick alone (the card's "Your pick" words) and the note alone, for the sent reply's quiet list (SentFeedback). */
  pick?: string;
  note?: string | null;
}

/** An answer's words as its row shows them: the card's "Your pick" words, then a note (ReplyAnswers' rule). */
function answerWords(answer: QuestionAnswer): string {
  const words = pickWords(answer);
  const note = answer.note?.trim();
  if (!note) return words;
  return words ? `${words} · Note: ${note}` : `Note: ${note}`;
}

/** The answers a reply carried, one group per asking message, in thread order. */
export interface SentAnswerGroup {
  messageId: string;
  /** The asking message as a group heading names it ("Claude Code's message, 2:58 PM"; "plan.md in Claude Code's message, 2:58 PM" for a file's questions). */
  name: string;
  /** The attached file the group's questions were asked in (issue #2828), or absent for the message's body. */
  file?: { id: string; name: string } | null;
  answers: SentAnswer[];
}

/** A group heading for the questions inside an attached file: "plan.md in Claude Code's message, 2:58 PM". */
export function fileGroupName(fileName: string, messageName: string): string {
  return `${fileName} in ${messageName}`;
}

/**
 * The answers `reply` sent, read from the thread's questions (`sent_reply_id`
 * names the reply that carried each), grouped by the message that asked, in
 * thread order and card order. Action items are not questions and are left
 * out (they have their own checklist card).
 */
export function sentAnswersOf(reply: InboxMessageWire, messages: readonly InboxMessageWire[], nameOf: (message: InboxMessageWire) => string): SentAnswerGroup[] {
  if (!isPersonAuthor(reply.author)) return [];
  const groups: SentAnswerGroup[] = [];
  for (const message of messages) {
    if (!isAgentAuthor(message.author)) continue;
    // The body's questions, then each attached file's (issue #2828), each file a group of its own: it numbers its own cards.
    const sent = inboxQuestionsInPlaceOrder((message.questions ?? []).filter((q) => q.sent_reply_id === reply.id && q.answer !== null));
    let place: string | null | undefined;
    for (const q of sent) {
      const here = inboxQuestionPlace(q);
      if (here !== place) {
        place = here;
        groups.push({
          messageId: message.id,
          name: q.attachment ? fileGroupName(q.attachment.name, nameOf(message)) : nameOf(message),
          ...(q.attachment ? { file: { id: q.attachment.id, name: q.attachment.name } } : {}),
          answers: [],
        });
      }
      groups.at(-1)!.answers.push({
        id: `${message.id}/${q.key}`,
        messageId: message.id,
        key: q.key,
        number: q.position + 1,
        prompt: cleanInline(q.prompt).replace(/\s+/g, ' ').trim(),
        answer: answerWords(q.answer!),
        skipped: q.answer!.skipped === true,
        pick: pickWords(q.answer!),
        note: q.answer!.note?.trim() || null,
      });
    }
  }
  return groups;
}

/**
 * How to draw a person's message body (its skills block already taken off):
 * the parts, or null to draw it as it was sent. Only the person's own replies
 * are split, never an Inbox note (set aside, reopened, 👍) or an action
 * report. A body whose answers section was found is split only when the
 * answers can be listed from the questions, so no answer ever disappears from
 * the screen.
 */
export function sentReplyParts(message: InboxMessageWire, body: string, answers: readonly SentAnswerGroup[]): InboxReplyBodyParts | null {
  if (!isPersonAuthor(message.author) || isInboxNote(message) || isInboxActionReport(message) || (message.reask?.length ?? 0) > 0) return null;
  const parts = splitInboxReplyBody(body);
  if (!parts.changed) return null;
  if (parts.answers && answers.length === 0) return null;
  return parts;
}

/**
 * The person's own words to draw in place of the words cut from the body (`own_words`, kept apart by the store at
 * send), or null to draw the body as before. Only when nothing the body carries is lost by it: the reply's parts
 * were found and its answers can be listed (`replyParts`), or the body has none of the store's framing at all (no
 * first line, still-open line or answers section, no action items' section left in it). A reply whose answers
 * section names no question this window has, a Re-ask, an Inbox note or an action report draws its body whole, as
 * before. A skills block is never part of the words (records written before the store took it off still hold it):
 * the body's block is folded behind the skills line.
 *
 * `sent`: the body as drawn before the cut (its skills block, PR details and quote lead off; the action items'
 * section off when the reply's action items are drawn as rows).
 */
export function ownWordsShown(message: InboxMessageWire, sent: string, replyParts: InboxReplyBodyParts | null): string | null {
  if (!isPersonAuthor(message.author) || typeof message.own_words !== 'string' || message.skill_reaction || message.nudge) return null;
  if (isInboxNote(message) || isInboxActionReport(message) || (message.reask?.length ?? 0) > 0) return null;
  if (withoutInboxActionsSection(sent) !== sent.trim()) return null;
  if (replyParts === null && splitInboxReplyBody(sent).changed) return null;
  // Feedback the split leaves in the words (a running app's comments, a pull request's): only the body draws it.
  if (hasUnsplitFeedback(replyParts ? replyParts.rest : sent)) return null;
  // Words that themselves read as the store's framing (a still-open line, an answers section, a feedback heading):
  // the body is cut inside them, and the part after the cut would be drawn again after the own words.
  const own = withoutInboxSkillsBlock(message.own_words).trim();
  if (splitInboxReplyBody(own).changed || splitReplyFeedback(own) !== null || hasUnsplitFeedback(own) || withoutInboxActionsSection(own) !== own) return null;
  return own;
}
