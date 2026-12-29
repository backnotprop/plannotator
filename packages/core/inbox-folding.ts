/**
 * Folding a thread (design record, not in this repo; variant "Land"): which
 * messages open and which fold to one line when a thread opens, which read
 * messages hide in the middle of a long run, what a folded line says, and
 * which messages are new since the person's last look. Pure: the thread pane
 * (components/Thread.tsx) draws what these decide.
 */

import { isPersonAuthor } from './inbox-author';
import { isInboxActionReport, isInboxAssistantRelay, isInboxCoordinatorReply, isInboxNote, isInboxRunDivider, type InboxAnnotationRecord, type InboxMessageWire, type InboxQuestion, type InboxThread } from './inbox-types';
import { QUESTION_ANSWERS_HEADING, type QuestionAnswer } from './question-block';
import { INBOX_STILL_OPEN_LINE, inboxQuestionWaitsForList, sliceText } from './inbox-questions';
import { withoutInboxSkillsBlock } from './skill-reference-block';
import { INLINE_DESTINATION, stripInlineMarkup } from './inline-markdown';
import { withoutInboxReplyQuoteLead } from './inbox-reply-quote';
import { withoutInboxThreadMentions } from './inbox-thread-mention';
import { parseInboxRunBlocks, parseInboxSecretBlocks } from './inbox-run-blocks';
import { skillReactionText } from './inbox-skill-reaction';
import { inboxPlanDidWords } from './inbox-plan-block';
import { INBOX_ACTIONS_HEADING } from './inbox-actions';
import { INBOX_ATTACHMENT_FEEDBACK_TITLE, INBOX_GUIDE_FEEDBACK_TITLE, INBOX_LIVE_SITE_FEEDBACK_TITLE, INBOX_MESSAGE_FEEDBACK_TITLE, INBOX_OWN_MESSAGE_FEEDBACK_TITLE, INBOX_PULL_FEEDBACK_TITLE_LINE } from './inbox-review';
import { codeFenceCloseIndex } from './markdown-structure';

/**
 * Where "new since you looked" starts: the seq of the person's last look at
 * the thread, or of their own last reply (a reply is a look at everything
 * before it, unless it came from a card: `read_to`), whichever is later. The Inbox's own notes (Mark read's
 * set-aside note, a late Undo's reopened note) are not a reply and not a
 * look. Read from the thread as it was BEFORE the window records the next
 * look, and kept until the person leaves the thread. Null when the payload
 * carries no seqs (an older Inbox): nothing is new then.
 */
export function lookBoundary(thread: InboxThread): number | null {
  if (thread.messages.length === 0 || thread.messages.some((m) => typeof m.seq !== 'number')) return null;
  const seen = thread.messages[0]!.person_seen_seq ?? 0;
  return Math.max(seen, personLookSeq(thread.messages));
}

/** How far the person's own replies are a look: everything before each, or the message its card showed (`read_to`). 0 for none. */
export function personLookSeq(messages: readonly InboxMessageWire[]): number {
  let seen = 0;
  for (const message of messages) {
    if (!isPersonLook(message)) continue;
    const at = message.read_to === undefined ? message : messages.find((m) => m.id === message.read_to);
    seen = Math.max(seen, at?.seq ?? 0);
  }
  return seen;
}

/**
 * A thread's last message with the Inbox's own notes read past (the one a reply's line sits on). The person's
 * assistant's words passed on to the thread's agent are not read past: they carry their own delivery line.
 */
export function lastNonNote(messages: readonly InboxMessageWire[]): InboxMessageWire | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (!isInboxNote(messages[i]!) || isInboxAssistantRelay(messages[i]!)) return messages[i];
  return undefined;
}

/** The person's own message (a reply or a New message), never one of the Inbox's notes. */
export function isPersonReply(message: InboxMessageWire): boolean {
  return isPersonAuthor(message.author) && !isInboxNote(message);
}

/**
 * The person's own message that counts as a look: a reply or a New message,
 * never the Inbox's notes nor an action item's report (the Inbox writes it seconds
 * after the click, so agent news that landed meanwhile stays new), nor a routine's
 * run divider (written on the routine's clock: an earlier run's unread result stays new), nor the person's
 * coordinator's answer or plan reply (`isInboxCoordinatorReply`: the person did not see what it answered).
 */
export function isPersonLook(message: InboxMessageWire): boolean {
  return isPersonReply(message) && !isInboxActionReport(message) && !isInboxRunDivider(message) && !isInboxCoordinatorReply(message);
}

/** The agent messages after the boundary: new since the person's last look. */
export function newSinceLook(messages: readonly InboxMessageWire[], boundary: number | null): Set<string> {
  const out = new Set<string>();
  if (boundary === null) return out;
  for (const message of messages) {
    if (message.author.kind === 'agent' && typeof message.seq === 'number' && message.seq > boundary) out.add(message.id);
  }
  return out;
}

/** A question that still asks something: not replaced, not orphaned. */
const live = (q: InboxQuestion) => q.state !== 'superseded' && q.state !== 'answered_in_reply' && !q.orphaned;

/** The message holds a pick the person has not sent. */
export function holdsUnsentPick(message: InboxMessageWire): boolean {
  return (message.questions ?? []).some((q) => q.state === 'picked');
}

/**
 * An agent's message holding a `:::run` or `:::secret` card: it stays open like one with a pick, so a run's card
 * (its result, Run again, a field) is not folded away under the person's reply that its run wrote.
 */
export function holdsRunCard(message: InboxMessageWire): boolean {
  return message.author.kind === 'agent' && /^[ \t]*:::[ \t]*(run|secret)\b/im.test(message.body) && (parseInboxRunBlocks(message.body).length > 0 || parseInboxSecretBlocks(message.body).length > 0);
}

export interface FoldPlan {
  /** The messages that open folded to one line. */
  folded: Set<string>;
  /**
   * The middle of each long run of read, folded messages, hidden behind
   * "N earlier messages": a run of 4 or more keeps its first and its last
   * two. Decided once when the thread opens.
   */
  hidden: string[][];
}

/**
 * The most messages a thread opens on when more than this many are new
 * (approval "inbox-thread-fold-unread"): the newest ones, read or unread.
 * The middle fold's step is the same 20 (Thread.tsx `FOLD_STEP`).
 */
export const OPEN_NEWEST_MAX = 20;

/** The message that gave a card to an agent, withdrawn while its thread holds later ones. A coordinator's `passed_on` reply names no session. */
export const startWithdrawn = (message: InboxMessageWire): boolean => !!message.passed_on && !!message.to && !message.delivery && !message.taken_back_at;

/**
 * How a thread opens: a message is shown in full when it is new since the
 * last look, holds a pick not yet sent or a file that waits for approval, was withdrawn, or is the last message; every other
 * message folds. A one-message thread folds nothing (it looks as it always
 * did), and so does a thread whose seqs are unknown (an older Inbox: the
 * window cannot tell what was read).
 *
 * More than OPEN_NEWEST_MAX new: only the newest OPEN_NEWEST_MAX messages
 * open by the rule above. The new ones older than those fold and hide behind
 * one middle fold of their own, from the first new message down to the
 * newest OPEN_NEWEST_MAX (the read messages above it fold as before), so the
 * "New since you looked" line sits right above that fold and the thread
 * opens where it did. The thread's first message is never hidden. One
 * holding a pick not sent, or a run or secret card (holdsRunCard), stays open, as before.
 */
export function planFolds(messages: readonly InboxMessageWire[], fresh: ReadonlySet<string>, boundary: number | null): FoldPlan {
  const folded = new Set<string>();
  const hidden: string[][] = [];
  if (messages.length < 2 || boundary === null) return { folded, hidden };
  const last = messages[messages.length - 1]!;
  // The last real message stays open too when the Inbox's notes trail it: it
  // carries the reply's "Saved for / Delivered to" line.
  const lastReal = lastNonNote(messages);
  // Past OPEN_NEWEST_MAX new: the new messages from the first one down to the newest OPEN_NEWEST_MAX hide.
  const firstNew = messages.findIndex((m) => fresh.has(m.id));
  const many = messages.reduce((n, m) => n + (fresh.has(m.id) ? 1 : 0), 0) > OPEN_NEWEST_MAX;
  const newestFrom = many ? messages.length - OPEN_NEWEST_MAX : messages.length;
  let run: string[] = [];
  let early: string[] = [];
  const flush = () => {
    if (run.length >= 4) hidden.push(run.slice(1, run.length - 2));
    run = [];
  };
  const flushEarly = () => {
    if (early.length > 0) hidden.push(early);
    early = [];
  };
  messages.forEach((message, index) => {
    const pick = holdsUnsentPick(message) || message.approval_waits === true || message.no_turn !== undefined || message.stuck !== undefined || holdsRunCard(message) || startWithdrawn(message);
    if (many && index >= firstNew && index < newestFrom) {
      flush();
      if (pick) {
        flushEarly();
        return;
      }
      folded.add(message.id);
      // The first message stays as its line, above the fold.
      if (index > 0) early.push(message.id);
      return;
    }
    flushEarly();
    const open = fresh.has(message.id) || pick || message === last || message === lastReal;
    if (open) {
      flush();
      return;
    }
    folded.add(message.id);
    run.push(message.id);
  });
  flushEarly();
  flush();
  return { folded, hidden };
}

/**
 * The words an answer reads as: "Pagefind", "Guides, API reference", "skipped".
 * A picked label shows as its plain words (`plainLabel`); Other and free text
 * are the person's own words, shown as typed.
 */
export function answerWords(answer: QuestionAnswer): string {
  if (answer.skipped) return 'skipped';
  const parts = answer.selected.map(plainLabel);
  if (answer.other) parts.push(answer.other);
  if (answer.text) parts.push(answer.text);
  return parts.join(', ');
}

/** One answered question on a folded line: its prompt, then the answer. */
export interface AnsweredPart {
  /** The prompt as the line shows it: plain, cut at a word near 40 characters. */
  prompt: string;
  /** The whole prompt, plain: the line's title and its screen-reader label. */
  full: string;
  answer: string;
}

/**
 * A folded line's snippet: the person's answers, or first words (see
 * `foldSnippet`).
 */
export type FoldSnippet = { kind: 'answers'; parts: AnsweredPart[] } | { kind: 'words'; text: string };

/** How long a prompt may run on a folded line before it is cut, so the answer after it stays in view. */
export const SNIPPET_PROMPT_MAX = 40;

/** A prompt without its inline markdown and its closing punctuation. */
function plainPrompt(prompt: string): string {
  return cleanInline(prompt).replace(/\s+/g, ' ').trim().replace(/(?<![?.!:])[?.!:]+$/, '');
}

/** Cut at a word boundary near `max` characters, with "…". */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  // One character more, so a word that ends exactly at `max` is kept whole.
  const space = text.slice(0, max + 1).lastIndexOf(' ');
  return `${(space > max * 0.5 ? text.slice(0, space) : sliceText(text, max)).replace(/[\s,;:.]+$/, '')}…`;
}

function answeredParts(questions: readonly InboxQuestion[]): AnsweredPart[] {
  return questions.map((q) => {
    const full = plainPrompt(q.prompt);
    return { prompt: cutAtWord(full, SNIPPET_PROMPT_MAX), full, answer: answerWords(q.answer!) };
  });
}

const ANSWERS_HEADING_LINE = new RegExp(`^#{1,6}\\s+${QUESTION_ANSWERS_HEADING}\\s*$`);

/**
 * The sections a Send appends after the person's words: the action items' report, and the feedback the comments
 * carry (on the agent's messages, the person's own, the attached files, a guided review, a running site, a pull
 * request review). The Inbox's words around the person's comments, never words the person typed.
 */
const SEND_APPENDED_HEADINGS: ReadonlySet<string> = new Set([
  `## ${INBOX_ACTIONS_HEADING}`,
  `# ${INBOX_MESSAGE_FEEDBACK_TITLE}`,
  `# ${INBOX_OWN_MESSAGE_FEEDBACK_TITLE}`,
  `# ${INBOX_ATTACHMENT_FEEDBACK_TITLE}`,
  `# ${INBOX_GUIDE_FEEDBACK_TITLE}`,
  `# ${INBOX_LIVE_SITE_FEEDBACK_TITLE}`,
]);

/**
 * `text` cut where a Send's own sections start: at one of their headings, at the start or after a blank line, never
 * inside a code fence. The person's own headings and fenced `# comments` stay. Shared's `personWords` cuts the same way.
 * (Here, not in inbox-last-sent.ts, which re-exports it: `replyWords` cuts with it and inbox-last-sent imports this file.)
 */
export function inboxBeforeSendSections(text: string): string {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i]!)) {
      i = codeFenceCloseIndex(lines, i);
      continue;
    }
    const line = lines[i]!.trimEnd();
    if ((SEND_APPENDED_HEADINGS.has(line) || INBOX_PULL_FEEDBACK_TITLE_LINE.test(line)) && (i === 0 || lines[i - 1]!.trim() === '')) return lines.slice(0, i).join('\n');
  }
  return text;
}

/** What a reply that only carried the Send's own sections says when its comments cannot be read (no words, answers or files). */
export const SENT_COMMENTS = 'Sent comments';

/** The body carries one of the Send's own sections (`inboxBeforeSendSections` cuts something). */
export function carriesSendSections(body: string): boolean {
  const text = withoutInboxSkillsBlock(body);
  return inboxBeforeSendSections(text) !== text;
}

/**
 * A person's reply without what the store wrote around the person's words
 * (core's `composeInboxReplyBody`): the leading "Answered N questions." / "Skipped N questions." /
 * "Answered N questions, skipped M." and
 * everything from the "Answers to your questions" heading on (the answers,
 * then the annotations' feedback), or, on a reply that answered nothing,
 * from the "No questions answered yet; …" line on, the sections a Send
 * appends after the words (the comments' feedback, the action items' report:
 * `inboxBeforeSendSections`), the skills block the
 * window pasted at the end (a human-only skill's SKILL.md text), and the
 * lead a quoting reply opens with (`withoutInboxReplyQuoteLead`).
 */
export function replyWords(body: string): string {
  // A mentioned thread (inbox-thread-mention.ts) reads as its title; the list after the words is the agent's.
  const lines = withoutInboxThreadMentions(withoutInboxSkillsBlock(body)).split(/\r?\n/);
  const at = lines.findIndex((line) => ANSWERS_HEADING_LINE.test(line.trim()) || INBOX_STILL_OPEN_LINE.test(line.trim()));
  // A reply with comments and no answers has no answers heading: its feedback starts at the Send's own heading.
  const kept = inboxBeforeSendSections((at >= 0 ? lines.slice(0, at) : lines).join('\n'));
  // A quoting reply's lead ("Replying to your message from …", inbox-reply-quote.ts) is the agent's, not the person's words.
  return withoutInboxReplyQuoteLead(kept.replace(/^\s*(?:Answered \d+ questions?(?:, skipped \d+)?|Skipped \d+ questions?)\.\s*/, ''));
}

/**
 * A folded line's snippet. An agent message whose live questions were all
 * sent shows the answers: what the person decided is the reason to look
 * back. Otherwise its first words; a message that is only a question block,
 * its first live question's prompt, else its first question's (taken back or
 * replaced). A person's reply shows its own words; with none, the answers it
 * sent (from `messages`, the thread); else the
 * comments it carried (`comments`, read only then); else the names of the
 * files it carries; else, when it only carried the Send's own sections
 * (comments the caller cannot read), "Sent comments"; else its first words.
 * Never the Inbox's feedback text read as the person's words.
 */
export function foldSnippet(
  message: InboxMessageWire,
  messages: readonly InboxMessageWire[] = [message],
  // `firstWords` with its defaults; a caller that draws a long thread on every refresh can pass one that keeps its answers.
  words: (markdown: string) => string = firstWords,
  /** The words of the comments a person's reply carried, oldest first (the records with its `sent_reply_id`). */
  comments: (replyId: string) => readonly string[] = () => [],
): FoldSnippet {
  if (isPersonAuthor(message.author)) {
    // A Re-ask note: what the person did, not the instructions the agent got.
    const reasked = message.reask?.length ?? 0;
    if (reasked > 0) {
      // Action items it asked about too (ids `<message id>/a-…`, owner, #2059).
      const actions = (message.reask ?? []).filter((id) => /\/a-[0-9a-f]/.test(id)).length;
      if (actions > 0) {
        const questions = reasked - actions;
        const what =
          questions === 0
            ? actions === 1
              ? 'the open action item'
              : `${actions} open action items`
            : `${questions} open question${questions === 1 ? '' : 's'} and ${actions} action item${actions === 1 ? '' : 's'}`;
        return { kind: 'words', text: `Asked to re-ask ${what}${reasked > 1 ? ' in one message' : ''}` };
      }
      return { kind: 'words', text: reasked === 1 ? 'Asked to re-ask the open question' : `Asked to re-ask ${reasked} open questions in one message` };
    }
    // A plan card's Start or Send back: what the person did, not the lead line the agent reads (inbox-plan-block.ts).
    const planDid = inboxPlanDidWords(message);
    if (planDid) return { kind: 'words', text: planDid };
    // A skill emoji's reply reads as the words "🦃 /bro" (inbox-skill-reaction.ts).
    const said = skillReactionText(message) ?? words(replyWords(message.body));
    if (said) return { kind: 'words', text: said };
    const sent = messages.flatMap((m) => (m.questions ?? []).filter((q) => q.sent_reply_id === message.id && q.answer !== null));
    if (sent.length > 0) return { kind: 'answers', parts: answeredParts(sent) };
    // Only comments: they are the person's words (inbox-last-sent.ts reads them the same way).
    const commented = words(comments(message.id).join('\n\n'));
    if (commented) return { kind: 'words', text: commented };
    // Files pasted in with no words: name them, not the still-open line the agent reads.
    const files = message.attachments ?? [];
    if (files.length > 0) return { kind: 'words', text: files.map((file) => file.name).join(', ') };
    if (carriesSendSections(message.body)) return { kind: 'words', text: SENT_COMMENTS };
    return { kind: 'words', text: words(withoutInboxSkillsBlock(message.body)) };
  }
  const questions = (message.questions ?? []).filter(live);
  if (questions.length > 0 && questions.every((q) => q.state === 'sent' && q.answer !== null)) {
    return { kind: 'answers', parts: answeredParts(questions) };
  }
  const first = words(message.body);
  const asked = questions[0] ?? message.questions?.[0];
  if (!first && asked) return { kind: 'words', text: plainPrompt(asked.prompt) };
  // A message that is only an action item: its line ("Action item: Approve the deploy").
  const todo = (message.actions ?? []).find((a) => a.state !== 'superseded');
  if (!first && todo) return { kind: 'words', text: `Action item: ${plainPrompt(todo.prompt)}` };
  return { kind: 'words', text: first };
}

/** The words of the comments a reply carried (`sent_reply_id`, not removed), oldest first: `foldSnippet`'s `comments`. */
export function sentCommentWords(records: readonly InboxAnnotationRecord[], replyId: string): string[] {
  const carried = records.filter((record) => record.sent_reply_id === replyId && record.removed_at === null);
  carried.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return carried.flatMap((record) => (typeof record.annotation.text === 'string' && record.annotation.text.trim() ? [record.annotation.text] : []));
}

/** Answers on one line, "; " between them: a full stop that ends one gives way to it ("…first; Send 429"). */
export function joinAnswers(answers: readonly string[]): string {
  return answers.map((answer, i) => (i < answers.length - 1 ? answer.replace(/(?<![.。])[.。]$/, '') : answer)).join('; ');
}

/** The snippet as one line of text, whole: a line's title and its screen-reader label. */
export function snippetText(snippet: FoldSnippet): string {
  return snippet.kind === 'words' ? snippet.text : joinAnswers(snippet.parts.map((p) => `${p.full}: ${p.answer}`));
}

/**
 * Inline markdown as plain text: images out, link and wiki-link labels kept,
 * tags out, and paired emphasis marks (`**x**`, `__x__`, `~~x~~`, `*x*`,
 * `_x_`) dropped only where they open and close at word boundaries, so
 * `snake_case` and `2 * 3` keep their characters. Inline code keeps its text
 * (only the backticks go). A backslash escape (`\*`, `\+`) reads as its
 * character, as the inline renderer draws it. A link's destination may hold
 * one level of parentheses (`…/Foo_(bar)`). `keepTags` keeps `<…>` text (a
 * choice label: the card draws `Array<string>` literally).
 */
export function cleanInline(text: string, options: { keepTags?: boolean } = {}): string {
  const code: string[] = [];
  let out = setAsideCode(text, code);
  // Escaped characters are set aside so no rule below reads them as marks.
  const escaped: string[] = [];
  out = out.replace(ESCAPED, (_m, ch: string) => {
    escaped.push(ch);
    return `\u0001${escaped.length - 1}\u0001`;
  });
  out = stripInlineMarkup(out, { keepTags: options.keepTags });
  // A closing mark ends a word: whitespace, the end, or punctuation that does
  // not run into another word (`__init__.py` is a name, not emphasis).
  const close = `(?=$|\\s|[,;:!?)\\]"'’]|\\.(?!\\w))`;
  for (const mark of ['\\*\\*', '__', '~~', '\\*', '_']) {
    const pair = new RegExp(`(^|[^\\w*~])${mark}(?=\\S)([\\s\\S]*?\\S)${mark}${close}`, 'g');
    // No pair ends past the last closing mark: an opener there would scan to the end in vain, for every opener.
    let end = 0;
    for (const m of out.matchAll(new RegExp(`(?<=\\S)${mark}${close}`, 'g'))) end = m.index + m[0].length;
    out = out.slice(0, end).replace(pair, '$1$2') + out.slice(end);
  }
  return out.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => escaped[Number(i)] ?? '').replace(/\u0000(\d+)\u0000/g, (_m, i: string) => code[Number(i)] ?? '');
}

/**
 * Inline code spans as `/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g` reads them: an opener is the end of a backtick run, closed
 * by the next run of exactly its length. `at`..`end` is the whole span, `open`..`close` its words. Found run by run, so
 * a long run costs its length, not its square.
 */
export function inlineCodeSpans(text: string): { at: number; open: number; close: number; end: number }[] {
  const runs = [...text.matchAll(/`+/g)].map((m) => ({ at: m.index, len: m[0].length }));
  const closer: ({ len: number; run: number } | undefined)[] = [];
  const nextOfLen = new Map<number, number>();
  for (let r = runs.length - 1; r >= 0; r--) {
    for (let len = runs[r]!.len; len >= 1 && !closer[r]; len--) {
      const run = nextOfLen.get(len);
      if (run !== undefined) closer[r] = { len, run };
    }
    nextOfLen.set(runs[r]!.len, r);
  }
  const spans: { at: number; open: number; close: number; end: number }[] = [];
  for (let r = 0; r < runs.length; r++) {
    const span = closer[r];
    if (!span) continue;
    const open = runs[r]!.at + runs[r]!.len;
    const close = runs[span.run]!.at;
    spans.push({ at: open - span.len, open, close, end: close + span.len });
    r = span.run;
  }
  return spans;
}

/** Code spans set aside as `\u0000i\u0000`. */
function setAsideCode(text: string, code: string[]): string {
  let out = '';
  let from = 0;
  for (const span of inlineCodeSpans(text)) {
    code.push(text.slice(span.open, span.close).trim());
    out += `${text.slice(from, span.at)}\u0000${code.length - 1}\u0000`;
    from = span.end;
  }
  return out + text.slice(from);
}

/** The characters a backslash escapes, as the inline renderer reads them (ui's InlineMarkdown). */
const ESCAPED = /\\([\\*_`[\]~!.()\-#>+|{}&$])/g;

/**
 * A picked choice's label as plain words. A label is the agent's inline
 * markdown (a link, code, bold): a line or row that draws it as text shows
 * "15% off", never `[15% off](forecast-15.html)`. Display only: the stored
 * answer and the reply the agent reads keep the label exactly as written, so
 * the agent matches it to its choice. The words are the ones the live card
 * shows: `<…>` text stays (`Array<string>`), an autolink reads as its
 * address, an escape as its character. A label that is only an image reads
 * as its alt text, else its file name, so the pick never shows as nothing.
 */
export function plainLabel(label: string): string {
  const plain = (text: string) =>
    cleanInline(text.replace(/<(https?:\/\/[^<>]+)>/g, '$1').replace(/<([^<@>\s]+@[^<>\s]+)>/g, '$1'), { keepTags: true })
      .replace(/\s+/g, ' ')
      .trim();
  // Bounded like inline-markdown.ts: each pattern stops at the next opener.
  const image = /!\[([^\][]*)\]\(\s*<?((?:[^\s()<>]|\([^\s()<>]*\))*)/g;
  return (
    plain(label) ||
    plain(label.replace(new RegExp(String.raw`!\[([^\][]*)\]` + INLINE_DESTINATION, 'g'), '$1')) ||
    [...label.matchAll(image)].map((m) => m[2]!.split(/[\\/]/).pop()!.replace(/[?#].*$/, '')).filter(Boolean).join(', ') ||
    label.trim()
  );
}

/**
 * The first words of a message's markdown as plain text: question blocks,
 * fences, tables, images and raw HTML dropped, link and emphasis marks
 * removed, whitespace collapsed, cut at a word near `max` characters.
 * `enough` (characters of kept lines) stops the read early, so a long body
 * costs no more than its start: a list row's line (inbox-row-preview.ts).
 */
export function firstWords(markdown: string, max = 240, enough = Infinity): string {
  const lines: string[] = [];
  let fence: string | null = null;
  let directive = 0;
  let kept = 0;
  for (const raw of markdown.split(/\r?\n/, enough === Infinity ? undefined : LINES_READ_MAX)) {
    if (kept >= enough) break;
    const line = raw.trim();
    if (fence !== null) {
      if (line.startsWith(fence)) fence = null;
      continue;
    }
    const open = /^(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1]!;
      continue;
    }
    if (/^:{3,}\s*[A-Za-z]/.test(line)) {
      directive += 1;
      continue;
    }
    if (/^:{3,}\s*$/.test(line)) {
      if (directive > 0) directive -= 1;
      continue;
    }
    if (directive > 0) continue;
    if (line.startsWith('|') || /^[-*_]{3,}$/.test(line) || /^<\/?[A-Za-z][^>]*>$/.test(line)) continue;
    // Block marks: a heading's hashes, a list or task marker, a quote.
    const words = line.replace(/^#{1,6}\s+/, '').replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '').replace(/^>\s?/, '');
    lines.push(words);
    kept += words.length + 1;
  }
  const joined = lines.join(' ');
  // Past `enough` the words are never shown: a long paragraph is cleaned only as far as that.
  const shown = joined.length > enough ? cutKept(joined, enough) : joined;
  const text = cleanInline(shown).replace(/\s+/g, ' ').trim();
  // Links and marks can take the kept part under `max`: there is more, so it ends in "…" all the same.
  return shown !== joined && text && text.length <= max ? `${text.replace(/[\s,;:.]+$/, '')}…` : cutAtWord(text, max);
}

/** The first `enough` characters, never ending inside a word, a picture or a link's address. */
function cutKept(joined: string, enough: number): string {
  const cut = sliceText(joined, enough);
  const whole = withoutCutMark(cut);
  return whole !== cut || /\s/.test(joined[cut.length]!) ? whole : cut.replace(/\s\S*$/, '');
}

/** `text` cut inside a picture or a link's address: the picture goes, the link keeps its label, never their raw marks. */
function withoutCutMark(text: string): string {
  return text.replace(/!\[[^\]]*(?:\](?:\([^)]*)?)?$/, '').replace(/\[([^[\]]*)\]\([^)]*$/, '$1');
}

/** With `enough`, the most lines `firstWords` reads (a body of thousands of short lines, or fences, stays bounded). */
const LINES_READ_MAX = 2000;

/** One thing a message holds, for its folded line. */
export interface Holding {
  kind: 'picks' | 'open' | 'todo' | 'answered' | 'files' | 'annotations' | 'guide' | 'delivered' | 'waiting';
  /** What the line shows. */
  text: string;
  /** What a screen reader hears. */
  say: string;
  count?: number;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What a message holds: an agent message's questions (open, picked and not
 * sent, or answered), its files and guided review; a person's reply's sent
 * annotations and whether it was delivered. Open and unsent states are words,
 * never colour alone.
 */
export function holdingsOf(message: InboxMessageWire, options: { delivered: boolean; /** It waits on a working agent with later ones (approval "inbox-send-all"): a small clock. */ waiting?: boolean; picked?: (q: InboxQuestion) => boolean }): Holding[] {
  const out: Holding[] = [];
  const questions = (message.questions ?? []).filter(live);
  const isPicked = options.picked ?? ((q: InboxQuestion) => q.state === 'picked');
  const picks = questions.filter((q) => q.state !== 'sent' && isPicked(q)).length;
  const open = questions.filter((q) => inboxQuestionWaitsForList(q) && !isPicked(q)).length;
  const sent = questions.filter((q) => q.state === 'sent').length;
  if (picks > 0) out.push({ kind: 'picks', text: `${plural(picks, 'pick')} in your draft`, say: `${plural(picks, 'pick')} in your draft`, count: picks });
  if (open > 0) out.push({ kind: 'open', text: `${open} open ${open === 1 ? 'question' : 'questions'}`, say: `${open} open ${open === 1 ? 'question' : 'questions'}`, count: open });
  if (sent > 0 && open === 0 && picks === 0) out.push({ kind: 'answered', text: `${sent} answered`, say: `${plural(sent, 'question')} answered`, count: sent });
  // Action items (approval "inbox-next-actions"): the ones still waiting on the person.
  const todos = (message.actions ?? []).filter((a) => a.state === 'open').length;
  if (todos > 0) out.push({ kind: 'todo', text: `${todos} action item${todos === 1 ? '' : 's'}`, say: `${todos} open action item${todos === 1 ? '' : 's'}`, count: todos });
  const files = message.attachments?.length ?? 0;
  if (files > 0) out.push({ kind: 'files', text: String(files), say: plural(files, 'attachment'), count: files });
  if (isPersonAuthor(message.author) && (message.sent_annotations ?? 0) > 0) {
    const n = message.sent_annotations!;
    out.push({ kind: 'annotations', text: String(n), say: `${plural(n, 'annotation')} sent`, count: n });
  }
  if (message.guide) out.push(message.guide.walkthrough ? { kind: 'guide', text: 'Walkthrough', say: 'a walkthrough' } : { kind: 'guide', text: 'Guided review', say: 'a guided review' });
  if (options.delivered) out.push({ kind: 'delivered', text: 'Delivered', say: 'delivered' });
  else if (options.waiting) out.push({ kind: 'waiting', text: '', say: 'undelivered' });
  return out;
}

/**
 * A person's message reached the agent: a connection delivered it as a turn,
 * or (a reply, not a New message) the asking agent read it.
 */
export function isDelivered(message: InboxMessageWire, root: InboxMessageWire): boolean {
  if (!isPersonAuthor(message.author)) return false;
  if (message.delivery) return true;
  if (message.to) return false;
  return typeof message.seq === 'number' && (root.agent_checked_seq ?? 0) >= message.seq;
}

// A list row's grey line (inbox-row-preview.ts), through this subpath: core 0.25.22 is published, and a new subpath
// would need a core release (packages/ui smoke:package), as inbox-rows-words goes through inbox-types.
export { INBOX_ROW_PREVIEW_MAX, inboxRowPreview, inboxRowPreviewParts, inboxRowPreviewWords, inboxRowSubjectLine, type InboxRowPreviewInput, type InboxRowPreviewQuestion } from './inbox-row-preview';
// A skill emoji's reply as the person reads it (inbox-skill-reaction.ts), through this subpath for the same reason.
export { skillReactionShownBody, skillReactionText } from './inbox-skill-reaction';
