/**
 * The list's Last sent view ("Show last sent" until 2026-12-04; packages/inbox/listSentView.ts; the owner, 2026-12-01: "order the list by last
 * message I sent and then show those details"): the person's latest send in a thread, as `InboxListRow.last_sent`.
 *
 * A send is a message the person wrote: a reply or a New message, a Re-ask, a reply with answers. These are not:
 * the Inbox's own notes (`isInboxNote`: Mark read's note, the note that carries a 👍, a Tidy note, …), an action
 * item's report (`isInboxActionReport`), a routine's run divider (`isInboxRunDivider`), the Inbox's report of a
 * `:::run` or note of a saved `:::secret` (`run_note`), the person's coordinator's answer or plan reply
 * (`isInboxCoordinatorReply`) and a reaction (a 👍 is `ack` on the agent's message, never a
 * message; a skill emoji's reply, `skill_reaction`, is a press in the reaction tray).
 *
 * Only the rows the window and the phone read carry it (packages/server/inbox.ts `withLastSent`), never anything an
 * agent reads. Pure, and bounded: the text is cut like the row's own preview.
 */

import { cutAtWord, firstWords, inboxBeforeSendSections, replyWords } from './inbox-folding';
import { inboxPlanDidWords, withoutInboxActionsSection } from './inbox-actions';
import { INBOX_ROW_PREVIEW_MAX } from './inbox-row-preview';
import { artifactPageWords } from './artifact-action';
import { isInboxActionReport, isInboxCoordinatorReply, isInboxNote, isInboxRunDivider, type InboxMessage, type InboxRowLastSent } from './inbox-types';

export type { InboxRowLastSent };

type SendFields = Pick<
  InboxMessage,
  'author' | 'created_at' | 'body' | 'attachments' | 'reask' | 'skill_reaction' | 'set_aside' | 'moved_note' | 'reopened' | 'not_marked' | 'ack_of' | 'tidy' | 'scheduled_run' | 'ship_note' | 'action_report' | 'run_note' | 'plan_result' | 'coordinator_note'
>;

/** The message is a send of the person's (see the file's comment). */
export function isInboxPersonSend(message: SendFields): boolean {
  return message.author.kind === 'person' && !isInboxNote(message) && !isInboxActionReport(message) && !isInboxRunDivider(message) && !message.skill_reaction && !message.run_note && !isInboxCoordinatorReply(message);
}

/** The cut at a Send's own sections lives beside `replyWords`, which makes it (inbox-folding.ts); importable here as before. */
export { inboxBeforeSendSections };

/** The store's lead line on a reply with answers, skips or action items ("Answered 2 questions.", "Answered 1 question, did 1 action item."). */
const LEAD = /^(?:Answered \d+ questions?|Skipped \d+ (?:questions?|action items?)|Did \d+ action items?|Couldn't do \d+ action items?)[^\n]*\.$/;

/** The comments a send carried, each as the person wrote it (oldest first): read only when the send has no words of its own. */
export type InboxSentComments = () => readonly string[];

/**
 * A send's line: the store's lead line as written ("Answered 2 questions.") then the person's own words; a Re-ask,
 * what it asked. The words never include what the Send appended after them (the feedback sections around the
 * comments, the action items' report: `inboxBeforeSendSections`); with no words typed, the comments it carried are
 * the person's words (a reply that only comments on the agent's message or a picture). With neither, the files it
 * carried. Never "You:" (everything the view shows is the person's).
 */
export function inboxLastSentText(message: Pick<InboxMessage, 'body' | 'attachments' | 'reask' | 'plan_result'> & Partial<Pick<InboxMessage, 'page_actions' | 'pressed_in_page'>>, comments: InboxSentComments = () => []): string {
  const reasked = message.reask?.length ?? 0;
  if (reasked > 0) return reasked === 1 ? 'Asked to re-ask the open question' : `Asked to re-ask ${reasked} open questions in one message`;
  // A plan card's Start or Send back: what the person did (inbox-plan-block.ts), never the lead the agent reads.
  const planDid = inboxPlanDidWords(message);
  if (planDid) return planDid;
  // "Sent from the page" (its row, or an answer pressed in the page): what was pressed, as the list row says it.
  const pageWords = artifactPageWords(message);
  if (pageWords) return cutAtWord(pageWords, INBOX_ROW_PREVIEW_MAX);
  const [first = '', ...rest] = message.body.split(/\r?\n/);
  const lead = LEAD.test(first.trim()) ? first.trim() : null;
  const body = lead ? rest.join('\n') : message.body;
  const firstOf = (markdown: string) => firstWords(markdown, INBOX_ROW_PREVIEW_MAX, INBOX_ROW_PREVIEW_MAX * 2);
  // `replyWords` stops where the Send's own sections start (`inboxBeforeSendSections`).
  const words = firstOf(replyWords(withoutInboxActionsSection(body))) || firstOf(comments().join('\n\n'));
  const text = [lead, words].filter(Boolean).join(' ');
  if (text) return cutAtWord(text, INBOX_ROW_PREVIEW_MAX);
  const files = (message.attachments ?? []).map((file) => file.name).filter(Boolean);
  return files.length > 0 ? cutAtWord(`${files.length} ${files.length === 1 ? 'file' : 'files'}: ${files.join(', ')}`, INBOX_ROW_PREVIEW_MAX) : '';
}

/**
 * The person's latest send among a thread's messages (oldest first), or null when they never sent anything there.
 * `commentsOf`: the comments a send carried (the store's annotation records with its `sent_reply_id`).
 */
export function inboxLastSent(messages: readonly (SendFields & Pick<InboxMessage, 'id'>)[], commentsOf: (messageId: string) => readonly string[] = () => []): InboxRowLastSent | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (isInboxPersonSend(message)) return { at: message.created_at, text: inboxLastSentText(message, () => commentsOf(message.id)) };
  }
  return null;
}
