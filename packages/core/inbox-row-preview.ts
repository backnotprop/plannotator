/**
 * A list row's grey line (approval "inbox-row-latest-preview", 2026-11-09): the thread's latest message as plain
 * text, like a mail app's. The store picks the message (`InboxStore.listRow`: the newest unread agent message while
 * one is unread, else the newest message, the Inbox's own notes read past) and these words say it:
 *
 * - an agent message that asks: "Asked: <its first open question's prompt>";
 * - else its first words (markdown, fences, tables and question blocks dropped);
 * - else an open action item ("Action item: …"), its files ("2 files: a.zip, b.png"), its guided review's title;
 * - the person's reply: "You: <their words>"; with no words, "You answered: <the picks>" (or "You skipped 2
 *   questions"), else "You: <the comments it carried>", else "You: <its files>", else (comments the caller
 *   cannot read) "You sent comments". Never the Inbox's own feedback text after the words. Words an agent wrote that
 *   the store keeps under the person (a coordinator's start or answer) read the same way under that agent's name.
 *
 * Pure, and bounded: the text is cut at a word near `INBOX_ROW_PREVIEW_MAX` characters, whatever the body's size.
 */

import { inboxNoteAuthor, isPersonAuthor } from './inbox-author';
import { answerWords, carriesSendSections, cleanInline, cutAtWord, firstWords, joinAnswers, replyWords, SENT_COMMENTS } from './inbox-folding';
import type { InboxListRow, InboxMessage, InboxQuestion } from './inbox-types';
import { inboxPermissionCommandPreview, isInboxPermissionSession, INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DENY, INBOX_PERMISSION_TERMINAL } from './inbox-permission';
import { skillReactionText } from './inbox-skill-reaction';
import { artifactActionsPreview } from './artifact-action';
import { personThreadSubjectWords } from './inbox-thread-subject';
import { inboxPlanDidWords, parseInboxPlanBlock } from './inbox-plan-block';

/** The longest the row's line is (characters, before its "…"): two lines of a three-line row, one wide row. */
export const INBOX_ROW_PREVIEW_MAX = 160;

/** The longest `subject_line` is (characters, before its "…"). */
export const INBOX_ROW_SUBJECT_LINE_MAX = 120;

/** The line a person's thread took its shortened subject from (`derivePersonThreadSubject`); nothing for a whole subject, or one that is not that line's start. */
export function inboxRowSubjectLine(body: string, subject: string | null): Pick<InboxListRow, 'subject_line'> {
  if (!subject?.endsWith('…')) return {};
  // The start of a long body is plenty: a line further down than this keeps the short subject.
  const words = personThreadSubjectWords(body.slice(0, 8192));
  if (!words?.startsWith(subject.slice(0, -1))) return {};
  // No full stop at its end, as a subject has none.
  const line = cutAtWord(words.replace(/(?<!\.)\.$/, ''), INBOX_ROW_SUBJECT_LINE_MAX);
  return line === subject ? {} : { subject_line: line };
}

/** A message's words for its row (`firstWords`, of the person's own words on a reply). The store keeps these per record. */
export function inboxRowPreviewWords(message: Pick<InboxMessage, 'author' | 'body' | 'skill_reaction'> & Partial<Pick<InboxMessage, 'page_actions'>>): string {
  // A skill emoji's reply: its words "🦃 /bro" (inbox-skill-reaction.ts).
  const reaction = skillReactionText(message);
  if (reaction) return reaction;
  // "Sent from the page" (artifact-action.ts): what was pressed, never the agent's lead line.
  if (message.page_actions) return firstWords(artifactActionsPreview(message.page_actions.actions), INBOX_ROW_PREVIEW_MAX, INBOX_ROW_PREVIEW_MAX * 2);
  // Twice the cut of kept text is plenty: the rest of a long body is never read.
  return firstWords(isPersonAuthor(message.author) ? replyWords(message.body) : message.body, INBOX_ROW_PREVIEW_MAX, INBOX_ROW_PREVIEW_MAX * 2);
}

/** What the line reads of a question: the wire's `InboxQuestion`, or the store's record with its state worked out. */
export type InboxRowPreviewQuestion = Pick<InboxQuestion, 'kind' | 'prompt' | 'state' | 'answer'> & { orphaned?: boolean; permission?: boolean };

/** A question still asking something: not replaced, not orphaned. */
const live = (q: InboxRowPreviewQuestion) => q.state !== 'superseded' && !q.orphaned;

const plain = (text: string) => cleanInline(text).replace(/\s+/g, ' ').trim();

/** "1 file: a.zip", "2 files: a.zip, b.png". */
function filesLine(names: readonly string[]): string {
  return `${names.length} ${names.length === 1 ? 'file' : 'files'}: ${names.join(', ')}`;
}

export interface InboxRowPreviewInput {
  message: Pick<InboxMessage, 'author' | 'body' | 'attachments' | 'guide' | 'reask' | 'skill_reaction' | 'plan_result' | 'coordinator_note'>;
  /** `inboxRowPreviewWords(message)`, when the caller keeps it. */
  words?: string;
  /** An agent message's own questions and action items. */
  questions?: readonly InboxRowPreviewQuestion[];
  /** A person's reply: the thread's questions whose answer it carried (`sent_reply_id`). */
  answered?: readonly InboxRowPreviewQuestion[];
  /** A person's reply: the words of the comments it carried, oldest first; read only when it has no words or answers. */
  comments?: () => readonly string[];
}

/** The row's line for one message, or null when it has nothing to say. */
export function inboxRowPreview(input: InboxRowPreviewInput): string | null {
  return inboxRowPreviewParts(input).latest_preview ?? null;
}

/** The line of a side note the person has not seen (inbox-side-notes.ts): "Heads up · <headline>". */
export const inboxSideNotePreview = (note: { label: string; line: string }): string => cutAtWord(`${note.label} · ${note.line}`, INBOX_ROW_PREVIEW_MAX);

/** Keep the boundary between code and the Inbox's words, even when the command itself contains “· +N lines”. */
export function inboxRowPreviewParts(input: InboxRowPreviewInput): Pick<InboxListRow, 'latest_preview' | 'latest_command'> {
  const { message } = input;
  const asking = input.questions?.find((q) => live(q) && q.kind !== 'action' && (q.state === 'open' || q.state === 'picked'));
  if (asking && message.author.kind === 'agent' && isInboxPermissionSession(message.author.session)) {
    const command = inboxPermissionCommandPreview(message.body, asking.prompt);
    if (command) return { latest_preview: cutAtWord(command.text, INBOX_ROW_PREVIEW_MAX), latest_command: command.start.length };
  }
  return { latest_preview: rowText(input, asking) };
}

function rowText(input: InboxRowPreviewInput, asking?: InboxRowPreviewQuestion): string | null {
  const { message } = input;
  let read: string | undefined = input.words;
  // Read only when the line gets that far (an agent's question comes first).
  const wordsOf = () => (read ??= inboxRowPreviewWords(message));
  const cut = (text: string) => (text ? cutAtWord(text, INBOX_ROW_PREVIEW_MAX) : null);
  const files = (message.attachments ?? []).map((file) => file.name).filter(Boolean);
  if (isPersonAuthor(message.author)) {
    const who = inboxNoteAuthor(message)?.name ?? 'You';
    // A Re-ask note: what the person did (the thread's folded line says it the same way).
    const reasked = message.reask?.length ?? 0;
    if (reasked > 0) return `${who}: ${reasked === 1 ? 'Asked to re-ask the open question' : `Asked to re-ask ${reasked} open questions in one message`}`;
    // A plan card's Start or Send back: "You started the plan" (never the lead line the agent reads).
    const planDid = inboxPlanDidWords(message);
    if (planDid) return `${who} ${planDid.charAt(0).toLowerCase()}${planDid.slice(1)}`;
    const words = wordsOf();
    if (words) return cut(`${who}: ${words}`);
    const answers = (input.answered ?? []).filter((q) => q.answer !== null && q.kind !== 'action');
    const picked = answers.filter((q) => q.answer!.skipped !== true);
    if (picked.length === 1 && picked[0]!.permission) {
      const selected = picked[0]!.answer!.selected[0];
      if (selected === INBOX_PERMISSION_ALLOW_ONCE) return `${who} approved`;
      if (selected === INBOX_PERMISSION_TERMINAL) return `${who} continued in Claude Code`;
      if (selected === INBOX_PERMISSION_DENY) return `${who} denied`;
    }
    // A note-only answer reads as its note, the sent reply's "Note: …" (no empty part between the semicolons).
    const said = picked.map((q) => answerWords(q.answer!) || (q.answer!.note?.trim() ? `Note: ${q.answer!.note.trim()}` : '')).filter(Boolean);
    if (said.length > 0) return cut(`${who} answered: ${joinAnswers(said)}`);
    if (answers.length > 0 && picked.length === 0) return `${who} skipped ${answers.length} ${answers.length === 1 ? 'question' : 'questions'}`;
    // Only comments: they are the person's words (the Last sent view reads them the same way, inbox-last-sent.ts).
    const commented = firstWords((input.comments?.() ?? []).join('\n\n'), INBOX_ROW_PREVIEW_MAX, INBOX_ROW_PREVIEW_MAX * 2);
    if (commented) return cut(`${who}: ${commented}`);
    if (files.length > 0) return cut(`${who}: ${filesLine(files)}`);
    // Comments the caller cannot read (the feedback text after the words is the Inbox's, never shown as theirs).
    if (carriesSendSections(message.body)) return `${who} ${SENT_COMMENTS.toLowerCase()}`;
    return null;
  }
  if (asking) return cut(`Asked: ${plain(asking.prompt)}`);
  // A plan to start (`:::plan`): "Plan: <the plan in one sentence>".
  const plan = parseInboxPlanBlock(message.body);
  if (plan) return cut(`Plan: ${plain(plan.summary ?? plan.steps[0]!.title)}`);
  const words = wordsOf();
  if (words) return words;
  const todo = input.questions?.find((q) => live(q) && q.kind === 'action' && q.state === 'open');
  if (todo) return cut(`Action item: ${plain(todo.prompt).replace(/(?<![?.!:])[?.!:]+$/, '')}`);
  if (files.length > 0) return cut(filesLine(files));
  if (message.guide?.title) return cut(plain(message.guide.title));
  return null;
}
