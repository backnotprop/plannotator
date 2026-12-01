/**
 * The list's "Show last sent" view (packages/inbox/listSentView.ts; the owner, 2026-12-01: "order the list by last
 * message I sent and then show those details"): the person's latest send in a thread, as `InboxListRow.last_sent`.
 *
 * A send is a message the person wrote: a reply or a New message, a Re-ask, a reply with answers. These are not:
 * the Inbox's own notes (`isInboxNote`: Mark read's note, the note that carries a 👍, a Tidy note, …), an action
 * item's report (`isInboxActionReport`), a routine's run divider (`isInboxRunDivider`), the Inbox's report of a
 * `:::run` or note of a saved `:::secret` (`run_note`) and a reaction (a 👍 is `ack` on the agent's message, never a
 * message; a skill emoji's reply, `skill_reaction`, is a press in the reaction tray).
 *
 * Only the rows the window and the phone read carry it (packages/server/inbox.ts `withLastSent`), never anything an
 * agent reads. Pure, and bounded: the text is cut like the row's own preview.
 */

import { cutAtWord, firstWords, replyWords } from './inbox-folding';
import { withoutInboxActionsSection } from './inbox-actions';
import { INBOX_ROW_PREVIEW_MAX } from './inbox-row-preview';
import { isInboxActionReport, isInboxNote, isInboxRunDivider, type InboxMessage, type InboxRowLastSent } from './inbox-types';

export type { InboxRowLastSent };

type SendFields = Pick<
  InboxMessage,
  'author' | 'created_at' | 'body' | 'attachments' | 'reask' | 'skill_reaction' | 'set_aside' | 'moved_note' | 'reopened' | 'not_marked' | 'ack_of' | 'tidy' | 'scheduled_run' | 'ship_note' | 'action_report' | 'run_note'
>;

/** The message is a send of the person's (see the file's comment). */
export function isInboxPersonSend(message: SendFields): boolean {
  return message.author.kind === 'person' && !isInboxNote(message) && !isInboxActionReport(message) && !isInboxRunDivider(message) && !message.skill_reaction && !message.run_note;
}

/** The store's lead line on a reply with answers, skips or action items ("Answered 2 questions.", "Answered 1 question, did 1 action item."). */
const LEAD = /^(?:Answered \d+ questions?|Skipped \d+ (?:questions?|action items?)|Did \d+ action items?|Couldn't do \d+ action items?)[^\n]*\.$/;

/**
 * A send's line: the store's lead line as written ("Answered 2 questions.") then the person's own words; a Re-ask,
 * what it asked; with neither, the files it carried. Never "You:" (everything the view shows is the person's).
 */
export function inboxLastSentText(message: Pick<InboxMessage, 'body' | 'attachments' | 'reask'>): string {
  const reasked = message.reask?.length ?? 0;
  if (reasked > 0) return reasked === 1 ? 'Asked to re-ask the open question' : `Asked to re-ask ${reasked} open questions in one message`;
  const [first = '', ...rest] = message.body.split(/\r?\n/);
  const lead = LEAD.test(first.trim()) ? first.trim() : null;
  const body = lead ? rest.join('\n') : message.body;
  const words = firstWords(replyWords(withoutInboxActionsSection(body)), INBOX_ROW_PREVIEW_MAX, INBOX_ROW_PREVIEW_MAX * 2);
  const text = [lead, words].filter(Boolean).join(' ');
  if (text) return cutAtWord(text, INBOX_ROW_PREVIEW_MAX);
  const files = (message.attachments ?? []).map((file) => file.name).filter(Boolean);
  return files.length > 0 ? cutAtWord(`${files.length} ${files.length === 1 ? 'file' : 'files'}: ${files.join(', ')}`, INBOX_ROW_PREVIEW_MAX) : '';
}

/** The person's latest send among a thread's messages (oldest first), or null when they never sent anything there. */
export function inboxLastSent(messages: readonly SendFields[]): InboxRowLastSent | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (isInboxPersonSend(message)) return { at: message.created_at, text: inboxLastSentText(message) };
  }
  return null;
}
