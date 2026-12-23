/**
 * send_message's note after a long message (the owner, 2026-12-09: "it's just
 * a warning. Hey, your message was long. Moving forward, try to be a bit more
 * succinct and concise"; "I don't want to bottleneck the system and flow
 * errors"). The message is always sent as written: a long one only adds
 * `INBOX_LONG_MESSAGE_TEXT` to the result's text and `long_message: true` to
 * its structured fields (the CLI repeats the line on stderr). Never on a replay.
 *
 * Only prose counts: the text inside `:::question*` and `:::action` blocks,
 * code fences, display math, raw HTML blocks, pictures (`![alt](path)`) and
 * link targets do not.
 */
import { findDirectiveBlocks, forEachTopLevelLine } from "@plannotator/core/question-block";

/** The note, one line after the send's result. Agent-facing words: swap them here only. */
export const INBOX_LONG_MESSAGE_TEXT = "That message was long. Going forward, be more succinct and concise.";

/** More prose words than this in the whole body is long. */
export const INBOX_LONG_MESSAGE_WORDS = 600;

/** More prose words than this before the first question block is long (a body with no question is judged by the total only). */
export const INBOX_LONG_BEFORE_QUESTION_WORDS = 300;

/** Directives whose text is the card's, not the prose's. */
const CARD_KINDS = new Set(["question", "question-multi", "question-text", "action"]);
const QUESTION_KINDS = new Set(["question", "question-multi", "question-text"]);

// Bounded on purpose: an open-ended `[^\]]*` or scheme run rescans to the end of a long line from every start, which
// took seconds on a 200,000-character line with no spaces, and the count runs while the agent waits for its send.
const PICTURE_RE = /!\[[^\]]{0,500}\]\([^)]{0,2000}\)/g;
const LINK_RE = /\[([^\]]{0,500})\]\([^)]{0,2000}\)/g;
const URL_RE = /\b[a-z][a-z0-9+.-]{0,31}:\/\/\S+/gi;
/** One line is read this far; a longer one (a pasted blob) is no more prose than its start. */
const LINE_READ_MAX = 20_000;
// A Chinese or Japanese character is a word of its own (those scripts put no spaces between words); any other run of
// letters and digits, with ' ’ . - inside it, is one word.
const CJK = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
const WORD_RE = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])+(?:['’.\\-](?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])+)*`, "gu");

/** The words of one line of prose: pictures and link targets left out. */
export function proseWordsOf(line: string): number {
  const read = line.length > LINE_READ_MAX ? line.slice(0, LINE_READ_MAX) : line;
  const text = read.replace(PICTURE_RE, " ").replace(LINK_RE, "$1").replace(URL_RE, " ");
  return text.match(WORD_RE)?.length ?? 0;
}

/** A body's prose words, and those before its first question block (null when it has none). */
export function inboxProseWords(body: string): { words: number; beforeFirstQuestion: number | null } {
  if (typeof body !== "string" || body.trim() === "") return { words: 0, beforeFirstQuestion: null };
  const directives = findDirectiveBlocks(body, { frontmatter: false });
  const firstQuestion = directives.find((block) => QUESTION_KINDS.has(block.directiveKind))?.startLine ?? null;
  let words = 0;
  let before = 0;
  const add = (count: number, lineNumber: number) => {
    words += count;
    if (firstQuestion !== null && lineNumber < firstQuestion) before += count;
  };
  forEachTopLevelLine(body, { frontmatter: false }, (line, lineNumber) => add(proseWordsOf(line), lineNumber));
  // Another kind of directive (none the Inbox draws as a card) is read as prose.
  for (const block of directives) if (!CARD_KINDS.has(block.directiveKind)) add(block.inner.split("\n").reduce((sum, line) => sum + proseWordsOf(line), 0), block.startLine);
  return { words, beforeFirstQuestion: firstQuestion === null ? null : before };
}

/** Whether a body is long enough for the note. Never throws: the send it follows has gone through. */
export function isLongInboxMessage(body: string): boolean {
  try {
    const { words, beforeFirstQuestion } = inboxProseWords(body);
    return words > INBOX_LONG_MESSAGE_WORDS || (beforeFirstQuestion ?? 0) > INBOX_LONG_BEFORE_QUESTION_WORDS;
  } catch {
    return false;
  }
}
