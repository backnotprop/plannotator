/**
 * `:::question` directive blocks: a question an agent embeds in a markdown
 * document, rendered by `@plannotator/ui` as answer controls in place.
 *
 * Pure and browser-safe (no DOM, no node). Everything a host needs lives
 * here: the block grammar and parser, the stable question key, the answer
 * record and its fail-closed validator, the export formatting, and the
 * authoring guide string a host puts in its own agent prompts.
 *
 * The body grammar is plain markdown, so a document that carries questions
 * still reads correctly in any other viewer (GitHub, an editor, a terminal):
 *
 * ```
 * :::question
 * Where should losing conflict versions be kept?
 *
 * Last-write-wins silently drops the loser unless we keep it somewhere.
 *
 * - [ ] Local only, purged after 30 days — cheap, no server change
 * - [ ] Server-side per user — survives reinstall, needs a retention policy
 * - [ ] Nowhere — accept silent loss for v1
 *
 * Recommended: Local only, purged after 30 days
 * :::
 * ```
 *
 * Grammar (line-oriented and tolerant; blank lines are the recommended style,
 * never a requirement):
 * - Kinds: `question` (pick one), `question-multi` (pick any),
 *   `question-text` (free text). A block with no choices is free text
 *   whatever its kind.
 * - Prompt: the first non-blank line that is not a choice or a
 *   recommendation. No prompt means the block is not a question: the parser
 *   returns null and the renderer falls back to the plain directive callout.
 * - Id label: before the prompt, a short lower-case `id:` or `key:` line
 *   (`id: sd-approach`, `question_id: q7`, `decision-key: db`; the value one
 *   token with no spaces, not ending in `?`) is the asker's own label for
 *   the question, as agents write it: it is never the prompt (the line
 *   after it is), but nothing the asker wrote is hidden: it shows as the
 *   first context line, the small line under the question. The key is still
 *   hashed from the label line, as it was when the label was the prompt:
 *   the store keeps each question's key from the send, while the window
 *   computes it again from the body, so a question stored with a leading
 *   label keeps its picks, answers and supersedes. The value itself is never
 *   the key. A label with nothing after it to ask stays the prompt (and is
 *   not context too). A capitalised or spaced line (`ID: x`, `Deploy: should
 *   we…?`) is the prompt as before, and an `id:` line after the prompt is
 *   context.
 * - Context: every other prose line (before or after the choices). A
 *   `Context:` line after the prompt is always context: it never continues
 *   the choice, bullet or recommendation above it.
 * - Choices: `- [ ] label` or `- [ ] label — description` (`*`, `+` and
 *   `1.` markers work too). The first ` — ` / ` – ` / ` - ` splits the label
 *   from the description. `- [x]` marks a choice as already SETTLED (the
 *   agent echoing an earlier decision), exactly what a checked box means on
 *   GitHub. A `question` / `question-multi` block with no task-list items
 *   treats plain `- label` bullets as its choices. A plain bullet keeps its
 *   wrapped lines the way CommonMark reads a list item (indented lines, lazy
 *   unindented lines, an indented paragraph after a blank line), and a bold
 *   name set off by punctuation (`- **Name:** prose`, `**` only) is its
 *   label, unless two bullets would then share a label.
 * - Numbered choices (#4132): with no task-list items, when the
 *   `Recommended:` line names by its label an item of exactly one numbered
 *   list at the block's indent (two items or more, `1.` or `1)`, only blank
 *   lines between items), that list's items are the choices, read as plain
 *   bullets are (`1. **Name**: prose`); each item's indented lines are its
 *   text, and the plain bullets stay context. When a bullet also has that
 *   label, the list wins only if every bullet's label is one of the list's
 *   labels (a glossary of the choices); otherwise the bullets are the
 *   choices. Every other block parses as if this rule did not exist.
 * - Recommendation: `Recommended: <text>` (aliases `Recommendation:`,
 *   `➡️`, `->`, `=>`, `→`). Text that names a choice label (normalized,
 *   case-insensitive; a `label — reason` tail is allowed) marks that choice
 *   recommended; on a multi question a `,` / `;` / `and` list may name
 *   several. Failing that, text that begins exactly ONE choice's label,
 *   followed there by `:` `—` `–` ` - ` or `(` (`Unpin it` for `Unpin it:
 *   the toast says…`), names that choice. Anything else is a suggested
 *   free-text answer. With no such line (not even an empty one), a choice
 *   whose label ends or starts with a `(recommended)` / `[recommended]`
 *   marker (`Foo (Recommended)`, `[Recommended] Foo`, `Foo (Recommended):
 *   why`; or whose description is the bare word, `Foo — recommended`, or
 *   starts with a bracketed marker), as other tools teach, is the
 *   recommendation: exactly one such choice on pick one, any on pick any;
 *   the marker leaves the label and the raw label stays an alias. With a
 *   line naming something, the line decides and every marker leaves its
 *   label all the same. A line right
 *   under it continues it only when it wraps the same sentence (the line
 *   ends without sentence punctuation and the next starts in lower case);
 *   a reason on its own line stays context, and a choice is matched on the
 *   `Recommended:` line itself first.
 * - Decision: a `Decision:` line after the prompt, at the start of a line,
 *   says what answering means for the asker's project. `Decision: when
 *   answered` (case-insensitive, optional trailing period) flags the question:
 *   its answer should become a recorded decision (`decisionOnAnswer`).
 *   `Decision: [statement](https://…)` (exactly one markdown link, http(s)
 *   only) says the decision exists (`decision`); it replaces the flag, and
 *   when both are present the link wins. Each form is read once per block;
 *   any other `Decision:` value is context prose. A `Decision:` line BEFORE
 *   the prompt is the prompt. Neither form changes the question key. A host
 *   with no decisions (the Plannotator Inbox) parses with
 *   `{ decisionLines: false }`, which reads every `Decision:` line as prose.
 * - Replaces (the Plannotator Inbox): a `Replaces: <message id>/<key>` line
 *   (or a bare `<message id>`, several separated by commas, semicolons or
 *   spaces) names the earlier question(s) this one replaces. Read only when
 *   EVERY token of its value is id-shaped (`msg_` + a 26-character ULID,
 *   optionally `/q-` + 8 hex, or a bare `q-` + 8 hex key; one trailing `.`
 *   each is dropped), wherever it sits: it is then never the prompt and never
 *   context, so the card never shows the raw ids (`replaces`). Any other
 *   `Replaces:` line ("Replaces: q-learning with PPO") is ordinary prose. It
 *   does not change the question key.
 * - Contract lines (optional, after the prompt, at the start of a line; a
 *   label may be emphasised like `Context:`; case-insensitive; the first of
 *   each wins, a later one is prose): `Stakes: <one sentence>` (what the
 *   choice affects), `Shows: ![alt](path)` or `Shows: [name](file)` (the one
 *   picture or file the decision is about), `Why: <one line>` (why the
 *   recommendation), `Reversible: no — <why>` (the answer cannot be taken
 *   back; `yes`, or no line, means it can), `Goal: <one line>` (what the
 *   person wants from this; cut at MAX_QUESTION_GOAL_CHARS), `Assumes: <a>;
 *   <b>; <c>` (what the recommendation takes for granted: split on `;` outside
 *   inline code and web addresses, trimmed, empties and repeats dropped, the
 *   first MAX_QUESTION_ASSUMPTIONS kept, each
 *   cut at MAX_QUESTION_ASSUMPTION_CHARS). Each is read into its own field
 *   (`stakes`, `shows`, `why`, `reversible`, `goal`, `assumes`) and is never the prompt, never
 *   context, and never changes the key. Only a line at the block's own
 *   indent (the prompt's) is read: an indented `Why:` under a choice or a
 *   plain bullet is that choice's text. Like `Context:`, a line that is read
 *   never continues the choice, bullet or recommendation above it. With
 *   `{ contractLines: false }` (plan review, annotate) the lines stay context. A value that
 *   does not fit (an empty line, a `Shows:` that is not one image or link, a
 *   `Reversible:` that is neither yes nor no) is ordinary prose.
 * - Picture choices: the first markdown image in a choice
 *   (`- [ ] Label — ![alt](path) rest`, or a plain `- Label — ![alt](path)`
 *   bullet) becomes `choice.image { alt, src }`. The label stays plain
 *   (an image written inside it is taken out, the raw label kept as an alias
 *   so an answer stored against it still matches), the answer is the label,
 *   and the rest is the choice's description. A choice with no words but the
 *   image takes its alt text as its label.
 * - Scenario table (`question-scenarios.ts`): one markdown table at the
 *   block's own indent whose first column names a situation and whose every
 *   other header names a different choice (matched as `Recommended:` matches
 *   one, or by the label's first words), each cell `<verdict> — <detail>`,
 *   becomes `scenarios`; its lines stay in `context` too (the card leaves
 *   them out when it draws the section). Any other table is only context.
 */

import { sliceText } from "./text-cut";
import { readQuestionScenarioTable, type QuestionScenarioTable } from './question-scenarios';
import { readQuestionDetails, readQuestionWaits, type QuestionDetails, type QuestionWaits } from './question-details';
export {
  contextWithoutScenarioTable,
  MAX_QUESTION_SCENARIO_CELL_CHARS,
  MAX_QUESTION_SCENARIO_COLUMNS,
  MAX_QUESTION_SCENARIO_ROWS,
  type QuestionScenarioCell,
  type QuestionScenarioColumn,
  type QuestionScenarioRow,
  type QuestionScenarioTable,
} from './question-scenarios';
export { contextTheCardDraws, contextWithoutDetails, contextWithoutWaits, type QuestionDetails, type QuestionWaits } from './question-details';
import { stripInlineMarkup } from "./inline-markdown";
import {
  DIRECTIVE_OPEN_RE,
  codeFenceCloseIndex,
  directiveCloseIndex,
  htmlBlockEndAt,
  htmlCommentEndAt,
  resolveReferenceLinks,
  scanDisplayMath,
  splitFrontmatter,
  type TagCloseIndex,
} from './markdown-structure';

export const QUESTION_DIRECTIVE_KINDS = ['question', 'question-multi', 'question-text'] as const;
export type QuestionDirectiveKind = (typeof QUESTION_DIRECTIVE_KINDS)[number];

export const isQuestionDirectiveKind = (kind: string | undefined | null): kind is QuestionDirectiveKind =>
  typeof kind === 'string' && (QUESTION_DIRECTIVE_KINDS as readonly string[]).includes(kind);

/** How a question is answered. */
export type QuestionKind = 'single' | 'multi' | 'text';

export interface QuestionChoice {
  /** Label as written (inline markdown). The export and answers quote it. */
  label: string;
  description?: string;
  /** Other names this choice had or may be quoted by (plain bullets only):
   *  its full text, its first line, and that line's label as 0.28.1 and
   *  earlier read it. A saved answer quoting one of them selects this
   *  choice (see `canonicalQuestionAnswer`). Absent when there are none. */
  aliases?: string[];
  /** `- [x]`: the agent marked this choice as already decided. */
  settled: boolean;
  /** Named by the block's `Recommended:` line, or, when the block has none,
   *  by a recommended marker in this choice's label (`Foo (Recommended)`;
   *  see `questionChoiceWithoutRecommendedMarker`). */
  recommended: boolean;
  /** A picture choice: the choice's first markdown image. The picture picks
   *  the choice; the answer is still the label. Absent otherwise. */
  image?: QuestionChoiceImage;
  /** `Pros:` under a `- [ ]` choice (option lines, the Plannotator Inbox):
   *  its items, split on `;`. Absent otherwise: the line stays in the
   *  description. */
  pros?: string[];
  /** `Cons:` (or `Trade-off:`) under a `- [ ]` choice, as `pros`. */
  cons?: string[];
  /** `Prototype:` (or `Try:`) under a `- [ ]` choice: the page that shows
   *  this option, as `QuestionPrototype`. Option lines only. */
  prototype?: QuestionPrototype;
  /** `For:` under a `- [ ]` choice of a question that has its own `For:` line: the label of the other question's
   *  choice this one stands for, as written. Option lines only. */
  standsFor?: string;
  /** `Before:` indented under a `- [ ]` choice: what this choice's own change
   *  replaces (change lines only, `ParseQuestionBlockOptions.changeLines`). */
  before?: QuestionChangeValue;
  /** `After:` indented under a `- [ ]` choice: this choice is its own version
   *  or change, and this is how it reads (change lines only). With several
   *  places, its first place's. */
  after?: QuestionChangeValue;
  /** Every place of a choice that names one (`Where:` under it) or has more
   *  than one (a second `Before:` / `After:` starts the next, as at the
   *  block's indent). A place without its own Where or Before is the
   *  question's place in the same position. Absent otherwise. */
  places?: QuestionChangeGroup[];
}

/**
 * One side of a before and after (change lines): the text as written (inline
 * markdown; a `> ` quoted value keeps its lines), one picture (`![alt](src)`,
 * a GIF too), or nothing there (`none`).
 */
export type QuestionChangeValue =
  | { kind: 'text'; text: string }
  /** `caption`: words written after the picture on its line (what it shows, in text). */
  | { kind: 'image'; alt: string; src: string; caption?: string }
  | { kind: 'none' };

/** One place a question changes: its own `Where:` (when the question has
 *  several places) and its `Before:` / `After:`. */
export interface QuestionChangeGroup {
  where?: string;
  before?: QuestionChangeValue;
  after?: QuestionChangeValue;
}

/**
 * A question that proposes a change (change lines, read only with
 * `ParseQuestionBlockOptions.changeLines`): `Where:` what it is and where the
 * person sees it, then `Before:` and `After:`; a second `Where:` starts another
 * place. `Source:` is where it lives (a path or URL), for the opened picture
 * only. Never the prompt, never context, never in the key.
 */
export interface QuestionChange {
  /** The question's own `Where:` (the first, when the places below have their own). */
  where?: string;
  /** `Source:` — a file:line or URL, shown only with the opened place picture. */
  source?: string;
  /** The places, in order; empty when only choices carry a change. */
  groups: QuestionChangeGroup[];
}

/**
 * A prototype as written: `Prototype: proto/a.html`, `Prototype:
 * http://localhost:3000/checkout?v=a`, `Prototype: <target>` or `Prototype:
 * [Name](target)`. `target` is the path or address exactly as written; the
 * host decides what it opens (the Inbox: an attached HTML file, or an app
 * running on this computer through its live proxy).
 */
export interface QuestionPrototype {
  target: string;
  /** The link's text, when written as `[Name](target)`. */
  label?: string;
}

/** The picture of a picture choice (`- [ ] Label — ![alt](src)`). */
export interface QuestionChoiceImage {
  /** The alt text as written, or the choice's label when it has none. */
  alt: string;
  /** The image source exactly as written (the markdown target). */
  src: string;
}

/** `Shows:` — the one picture or file a question is about. */
export interface QuestionShows {
  /** `image` for `![alt](src)`, `link` for `[name](src)`. */
  kind: 'image' | 'link';
  /** The alt text or the link's name, as written. */
  label: string;
  /** The target exactly as written. */
  src: string;
  /** The words after the picture or link on its line: why it matters ("The failing upload, at 0:42"). */
  why?: string;
  /** A moment `why` names (`0:42`, `1:05:10`), in seconds: a recording opens there. */
  at?: number;
}


/** `Reversible: no — <why>`: the answer cannot be taken back. */
export interface QuestionIrreversible {
  value: false;
  /** The reason after `no`, when there is one. */
  why?: string;
}

export interface ParsedQuestion {
  kind: QuestionKind;
  directiveKind: QuestionDirectiveKind;
  /** The prompt line as written (inline markdown). */
  prompt: string;
  /** 0-based index of the prompt line within the directive BODY. */
  promptLine: number;
  /** The remaining prose as a markdown body (paragraphs, bullet lines). */
  context: string;
  choices: QuestionChoice[];
  /** The raw text of the recommendation line, when there is one. */
  recommendation?: string;
  /** The recommendation when it names no choice: a suggested answer. */
  suggestedText?: string;
  /** A choice was written with a recommended marker in its label or
   *  description (`Foo (Recommended)`), read or not: the Inbox nudges the
   *  agent to keep labels plain. */
  recommendedMarker?: true;
  /** Stable identity: `q-` + hash8(kind + prompt). See questionKey. */
  key: string;
  /** `Decision: when answered`: the asker flagged that answering this
   *  question records a decision. Absent when not flagged, and absent when a
   *  `decision` link is present (the link wins). */
  decisionOnAnswer?: true;
  /** `Decision: [statement](url)`: the decision this question became. */
  decision?: QuestionDecisionLink;
  /** `Replaces: <message id>/<key>` (the Plannotator Inbox): the earlier
   *  questions this one replaces, each token as written. Absent when the
   *  block has no such line. The host checks them (the Inbox refuses an id
   *  that names no question of the thread). */
  replaces?: string[];
  /** `For: <message id>/<key>` (the Plannotator Inbox, option lines only): another agent's question this one asks in
   *  its own words, as written. The host checks it. */
  standsFor?: string;
  /** `Stakes:` — what the choice affects, in product terms. */
  stakes?: string;
  /** `Shows:` — the picture or file the decision is about: the first of `looks`. */
  shows?: QuestionShows;
  /** Every `Shows:` line, in order: the things to look at. Absent with none. */
  looks?: QuestionShows[];
  /** `Why:` — why the recommendation. */
  why?: string;
  /** `Reversible: no — <why>`. Absent means reversible (`yes`, or no line). */
  reversible?: QuestionIrreversible;
  /** `Goal:` — what the person wants from this, one line (at most MAX_QUESTION_GOAL_CHARS). */
  goal?: string;
  /** `Assumes: <thing>; <thing>` — what the recommendation takes for granted:
   *  1 to MAX_QUESTION_ASSUMPTIONS items, each at most MAX_QUESTION_ASSUMPTION_CHARS. */
  assumes?: string[];
  /** `Prototype:` at the block's own indent: one page every option shows
   *  (option lines only, `ParseQuestionBlockOptions.optionLines`). */
  prototype?: QuestionPrototype;
  /** `Where:` / `Before:` / `After:` / `Source:` at the block's own indent
   *  (change lines only, `ParseQuestionBlockOptions.changeLines`). Absent when
   *  the block has none of them and no choice carries a change. */
  change?: QuestionChange;
  /** The scenario table (`question-scenarios.ts`): scenarios as rows, the
   *  choices it names as columns. Absent when the block has none. Additive:
   *  the table's lines stay in `context` either way. */
  scenarios?: QuestionScenarioTable;
  /** `Details: <summary>` and the context lines after it up to the choices
   *  (`question-details.ts`), read with contract lines. Additive: the lines
   *  stay in `context` either way. */
  details?: QuestionDetails;
  /** `Stopped:` / `Holds up:` as the card draws them (`question-details.ts`),
   *  read with contract lines. Additive: the lines stay in `context`. */
  waits?: QuestionWaits;
}

/** A recorded decision a question links to (`Decision: [statement](url)`). */
export interface QuestionDecisionLink {
  /** The link text as written (inline markdown). */
  statement: string;
  /** An absolute http(s) URL. */
  url: string;
}

/** @deprecated No longer applied: a block of any length is a question, and
 *  every choice is kept (through core 0.25.27 a block over 20,000 characters
 *  was not a question and choices past 20 were dropped, with no word to the
 *  person or the agent). Kept so an importer still builds. */
export const MAX_QUESTION_BODY_CHARS = 20_000;
/** @deprecated No longer applied; see MAX_QUESTION_BODY_CHARS. */
export const MAX_QUESTION_CHOICES = 20;
export const MAX_QUESTION_PROMPT_CHARS = 400;
/** The longest label a plain-bullet choice takes before the rest moves to
 *  its description (see capChoiceLabel). Task-list labels are not cut. */
export const MAX_QUESTION_CHOICE_LABEL_CHARS = 200;
/** @deprecated No longer applied: a picked label is kept whole, as every
 *  choice label is. (Through 0.28.17 picks were cut at
 *  MAX_QUESTION_CHOICE_LABEL_CHARS, so a long task-list label could never be
 *  picked; through core 0.25.27 at this body-sized cap.) */
export const MAX_QUESTION_SELECTED_CHARS = MAX_QUESTION_BODY_CHARS;
/** @deprecated No longer applied: the person's answer, Other and note are kept
 *  whole (through core 0.25.27 they were cut here without a word). Kept so an
 *  importer still builds. */
export const MAX_QUESTION_OTHER_CHARS = 2000;
/** @deprecated No longer applied; see MAX_QUESTION_OTHER_CHARS. */
export const MAX_QUESTION_TEXT_CHARS = 4000;
/** @deprecated No longer applied; see MAX_QUESTION_OTHER_CHARS. */
export const MAX_QUESTION_NOTE_CHARS = 2000;

/**
 * U+2028 and U+2029, read as a space before any line is matched: `.` stops at
 * them, so a choice, bullet or recommendation line holding one failed its
 * `(.*)$` pattern and was lost to the context. Nobody means a line break
 * inside a line of a question; real `\n` lines are unchanged.
 */
const UNICODE_LINE_SEPARATORS_RE = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, 'g');
const CHOICE_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\[([ xX])\]\s+(.*)$/;
const PLAIN_BULLET_RE = /^\s*[-*+]\s+(.*)$/;
const RECOMMENDED_RE = /^\s*(?:[*_]{1,2})?(?:recommended|recommendation)(?:[*_]{1,2})?\s*:\s*(?:[*_]{1,2})?\s*(.*)$/i;
const ARROW_RE = /^\s*(?:➡️|➡|->|=>|→)\s*(.*)$/;
const LABEL_DESC_SEP_RE = /(?<!\s)\s+(?:—|–|-)\s+/;
// A `Context:` line (optionally in emphasis): context, never the continuation
// of the choice, bullet or recommendation above it.
const CONTEXT_LINE_RE = /^\s*(?:[*_]{1,2})?context(?:[*_]{1,2})?\s*:/i;
// The contract lines (`Stakes:`, `Shows:`, `Why:`, `Reversible:`, `Goal:`,
// `Assumes:`), with the leniency of `Context:` and `Recommended:` (emphasis
// around the label, any case, leading whitespace).
const CONTRACT_LINE_RE = /^\s*(?:[*_]{1,2})?(stakes|shows|why|reversible|goal|assumes)(?:[*_]{1,2})?\s*:\s*(?:[*_]{1,2})?\s*((?:.*\S)?)\s*$/i;
/** The longest `Goal:` kept; a longer one is cut with an ellipsis. */
export const MAX_QUESTION_GOAL_CHARS = 300;
/** At most this many `Assumes:` items are kept (the first ones). */
export const MAX_QUESTION_ASSUMPTIONS = 3;
/** The longest `Assumes:` item kept; a longer one is cut with an ellipsis. */
export const MAX_QUESTION_ASSUMPTION_CHARS = 200;
// Cut between characters a person sees (sliceText), never inside an emoji.
const capContractText = (text: string, max: number): string => (text.length <= max ? text : `${sliceText(text, max - 1).trimEnd()}…`);
// A web address (`https://a.b/x;y`) up to the next space: its `;` is the address's own.
const URL_START_RE = /(?:^|[\s(<])[a-z][a-z0-9+.-]*:\/\/\S*$/i;

/**
 * An `Assumes:` value's items: split on `;`, except a `;` inside inline code
 * (backticks) or inside a web address, which is the item's own text.
 */
function splitAssumptions(value: string): string[] {
  const items: string[] = [];
  let start = 0;
  let tick = 0; // the backtick run that opened the code span, 0 outside one
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '`') {
      let run = 1;
      while (value[i + run] === '`') run++;
      // A run opens a span only when the same run closes it later (an unclosed backtick is a backtick).
      if (tick === 0) tick = new RegExp(`(?<!\`)\`{${run}}(?!\`)`).test(value.slice(i + run)) ? run : 0;
      else if (tick === run) tick = 0;
      i += run - 1;
      continue;
    }
    if (value[i] !== ';' || tick !== 0) continue;
    const before = value.slice(start, i);
    if (URL_START_RE.test(before) && /\S/.test(value[i + 1] ?? '')) continue;
    items.push(before);
    start = i + 1;
  }
  items.push(value.slice(start));
  return items;
}
const SHOWS_IMAGE_RE = /^!\[([^\]\n]*)\]\(([^)\n]+)\)\.?$/;
const SHOWS_LINK_RE = /^\[([^\]\n]+)\]\(([^)\n]+)\)\.?$/;
// A `Shows:` value with words after its picture or link (its reason), after a dash, an en or em dash, a colon or a space.
// (The em and en dash by code, so the packed window keeps to ASCII outside regular expressions.)
const SHOWS_WHY_TAIL = String.raw`\.?(?:\s*[${String.fromCharCode(0x2014, 0x2013)}:]\s*|\s+-{1,2}\s+|\s+)(\S.*)$`;
const SHOWS_IMAGE_WHY_RE = new RegExp(String.raw`^!\[([^\]\n]*)\]\(([^)\n]+)\)` + SHOWS_WHY_TAIL);
const SHOWS_LINK_WHY_RE = new RegExp(String.raw`^\[([^\]\n]+)\]\(([^)\n]+)\)` + SHOWS_WHY_TAIL);
// A time in a reason: `0:42`, `12:05`, `1:05:10` (not part of a longer run of digits and colons).
const LOOK_MOMENT_RE = /(?<![\w:])(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?![\w:])/g;
// A time after "at", "from" or "@" is a moment in the recording.
const LOOK_MOMENT_LEAD_RE = /(?:\b(?:at|from)|@)\s*$/i;
// A time of day: "since the 10:30 deploy", "12:05 PM", "the 10:30 deploy". A bare time is a moment ("0:42 upload
// stalls", "around 1:10"); after "the" it is one only before "mark", "in", "on" ("the 0:42 mark").
const LOOK_CLOCK_LEAD_RE = /\b(?:since|until|till|before|after|by)\s+(?:the\s+)?$/i;
const LOOK_THE_LEAD_RE = /\bthe\s+$/i;
const LOOK_CLOCK_TAIL_RE = /^\s*[ap]\.?m\b\.?/i;
const LOOK_WORD_TAIL_RE = /^\s+(?!(?:in|into|mark|on|onwards?)\b)\p{L}/u;

/** The moment a reason names in seconds: the last time that reads as a place in a recording, never a time of day. */
export function lookMoment(why: string): number | undefined {
  let at: number | undefined;
  for (const m of why.matchAll(LOOK_MOMENT_RE)) {
    const before = why.slice(0, m.index);
    const after = why.slice(m.index! + m[0].length);
    if (LOOK_CLOCK_TAIL_RE.test(after)) continue;
    if (!LOOK_MOMENT_LEAD_RE.test(before) && (LOOK_CLOCK_LEAD_RE.test(before) || (LOOK_THE_LEAD_RE.test(before) && LOOK_WORD_TAIL_RE.test(after)))) continue;
    at = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return at;
}

/** A `Shows:` value's reason, and the moment it names in seconds, when it has them. */
const lookWhy = (raw: string | undefined): { why?: string; at?: number } => {
  const why = raw?.trim();
  if (!why) return {};
  const at = lookMoment(why);
  return at === undefined ? { why } : { why, at };
};
/** A picture's or link's address without the title markdown allows after it (`![a](b.png "Title")` → `b.png`). */
const markdownSrc = (raw: string): string => raw.trim().replace(/\s+(?:"[^"\n]*"|'[^'\n]*')$/, '').replace(/^<(.+)>$/, '$1');
const REVERSIBLE_NO_RE = /^(?:no|false|never)\b\s*(?:[—–:;,.]|-{1,2}(?=\s))?\s*(.*)$/i;
const REVERSIBLE_YES_RE = /^(?:yes|true)\b/i;
// A markdown image as the window renders it (InlineMarkdown, and the Inbox's
// image capture): the target is everything up to the first `)`.
const CHOICE_IMAGE_RE = /!\[([^\]\n]*)\]\(([^)\n]+)\)/;
// What may follow a recommendation that names the start of a choice label
// (`Recommended: Unpin it` for `Unpin it: the toast says…`).
const LABEL_HEAD_SEP_RE = /^(?:\s*[:—–(]|\s+-\s)/;
// A recommendation that is only a label's leading token, a letter or a
// number (`Recommended: A` for `A · Yes`), names the label when the token is
// followed by a middle dot.
const LABEL_TOKEN_RE = /^(?:[a-z]|\d+)$/;
const LABEL_TOKEN_SEP_RE = /^ · /;
// At the start of the line (no indentation), so an indented line under a
// choice stays that choice's continuation.
const DECISION_RE = /^decision\s*:\s*((?:.*\S)?)\s*$/i;
const DECISION_FLAG_RE = /^when answered\.?$/i;
const DECISION_LINK_RE = /^\[([^\]]+)\]\((\S+)\)\.?$/;
// `Replaces: msg_…/q-…` anywhere in the block (leading whitespace aside):
// read only when every token is an id (a message id, optionally with its
// question key, or a bare key), so a prose line that happens to start with
// "Replaces:" stays prose.
const REPLACES_KEY = String.raw`q-[0-9a-f]{8}(?:-\d{1,3})?`;
// A full id may name the revision the person's pick is at (`msg_…/q-…@1`): the only way to replace a picked question.
const REPLACES_TOKEN = String.raw`(?:msg_[0-9A-HJKMNP-TV-Z]{26}(?:/${REPLACES_KEY}(?:@\d{1,9})?)?|${REPLACES_KEY})\.?`;
const REPLACES_RE = new RegExp(String.raw`^\s*replaces\s*:\s*(${REPLACES_TOKEN}(?:[\s,;]+${REPLACES_TOKEN})*)[\s,;]*$`, 'i');
// `For: msg_…/q-…` (or a coordinator's inbox id, `i4101`) on a line of its own. Anything that starts as an id is read,
// so a mistyped one is refused by the host and never shown to the person as a line of prose.
const STANDS_FOR_RE = /^\s*[*_]{0,2}for[*_]{0,2}\s*:\s*[*_`]{0,3}((?:msg_|q-[0-9a-f]|i\d)[^\s`*]*?)[*_`.]{0,3}\s*$/i;
const CHOICE_STANDS_FOR_RE = /^[*_]{0,2}for[*_]{0,2}\s*:\s*(\S(?:.*\S)?)\s*$/i;
// An asker's own label for the question before the prompt (`id: sd-approach`):
// a lower-case `id` or `key`, optionally after a short `name_` / `name-`,
// a colon, one token with no spaces that does not end in `?`. Shown as context.
const ID_LABEL_RE = /^\s*(?:[a-z][a-z0-9]{0,15}[_-])?(?:id|key)\s*:\s*\S{0,79}[^\s?]\s*$/;
// A line (leading whitespace aside) that opens a block of its own (list item, heading,
// quote, fence, directive, table row, HTML, rule) ends a plain bullet instead
// of continuing it lazily.
const STARTS_OTHER_BLOCK_RE = /^(?:[-*+]\s|\d{1,9}[.)]\s|#{1,6}(?:\s|$)|>|```|~~~|:::|\||<[A-Za-z/!]|(?:[-*_]\s*){3,}$)/;

/** A line under a `Recommended:` line that wraps it (a continuation of the
 *  same sentence) rather than starting a reason or new prose: the line so
 *  far ends without sentence punctuation and this one starts in lower case,
 *  and it starts no other block. Anything else stays context, as before. */
const isRecommendationWrap = (soFar: string, line: string): boolean => {
  const next = line.trim();
  if (PLAIN_BULLET_RE.test(line) || STARTS_OTHER_BLOCK_RE.test(next) || CONTEXT_LINE_RE.test(line) || CONTRACT_LINE_RE.test(line)) return false;
  if (/[.!?:;]["'”’)\]*_]*$/.test(soFar)) return false;
  return /^\p{Ll}/u.test(next);
};

/** `line` without its first `columns` columns of leading whitespace (tabs
 *  expanded to 4-column stops). */
const dedent = (line: string, columns: number): string => {
  let width = 0;
  let i = 0;
  while (i < line.length && width < columns && (line[i] === ' ' || line[i] === '\t')) {
    width += line[i] === '\t' ? 4 - (width % 4) : 1;
    i++;
  }
  // A tab that ran past the cut leaves its remaining columns as spaces.
  return ' '.repeat(Math.max(0, width - columns)) + line.slice(i);
};

/** Leading whitespace width in columns (a tab counts 4). */
const indentWidth = (line: string): number => {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
};

/** The decision link a `Decision:` value names, or null when the value is not
 *  exactly one markdown link to an absolute http(s) URL. */
const parseDecisionLink = (value: string): QuestionDecisionLink | null => {
  const m = value.match(DECISION_LINK_RE);
  if (!m) return null;
  const statement = m[1].trim();
  if (!statement) return null;
  let url: URL;
  try {
    url = new URL(m[2]);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return { statement, url: m[2] };
};

/** `text` with each markdown image blanked to `#` (same length), so a
 *  separator inside an image's alt text or target never splits a label. */
const maskImages = (text: string): string =>
  text.includes('![') ? text.replace(new RegExp(CHOICE_IMAGE_RE.source, 'g'), (m) => '#'.repeat(m.length)) : text;

/** The label as parsers before picture choices split it: at the first
 *  separator even inside an image (`![Drawer A - closest](a.png) Drawer A`
 *  gave `![Drawer A`). Kept only as an alias, so an answer stored then still
 *  selects its choice. Null when it is today's label. */
const legacyImageSplitLabel = (raw: string): string | null => {
  if (!raw.includes('![')) return null;
  const idx = raw.search(LABEL_DESC_SEP_RE);
  if (idx === -1) return null;
  const old = raw.slice(0, idx).trim();
  return old && old !== splitLabel(raw).label ? old : null;
};

const splitLabel = (raw: string): { label: string; description?: string } => {
  const idx = maskImages(raw).search(LABEL_DESC_SEP_RE);
  if (idx === -1) return { label: raw.trim() };
  const sep = maskImages(raw).slice(idx).match(LABEL_DESC_SEP_RE)![0];
  const description = raw.slice(idx + sep.length).trim();
  return {
    label: raw.slice(0, idx).trim(),
    ...(description ? { description } : {}),
  };
};

// `**` only: `__init__: …` names a Python method, not a bold lead.
const BOLD_LEAD_RE = /^\*\*(.+?)\*\*(.*)$/s;

/** A choice written as a bold name and then prose (`**One per session:**
 *  "ramos · cloud-3", …`): the bold name is the label and the rest the
 *  description. Only when the name is set off by punctuation (a `:` `.` `?`
  *  `!` closing the bold text, or `:` `,` `;` or a dash after it), so
 *  `**Fast** mode with cache` and `**Fast** (cached)` stay one label. */
const splitBoldLead = (raw: string): { label: string; description: string } | null => {
  const m = raw.trim().match(BOLD_LEAD_RE);
  if (!m) return null;
  const inner = m[1].trim();
  const rest = m[2];
  if (!/[:.?!]$/.test(inner) && !/^\s*[:,;—–]/.test(rest) && !/^\s+-\s/.test(rest)) return null;
  const label = inner.replace(/\s*:$/, '').trim();
  const description = rest.replace(/^\s*[:,;—–-]?\s*/, '').trim();
  if (!label || !description) return null;
  return { label, description };
};

/** A plain-bullet label longer than `MAX_QUESTION_CHOICE_LABEL_CHARS` is cut
 *  at its first sentence end (else its last space) within the cap; the rest
 *  leads the description, so the card shows a short name. Nothing is
 *  dropped. Task-list labels keep their full length (an answer quotes them
 *  whole). */
const capChoiceLabel = (split: { label: string; description?: string }): { label: string; description?: string } => {
  const { label, description } = split;
  if (label.length <= MAX_QUESTION_CHOICE_LABEL_CHARS) return split;
  const head = label.slice(0, MAX_QUESTION_CHOICE_LABEL_CHARS);
  const sentence = head.match(/^.+?[.!?]["'”’)\]]?(?=\s)/);
  const space = head.lastIndexOf(' ');
  const at = sentence ? sentence[0].length : space > 0 ? space : MAX_QUESTION_CHOICE_LABEL_CHARS;
  const tail = label.slice(at).trim();
  const desc = [tail, description].filter(Boolean).join(' — ');
  return { label: label.slice(0, at).trim(), ...(desc ? { description: desc } : {}) };
};

type ChoiceSplit = { label: string; description?: string };

/** Labels and descriptions for plain-bullet choices. Each bullet prefers a
 *  bold-name label, cut to the answer cap, then the uncut label, then the
 *  plain dash split (what a task-list item uses); a bullet whose label
 *  collides with another's steps down that list, so two choices never share
 *  a label (both would show as picked, and the answer could not tell them
 *  apart). Also returns every name a recommendation may use per choice,
 *  including the bullet's first line and its dash-split label (what the
 *  label was before wrapped lines joined it), so a recommendation that
 *  matched before still matches. */
const plainBulletSplits = (bullets: { text: string; first: string }[]): { splits: ChoiceSplit[]; names: string[][] } => {
  const texts = bullets.map((b) => b.text);
  const options = texts.map((text) => {
    const plain = splitLabel(text);
    const preferred = splitBoldLead(text) ?? plain;
    const list: ChoiceSplit[] = [capChoiceLabel(preferred), preferred, plain];
    return list.filter((o, i) => list.findIndex((p) => p.label === o.label && p.description === o.description) === i);
  });
  const pick = options.map(() => 0);
  for (let changed = true; changed; ) {
    changed = false;
    const owners = new Map<string, number[]>();
    pick.forEach((p, i) => {
      const key = normalizeQuestionText(options[i][p].label);
      owners.set(key, [...(owners.get(key) ?? []), i]);
    });
    for (const group of owners.values()) {
      if (group.length < 2) continue;
      for (const i of group) {
        if (pick[i] < options[i].length - 1) {
          pick[i]++;
          changed = true;
        }
      }
    }
  }
  return {
    splits: pick.map((p, i) => options[i][p]),
    names: options.map((list, i) => [
      ...list.map((o) => o.label),
      bullets[i].first,
      splitLabel(bullets[i].first).label,
      ...[legacyImageSplitLabel(bullets[i].first)].filter((name): name is string => !!name),
    ]),
  };
};

/** Normalization for comparing labels and prompts: markdown emphasis and code
 *  ticks dropped, whitespace collapsed, case folded, trailing punctuation
 *  trimmed. */
export const normalizeQuestionText = (value: string): string =>
  value
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<![.!?:;,])[.!?:;,]+$/, '')
    .trim()
    .toLowerCase();

/** FNV-1a 32-bit, as 8 hex chars. Deterministic and sync in every runtime. */
const hash8 = (value: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
};

/** The same FNV-1a hash the question keys use, for a host's own block keys
 *  (the Plannotator Inbox's `:::action`, `a-` + 8 hex). */
export const blockKeyHash8 = (value: string): string => hash8(value);

/** `q-` + hash8(kind + "\n" + normalized prompt). Stable across plan versions
 *  while the prompt is unchanged and independent of block ids; a reworded
 *  prompt is a new question. */
export const questionKey = (kind: QuestionKind, prompt: string): string =>
  `q-${hash8(`${kind}\n${normalizeQuestionText(prompt)}`)}`;

const QUESTION_KEY_RE = /^q-[0-9a-f]{8}(?:-\d{1,3})?$/;

/**
 * The one choice a recommendation names by the start of its label: the
 * choice whose label (or any of its other names, such as a task list's full
 * text) begins with the text and then a separator (`:` `—` `–` ` - ` `(`),
 * or whose leading letter or number the text is, followed by ` · `
 * (`Recommended: A` names `A · Yes`), compared case-insensitively with
 * emphasis and spacing folded
 * (`Recommended: Unpin it` names `Unpin it: the toast says…`). -1 when no
 * choice or several do. `names` holds each choice's names, label first.
 */
export const recommendationHeadChoice = (
  text: string,
  names: ReadonlyArray<ReadonlyArray<string | undefined> | string>,
): number => {
  const target = normalizeQuestionText(text);
  if (!target) return -1;
  const begins = (value: string | undefined): boolean => {
    if (!value) return false;
    const folded = value.replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!folded.startsWith(target)) return false;
    const rest = folded.slice(target.length);
    return LABEL_HEAD_SEP_RE.test(rest) || (LABEL_TOKEN_RE.test(target) && LABEL_TOKEN_SEP_RE.test(rest));
  };
  const hits = names.flatMap((entry, i) => ((typeof entry === 'string' ? [entry] : entry).some(begins) ? [i] : []));
  return hits.length === 1 ? hits[0] : -1;
};

/** Inline markdown's plain words, normalized: link and wiki-link labels kept,
 *  images and HTML tags out (normalizeQuestionText drops emphasis and code
 *  marks). */
const plainWords = (value: string): string => normalizeQuestionText(stripInlineMarkup(value));

/** The one choice (index) one of whose texts has the same plain words as one
 *  of the candidates, or -1 when none or several do. */
const plainWordsChoice = (candidates: string[], texts: string[][]): number => {
  const targets = new Set(candidates.map(plainWords).filter(Boolean));
  if (targets.size === 0) return -1;
  const hits = texts.flatMap((list, i) => (list.some((t) => t && targets.has(plainWords(t))) ? [i] : []));
  return hits.length === 1 ? hits[0] : -1;
};

/** The one choice whose label (plain words) is `text` or begins with it and
 *  then a word break (`Local only` names `Local only, purged after 30 days`),
 *  or -1 when none or several do. */
const firstWordsChoice = (text: string, choices: ReadonlyArray<QuestionChoice>): number => {
  const target = plainWords(text);
  if (!target) return -1;
  const hits = choices.flatMap((c, i) => {
    const label = plainWords(c.label);
    if (!label.startsWith(target)) return [];
    const next = label.charAt(target.length);
    return next === '' || !/[\p{L}\p{N}]/u.test(next) ? [i] : [];
  });
  return hits.length === 1 ? hits[0]! : -1;
};

/** Resolve a recommendation's text against the choices. Returns the matched
 *  choice indices (empty when it names none). */
const matchRecommendation = (
  text: string,
  raws: string[],
  choices: QuestionChoice[],
  multi: boolean,
  names: string[][] = [],
  plainBullets = false,
): number[] => {
  const match = (candidate: string): number => {
    // The choice written exactly so first: `Recommended: Yes!` names `Yes!`, not a `Yes` before it.
    const written = candidate.trim();
    if (!written) return -1;
    const exact = choices.findIndex((c, i) => c.label === written || raws[i]?.trim() === written || (names[i] ?? []).includes(written));
    if (exact !== -1) return exact;
    const target = normalizeQuestionText(candidate);
    if (!target) return -1;
    return choices.findIndex(
      (c, i) =>
        normalizeQuestionText(c.label) === target
        || normalizeQuestionText(raws[i]) === target
        || (names[i] ?? []).some((name) => normalizeQuestionText(name) === target),
    );
  };
  const whole = match(text);
  if (whole !== -1) return [whole];
  const head = match(splitLabel(text).label);
  if (head !== -1) return [head];
  // `**Name:** why` and `Name. Why…` (a recommendation that wraps on into its
  // reasons) name a choice by their lead.
  for (const lead of [splitBoldLead(text)?.label, text.match(/^.+?[.!?](?=\s)/)?.[0]]) {
    const hit = lead ? match(lead) : -1;
    if (hit !== -1) return [hit];
  }
  // No exact match: the plain words of a label written as markdown
  // (`[Pagefind](x.html)` is named by `Pagefind`), only when exactly one
  // choice has them.
  const choiceTexts = choices.map((c, i) => [c.label, raws[i], ...(names[i] ?? [])]);
  const plainHit = plainWordsChoice([text, splitLabel(text).label], choiceTexts);
  if (plainHit !== -1) return [plainHit];
  // Plain bullets only (task lists match exactly as they always have):
  // `b. Default off; …` names the one choice whose label starts `b.` / `b)`,
  // same case, so `A. Smith's proposal` never names an `a.` choice.
  const letteredHit = (candidate: string): number => {
    if (!plainBullets) return -1;
    const token = candidate.replace(/^[*_]+/, '').match(/^([A-Za-z]|\d{1,2})[.)]\s/)?.[1];
    if (!token) return -1;
    const hits = choices.flatMap((c, i) => {
      const label = c.label.replace(/^[*_]+/, '');
      return label.startsWith(`${token}.`) || label.startsWith(`${token})`) ? [i] : [];
    });
    return hits.length === 1 ? hits[0] : -1;
  };
  // The one choice whose label (or full text) begins with the recommendation
  // and then a separator (`:` `—` `–` ` - ` `(`): `Recommended: Unpin it`
  // names `Unpin it: the toast says…`. Zero or several such choices name
  // none, so the text stays a suggested answer.
  const headHit = (candidate: string): number =>
    recommendationHeadChoice(candidate, choices.map((c, i) => [c.label, raws[i]]));
  const fallbackHit = (candidate: string): number => {
    const lettered = letteredHit(candidate);
    if (lettered !== -1) return lettered;
    // A part of a pick-any line (`Pagefind and Algolia`) names a markdown label by its plain words too.
    const plain = plainWordsChoice([candidate, splitLabel(candidate).label], choiceTexts);
    if (plain !== -1) return plain;
    const hit = headHit(candidate);
    return hit !== -1 ? hit : headHit(splitLabel(candidate).label);
  };
  if (multi) {
    // The whole text names the start of one choice before it is split into
    // parts: `Search and replace` is `Search and replace: both`, not the
    // `Search` and `Replace` choices.
    const wholeHead = headHit(text);
    if (wholeHead !== -1) return [wholeHead];
    const wholeLabelHead = headHit(splitLabel(text).label);
    if (wholeLabelHead !== -1) return [wholeLabelHead];
    for (const sep of [/\s*;\s*/, /\s*,\s*|\s+(?:and|&|\+)\s+/i]) {
      const parts = text.split(sep).map((p) => p.trim()).filter(Boolean);
      if (parts.length < 2) continue;
      const hits = parts.map((p) => {
        const hit = match(p);
        if (hit !== -1) return hit;
        const head = match(splitLabel(p).label);
        return head !== -1 ? head : fallbackHit(p);
      });
      if (hits.every((h) => h !== -1)) return [...new Set(hits)];
    }
    // A choice written whole in the list, `— description` included, whose
    // description holds the separator (`Comments — one line of work, could
    // ship first`): the split above cuts it in two and `could ship first`
    // names nothing. Join neighbouring parts back, but only into a span that
    // is EXACTLY a choice's full text, label or name (never its head alone,
    // which would let `A — cheap, B` swallow B), and only when every part
    // ends up covered.
    for (const sep of [/(\s*;\s*)/, /(\s*,\s*|\s+(?:and|&|\+)\s+)/i]) {
      const pieces = text.split(sep);
      const parts = pieces.filter((_, i) => i % 2 === 0).map((p) => p.trim());
      if (parts.length < 2 || parts.some((p) => !p)) continue;
      const span = (from: number, to: number) => pieces.slice(from * 2, to * 2 + 1).join('');
      const single = (i: number): number => {
        const hit = match(parts[i]);
        if (hit !== -1) return hit;
        const head = match(splitLabel(parts[i]).label);
        return head !== -1 ? head : fallbackHit(parts[i]);
      };
      const memo = new Map<number, number[] | null>();
      const cover = (from: number): number[] | null => {
        if (from === parts.length) return [];
        if (memo.has(from)) return memo.get(from)!;
        let found: number[] | null = null;
        for (let to = parts.length - 1; to > from && !found; to--) {
          const hit = match(span(from, to));
          const rest = hit !== -1 ? cover(to + 1) : null;
          if (rest) found = [hit, ...rest];
        }
        if (!found) {
          const hit = single(from);
          const rest = hit !== -1 ? cover(from + 1) : null;
          if (rest) found = [hit, ...rest];
        }
        memo.set(from, found);
        return found;
      };
      const hits = cover(0);
      if (hits) return [...new Set(hits)];
    }
  }
  const fallback = fallbackHit(text);
  return fallback !== -1 ? [fallback] : [];
};

type ContractField = 'stakes' | 'shows' | 'why' | 'reversible' | 'goal' | 'assumes' | 'prototype';
type ContractValue =
  | { field: 'stakes' | 'why' | 'goal'; value: string }
  | { field: 'assumes'; value: string[] }
  | { field: 'shows'; value: QuestionShows }
  | { field: 'reversible'; value: QuestionIrreversible | null }
  | { field: 'prototype'; value: QuestionPrototype };

// Option lines (`ParseQuestionBlockOptions.optionLines`): under a `- [ ]`
// choice, `Pros:`, `Cons:` (aliases `Pro:`, `Con:`, `Trade-off:`) and
// `Prototype:` (alias `Try:`), any case, emphasis around the label allowed.
const OPTION_LINE_RE = /^[*_]{0,2}(pros?|cons?|trade-?offs?|prototype|try)[*_]{0,2}\s*:\s*[*_]{0,2}\s*((?:.*\S)?)\s*$/i;
const PROTOTYPE_LINK_RE = /^\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?\s*\)\.?$/;
const PROTOTYPE_ANGLED_RE = /^<([^>\s]+)>\.?$/;

/** A prototype line's value: `[Name](target)`, `<target>`, or one bare
 *  target (no spaces: "Try: run it twice" is prose). Null when it is none. */
const readPrototypeValue = (raw: string): QuestionPrototype | null => {
  const value = raw.replace(/[*_]{1,2}$/, '').trim();
  const link = value.match(PROTOTYPE_LINK_RE);
  if (link) return link[2] ? { target: link[2], ...(link[1].trim() ? { label: link[1].trim() } : {}) } : null;
  const angled = value.match(PROTOTYPE_ANGLED_RE);
  if (angled) return { target: angled[1] };
  return /^\S+$/.test(value) ? { target: value.replace(/\.$/, '') } : null;
};

/** One option line read (`Pros:` and `Cons:` items, or a prototype), or
 *  null when the line is not one or its value is empty or not a target. */
export const readOptionLine = (
  line: string,
): { field: 'pros' | 'cons'; value: string[] } | { field: 'prototype'; value: QuestionPrototype } | null => {
  const m = line.trim().match(OPTION_LINE_RE);
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (name === 'prototype' || name === 'try') {
    const value = readPrototypeValue(m[2]);
    return value ? { field: 'prototype', value } : null;
  }
  const items = m[2]
    .replace(/[*_]{1,2}$/, '')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) return null;
  return { field: name.startsWith('pro') ? 'pros' : 'cons', value: items };
};

// Change lines (`ParseQuestionBlockOptions.changeLines`): `Where:`, `Before:`,
// `After:` and `Source:` at the block's indent, `Before:` and `After:` under a
// `- [ ]` choice. Any case, emphasis around the label allowed.
const CHANGE_LINE_RE = /^\s*(?:[*_]{1,2})?(where|before|after|source)(?:[*_]{1,2})?\s*:\s*(?:[*_]{1,2}(?=\s|$))?\s*((?:.*\S)?)\s*$/i;
const CHANGE_NONE_RE = /^(?:none|nothing)\.?$/i;
// A quoted line (`> text`), the multi-line form of a value: `Before:` alone, then the lines.
const QUOTE_LINE_RE = /^\s*>/;

type ChangeField = 'where' | 'before' | 'after' | 'source';

/** A change line read: its field and the value as written (empty when the
 *  value follows as quoted lines), or null when the line is not one. */
const readChangeLine = (line: string): { field: ChangeField; value: string } | null => {
  const m = line.match(CHANGE_LINE_RE);
  return m ? { field: m[1].toLowerCase() as ChangeField, value: m[2] } : null;
};

/** A `Before:` / `After:` value: `none`, one picture, or text. Null when empty. */
const CHANGE_CAPTIONED_IMAGE_RE = /^!\[([^\]\n]*)\]\(([^)\n]+)\)\s+(\S.*)$/;

const readChangeValue = (raw: string): QuestionChangeValue | null => {
  const value = raw.trim();
  if (!value) return null;
  if (CHANGE_NONE_RE.test(value)) return { kind: 'none' };
  const image = value.match(SHOWS_IMAGE_RE);
  if (image) return { kind: 'image', alt: image[1].trim(), src: markdownSrc(image[2]) };
  // A picture with words after it: the picture, those words its caption.
  const captioned = value.match(CHANGE_CAPTIONED_IMAGE_RE);
  if (captioned) return { kind: 'image', alt: captioned[1].trim(), src: markdownSrc(captioned[2]), caption: captioned[3] };
  return { kind: 'text', text: value };
};

/** A quoted line's text: the `>` and one space after it taken off. */
const unquote = (line: string): string => line.replace(/^\s*>\s?/, '').trimEnd();

// A bold title squeezed before a change label on its line (`**Wider list.** Where: Settings`).
const SQUEEZED_CHANGE_RE = /^(\s*\*\*[^*\n]+\*\*)\s+(?=(?:[*_]{1,2})?(?:where|before|after|source)(?:[*_]{1,2})?\s*:)/i;
// A line that is a label of its own (`Why: …`, `Note:`): it ends a value written under a bare label.
// A bold title with more on its line (`**Shorter header.** Where: …`): the title, and the rest.
const TITLE_THEN_MORE_RE = /^(\s*)(\*\*[^*\n]+\*\*)\s+(\S.*)$/;
const LABEL_OF_ITS_OWN_RE = /^(?:[*_]{1,2})?[a-z][a-z' -]{0,30}(?:[*_]{1,2})?\s*:(?:\s|$)/i;
const FENCE_MARKER_RE = /^(`{3,}|~{3,})/;

/**
 * A bare `Before:` / `After:` (line `at`) whose value is written on the lines
 * under it: a picture (blank lines before it allowed), words with a picture
 * (the words its caption), or a fenced block (its lines, as text). The value
 * runs to the next label, choice, bullet, a second picture, a fence's end, or
 * a blank line followed by anything but a picture. Lines indented less than
 * `minIndent` end it. Null when it holds no picture and no fence: words
 * alone, or `> ` quoted lines, read as they always did.
 */
const bareValueBelow = (
  lines: ReadonlyArray<string>,
  at: number,
  minIndent: number,
  optionLines: boolean,
): { end: number; value: QuestionChangeValue } | null => {
  const picture = (text: string) => {
    const read = readChangeValue(text);
    return read?.kind === 'image' ? read : null;
  };
  const ends = (text: string) =>
    CHOICE_RE.test(text) || PLAIN_BULLET_RE.test(text) || readChangeLine(text) !== null || SQUEEZED_CHANGE_RE.test(text)
    || (optionLines && readOptionLine(text) !== null) || RECOMMENDED_RE.test(text) || ARROW_RE.test(text)
    || LABEL_OF_ITS_OWN_RE.test(text) || /^(?:#{1,6}\s|:::|<)/.test(text);
  const words: string[] = [];
  let image: (QuestionChangeValue & { kind: 'image' }) | null = null;
  let end = -1;
  for (let j = at + 1; j < lines.length; j++) {
    const text = lines[j]!.trim();
    if (!text) {
      let next = j;
      while (next < lines.length && !lines[next]!.trim()) next++;
      if (next === lines.length || indentWidth(lines[next]!) < minIndent) break;
      if (end !== -1 && !picture(lines[next]!.trim())) break;
      j = next - 1;
      continue;
    }
    if (indentWidth(lines[j]!) < minIndent || ends(text)) break;
    const fence = text.match(FENCE_MARKER_RE)?.[1];
    if (fence) {
      if (end !== -1) break;
      const close = lines.findIndex((l, k) => k > j && l.trim() === l.trim().match(FENCE_MARKER_RE)?.[1] && l.trim()[0] === fence[0] && l.trim().length >= fence.length);
      if (close === -1) return null;
      const body = lines.slice(j + 1, close);
      const cut = Math.min(...body.filter((l) => l.trim()).map(indentWidth), Infinity);
      const code = body.map((l) => l.slice(Number.isFinite(cut) ? cut : 0).trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
      return code ? { end: close, value: { kind: 'text', text: code } } : null;
    }
    if (end === -1 && QUOTE_LINE_RE.test(text)) return null;
    const read = picture(text);
    if (read) {
      if (image) break;
      image = read;
    } else words.push(text);
    end = j;
  }
  if (!image) return null;
  const caption = [...words, ...(image.caption ? [image.caption] : [])].join(' ');
  return { end, value: { kind: 'image', alt: image.alt, src: image.src, ...(caption ? { caption } : {}) } };
};

/**
 * A change line as read, with where the default parse put its text: the
 * context lines (`ctx`, by index) or the pieces of its choice's description
 * (`parts`). A Before / After keeps its lines: the text after the colon and
 * the lines that continue it (`quoted`: `> ` lines under a bare label).
 */
type TrackedChangeLine =
  | { field: 'where'; value: string; ctx: number[]; parts: number[]; title?: string }
  | { field: 'before' | 'after'; lines: string[]; quoted: boolean; ctx: number[]; parts: number[]; title?: string; below?: QuestionChangeValue };

/** A Before / After line's value, or null when it has none (a bare label with no `> ` line under it). */
const trackedValue = (event: TrackedChangeLine & { field: 'before' | 'after' }): QuestionChangeValue | null => {
  if (event.below) return event.below;
  const joined = event.lines.join('\n').replace(/^\n+|\n+$/g, '');
  if (!joined.trim()) return null;
  return event.lines.length === 1 ? readChangeValue(joined) : { kind: 'text', text: joined };
};

type TrackedGroup = { group: QuestionChangeGroup; events: TrackedChangeLine[] };

/**
 * The places of change lines, in the order written: a `Where:` after anything
 * starts a new place, as does a `Before:` after a Before or an After, and an
 * `After:` after an After. A Before / After with no value is no line of a place.
 */
const trackedGroupsOf = (events: ReadonlyArray<TrackedChangeLine>): TrackedGroup[] => {
  const groups: TrackedGroup[] = [];
  for (const event of events) {
    const current = groups[groups.length - 1];
    if (event.field === 'where') {
      if (!current || current.group.where !== undefined || current.group.before || current.group.after) groups.push({ group: { where: event.value }, events: [event] });
      else {
        current.group.where = event.value;
        current.events.push(event);
      }
      continue;
    }
    const value = trackedValue(event);
    if (!value) continue;
    const startsNew = !current || current.group.after !== undefined || (event.field === 'before' && current.group.before !== undefined);
    if (startsNew) groups.push({ group: { [event.field]: value }, events: [event] });
    else {
      current.group[event.field] = value;
      current.events.push(event);
    }
  }
  return groups;
};

/** What the card draws of a question's change lines, and where those lines were. */
interface AcceptedChange {
  where?: string;
  groups: QuestionChangeGroup[];
  /** Context lines the drawn places took (the block's, and a choice's written unindented). */
  context: number[];
  /** Context lines that keep only the title squeezed before their label. */
  titles: Array<{ index: number; text: string }>;
  choices: Array<{ places: QuestionChangeGroup[]; parts: Set<number> }>;
}

/**
 * The change lines the card draws whole; every other one stays as the
 * default parse has it (context text, or its choice's description).
 *
 * - Under a choice, a place needs an `After:`; its Where and Before are optional.
 * - At the block's indent, a place needs a `Before:` and an `After:`. A
 *   `Before:` alone is the version every choice is compared with when a
 *   choice has a drawn After (one version per choice). A first `Where:` with
 *   nothing under it is the question's own when anything is drawn; a Where in
 *   a place that is drawn shows as its pin line.
 */
const acceptChangeLines = (
  blockEvents: ReadonlyArray<TrackedChangeLine>,
  choiceEvents: ReadonlyArray<ReadonlyArray<TrackedChangeLine>>,
): AcceptedChange => {
  const context: number[] = [];
  const titles: Array<{ index: number; text: string }> = [];
  const take = (events: TrackedChangeLine[], parts?: Set<number>) => {
    for (const event of events) {
      if (event.title !== undefined && event.ctx.length > 0) {
        titles.push({ index: event.ctx[0]!, text: event.title });
        context.push(...event.ctx.slice(1));
      } else context.push(...event.ctx);
      if (parts) for (const part of event.parts) parts.add(part);
    }
  };
  const choices = choiceEvents.map((events) => {
    const parts = new Set<number>();
    const places: QuestionChangeGroup[] = [];
    for (const { group, events: lines } of trackedGroupsOf(events)) {
      if (group.after === undefined) continue;
      places.push(group);
      take(lines, parts);
    }
    return { places, parts };
  });
  const choiceAfter = choices.some((c) => c.places.length > 0);
  const tracked = trackedGroupsOf(blockEvents);
  const drawn = tracked.map(({ group }) => group.before !== undefined && (group.after !== undefined || choiceAfter));
  const anyDrawn = choiceAfter || drawn.some(Boolean);
  const ownWhere = tracked.length > 0 && anyDrawn && tracked[0]!.group.where !== undefined
    && tracked[0]!.group.before === undefined && tracked[0]!.group.after === undefined;
  let where: string | undefined;
  if (ownWhere) {
    where = tracked[0]!.group.where;
    take(tracked[0]!.events);
  }
  const groups: QuestionChangeGroup[] = [];
  tracked.forEach(({ group, events }, index) => {
    if (!drawn[index]) return;
    groups.push(group);
    take(events);
  });
  if (where === undefined && groups.length === 1 && groups[0]!.where !== undefined) {
    where = groups[0]!.where;
    delete groups[0]!.where;
  }
  return { ...(where !== undefined ? { where } : {}), groups, context, titles, choices };
};

/** A question's own `Prototype:` (or `Try:`) line at the block's indent:
 *  one page for every option (option lines only). */
const readSharedPrototypeLine = (line: string): ContractValue | null => {
  const read = readOptionLine(line);
  return read && read.field === 'prototype' ? read : null;
};

/** The question's first `For:` line outside a code fence: its index and the id as written. */
const findStandsForLine = (lines: readonly string[]): { index: number; id: string } | null => {
  let fence: string | null = null;
  for (let index = 0; index < lines.length; index++) {
    const marker = lines[index].trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && lines[index].trim() === marker) fence = null;
      continue;
    }
    const id = fence ? undefined : lines[index].match(STANDS_FOR_RE)?.[1];
    if (id) return { index, id };
  }
  return null;
};

/** A contract line (`Stakes:`, `Shows:`, `Why:`, `Reversible:`, `Goal:`,
 *  `Assumes:`) read, or null when the line is not one or its value does not
 *  fit (prose). */
const readContractLine = (line: string, reasons = true): ContractValue | null => {
  const m = line.match(CONTRACT_LINE_RE);
  if (!m) return null;
  const field = m[1].toLowerCase() as Exclude<ContractField, 'prototype'>;
  const value = m[2].replace(/[*_]{1,2}$/, '').trim();
  if (!value) return null;
  if (field === 'stakes' || field === 'why') return { field, value };
  if (field === 'goal') return { field, value: capContractText(value, MAX_QUESTION_GOAL_CHARS) };
  if (field === 'assumes') {
    // `a; b; c`: each trimmed, empties and repeats dropped (one "Not true?" per
    // assumption), the first three kept. None left: prose.
    const capped = splitAssumptions(value)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => capContractText(item, MAX_QUESTION_ASSUMPTION_CHARS));
    const items = [...new Set(capped)].slice(0, MAX_QUESTION_ASSUMPTIONS);
    return items.length > 0 ? { field, value: items } : null;
  }
  if (field === 'shows') {
    const image = value.match(SHOWS_IMAGE_RE);
    if (image) return { field, value: { kind: 'image', label: image[1].trim(), src: markdownSrc(image[2]) } };
    const link = value.match(SHOWS_LINK_RE);
    if (link) return { field, value: { kind: 'link', label: link[1].trim(), src: link[2] } };
    // Without contract lines (plan review) a line with words after its picture or link stays the text it always was.
    if (!reasons) return null;
    const imageWhy = value.match(SHOWS_IMAGE_WHY_RE);
    if (imageWhy) return { field, value: { kind: 'image', label: imageWhy[1].trim(), src: markdownSrc(imageWhy[2]), ...lookWhy(imageWhy[3]) } };
    const linkWhy = value.match(SHOWS_LINK_WHY_RE);
    if (linkWhy) return { field, value: { kind: 'link', label: linkWhy[1].trim(), src: linkWhy[2], ...lookWhy(linkWhy[3]) } };
    return null;
  }
  if (REVERSIBLE_YES_RE.test(value)) return { field, value: null };
  const no = value.match(REVERSIBLE_NO_RE);
  if (!no) return null;
  const why = no[1].trim();
  return { field, value: { value: false, ...(why ? { why } : {}) } };
};

// A recommendation written into a choice's own label, the way other tools
// teach it (Claude Code's AskUserQuestion appends "(Recommended)"): a
// bracketed `(recommended)` / `[recommended]` at the label's end, optionally
// in its own emphasis or inside the label's closing emphasis.
const LABEL_REC_MARKER_RE = /^(.*?\S)\s*([*_]{1,2})?[([]\s*recommended\s*[)\]]\2?([*_]{0,2})\s*$/i;
// The same marker leading the label (`[Recommended] Foo`, `(Recommended):
// Foo`, `**[Recommended]** Foo`, `**(Recommended) Foo**`): group 1 is the
// label's own opening emphasis, kept; group 3 the label.
const LABEL_LEAD_REC_MARKER_RE = /^([*_]{0,2})([*_]{1,2})?[([]\s*recommended\s*[)\]]\2?:?\s+(\S[\s\S]*)$/i;
// The marker then a colon inside the label (`Foo (Recommended): cheap`, which
// the choice split leaves whole): the label, then the description.
const LABEL_COLON_REC_MARKER_RE = /^(.*?\S)\s*[([]\s*recommended\s*[)\]]:\s+(\S[\s\S]*)$/i;
// The same marker as the description: the bare word alone (`Foo —
// recommended`), or a bracketed marker leading it (`Foo — (Recommended)
// cheap`). Words after a bare `Recommended` are prose (`Foo — Recommended:
// no, too slow`, "recommended by the vendor"), never a marker.
const DESC_REC_MARKER_RE = /^[*_]{0,2}(?:[([]\s*recommended\s*[)\]][*_]{0,2}\s*([\s\S]*)|recommended[*_]{0,2}[.!]?)$/i;

/**
 * A choice whose label (or the start of its description) carries a
 * recommended marker (`Foo (Recommended)`, `[Recommended] Foo`, `Foo
 * (Recommended): why`, `Foo [recommended]`, `Foo — recommended`): the label
 * and description with the marker taken out. Null when the choice carries
 * none, or taking it out would leave no label. Only the bracketed word
 * `recommended` is a marker: "Use the recommended defaults", "(not
 * recommended)" and "(recommended by the vendor)" are not. `parseQuestionBlock`
 * reads it (as the recommendation only when the block has no `Recommended:`
 * line); the Plannotator Inbox reads a stored label through it.
 */
export const questionChoiceWithoutRecommendedMarker = (
  choice: { label: string; description?: string | null },
): { label: string; description?: string } | null => {
  const inLabel = choice.label.match(LABEL_REC_MARKER_RE);
  if (inLabel) {
    // The label's own closing emphasis (`**Foo (recommended)**`) stays on it.
    const label = `${inLabel[1]}${inLabel[2] ? '' : inLabel[3]}`.trim();
    if (!label) return null;
    return { label, ...(choice.description ? { description: choice.description } : {}) };
  }
  const leading = choice.label.match(LABEL_LEAD_REC_MARKER_RE);
  if (leading) {
    const label = `${leading[1]}${leading[3]}`.trim();
    if (!label || /^[*_]*$/.test(label)) return null;
    return { label, ...(choice.description ? { description: choice.description } : {}) };
  }
  const colon = choice.label.match(LABEL_COLON_REC_MARKER_RE);
  if (colon) {
    const description = [colon[2].trim(), choice.description?.trim()].filter(Boolean).join(' — ');
    return { label: colon[1].trim(), ...(description ? { description } : {}) };
  }
  const inDesc = choice.description?.trim().match(DESC_REC_MARKER_RE);
  if (inDesc) {
    // What follows the marker, without the separator written after it
    // (`(Recommended): cheap`, `[recommended] — cheap`, `(Recommended) - cheap`).
    const description = (inDesc[1] ?? '').trim().replace(/^(?:[:—–]|-(?=\s|$))+\s*/, '').trim();
    return { label: choice.label, ...(description ? { description } : {}) };
  }
  return null;
};

/** A label with the first markdown image written in it taken out (spacing
 *  collapsed), or its alt text when the image was all the label held. Null
 *  when the label holds no image, or nothing would be left. The Plannotator
 *  Inbox reads a stored label through it: a record from before picture
 *  choices kept `![B](b.png) B` as the label, which the card now reads as `B`. */
export const questionLabelWithoutImage = (label: string): string | null => {
  const m = label.match(CHOICE_IMAGE_RE);
  if (!m || m.index === undefined) return null;
  const rest = `${label.slice(0, m.index)} ${label.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
  const plain = rest || m[1].trim();
  return plain && plain !== label ? plain : null;
};

/**
 * A task-list choice's text (what follows `- [ ] `) read as this parser reads
 * it: the label split from the description (never inside an image), then
 * the picture taken out. The Plannotator Inbox reads a record stored by an
 * older parser through it: a dash inside an image's alt text used to split
 * the label there (`![Drawer A - closest](a.png) Drawer A` was stored as the
 * label `![Drawer A`).
 */
export const parseQuestionChoiceText = (raw: string): { label: string; description?: string; image?: QuestionChoiceImage } => {
  const split = splitLabel(raw);
  const choice: QuestionChoice = { ...split, settled: false, recommended: false };
  const picture = split.label ? pictureChoice(choice) : null;
  const out = picture ?? choice;
  return {
    label: out.label,
    ...(out.description ? { description: out.description } : {}),
    ...(out.image ? { image: out.image } : {}),
  };
};

/** A choice read as a picture choice: its first image (in the label first,
 *  then the description) taken out. Null when it holds no image, or taking
 *  it out would leave no label. */
const pictureChoice = (choice: QuestionChoice): QuestionChoice | null => {
  const inLabel = choice.label.match(CHOICE_IMAGE_RE);
  if (inLabel && inLabel.index !== undefined) {
    const label = questionLabelWithoutImage(choice.label);
    if (!label) return null;
    const aliases = [...new Set([...(choice.aliases ?? []), choice.label])];
    return { ...choice, label, aliases, image: { alt: inLabel[1].trim() || label, src: inLabel[2] } };
  }
  const desc = choice.description?.match(CHOICE_IMAGE_RE);
  if (!desc || desc.index === undefined || choice.description === undefined) return null;
  const rest = `${choice.description.slice(0, desc.index)} ${choice.description.slice(desc.index + desc[0].length)}`
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[—–-]\s+/, '');
  const { description: _d, ...base } = choice;
  return { ...base, ...(rest ? { description: rest } : {}), image: { alt: desc[1].trim() || choice.label, src: desc[2] } };
};

/** Every choice that holds an image becomes a picture choice, unless that
 *  would give two choices one label (they keep their labels as written). */
const withPictureChoices = (choices: QuestionChoice[]): QuestionChoice[] => {
  const next = choices.map((c) => pictureChoice(c) ?? c);
  const owners = new Map<string, number>();
  for (const c of next) owners.set(normalizeQuestionText(c.label), (owners.get(normalizeQuestionText(c.label)) ?? 0) + 1);
  return next.map((c, i) => (c.image && (owners.get(normalizeQuestionText(c.label)) ?? 0) > 1 && c.label !== choices[i].label ? choices[i] : c));
};

/**
 * Parse a `:::question*` directive body. Returns null when the block is not a
 * question (wrong kind, no prompt, oversized body): the renderer then shows
 * the ordinary directive callout. Never throws.
 */
/** Options for `parseQuestionBlock` and `indexQuestionBlocks`. */
export interface ParseQuestionBlockOptions {
  /** Read `Decision:` lines (`decisionOnAnswer`, `decision`). Default true.
   *  False: a `Decision:` line is ordinary prose (context after the prompt),
   *  and the result never carries `decisionOnAnswer` or `decision`. A line
   *  the default parse reads still ends the choice, bullet or recommendation
   *  above it, so the prompt, key and choices are always the default parse's
   *  (an answer stored against either parse matches the other). The
   *  Plannotator Inbox passes false: it records no decisions. */
  decisionLines?: boolean;
  /** Read the contract lines (`Stakes:`, `Shows:`, `Why:`, `Reversible:`)
   *  into `stakes`, `shows`, `why` and `reversible`. Default true. False: each
   *  such line stays a context line (plain text), and the result never
   *  carries those fields. As with `decisionLines`, a line the default parse
   *  reads still ends the choice, bullet or recommendation above it, so the
   *  prompt, key and choices are always the default parse's. Plan review and
   *  annotate pass false (approval "inbox-decision-mode": plan review shows
   *  the lines as plain text); picture choices are read either way. */
  contractLines?: boolean;
  /** Read option lines (approval "inbox-question-tradeoffs"): `Pros:`,
   *  `Cons:` and `Prototype:` lines indented under a `- [ ]` choice go into
   *  that choice's `pros`, `cons` and `prototype` (the first of each wins; a
   *  later one is description), and a `Prototype:` line at the block's own
   *  indent is the question's shared `prototype`. Default false: each line
   *  stays where it always went (a choice's description, or context), so
   *  plan review, annotate and every older reader show it as text. The key,
   *  labels and answers of `- [ ]` choices are the same either way. Only the
   *  Plannotator Inbox passes true. */
  optionLines?: boolean;
  /** Read change lines (a question that proposes a change): `Where:`,
   *  `Before:`, `After:` and `Source:` at the block's own indent into
   *  `change`, and `Where:` / `Before:` / `After:` indented under a `- [ ]`
   *  choice into that choice's `before` / `after` (and `places`). A value is the rest of the line (text,
   *  one `![alt](src)` picture, or `none`), or, with nothing after the colon,
   *  the `> ` quoted lines right under it, or the picture (words above it its
   *  caption) or fenced block on the lines under it (`bareValueBelow`). A bold
   *  title squeezed before a label (`**Title.** Where: …`) stays as text. Default false: every such line
   *  stays where it always went (context, or the choice's description), as
   *  it does in every older reader. A line is read only where the default
   *  parse would have kept it as a context line of its own (never the
   *  continuation of a plain bullet or a recommendation), so the prompt, the
   *  key, the labels and the recommendation are the default parse's. Only the
   *  Plannotator Inbox's cards pass true; its server stores the default
   *  parse. */
  changeLines?: boolean;
}

export const parseQuestionBlock = (
  directiveKind: string | undefined,
  body: string,
  options?: ParseQuestionBlockOptions,
): ParsedQuestion | null => {
  const found = { numberedLists: 0, taskChoices: 0 };
  const parsed = parseQuestionBlockWith(directiveKind, body, options, -1, found);
  // Numbered choices (issue #4132): a pick block with no task-list choices
  // whose `Recommended:` line names by its label an item of exactly one
  // numbered list (`1. **Jobs queue**: …`) takes that list's items as its
  // choices. When a plain bullet also holds that label, the list wins only
  // if every bullet's label is one of the list's labels (the bullets are a
  // glossary of the choices); otherwise the bullets are the choices (a list
  // of steps that repeats one of them). Every other block is the parse
  // above, unchanged.
  if (!parsed || directiveKind === 'question-text' || found.taskChoices > 0 || found.numberedLists === 0) return parsed;
  if (!parsed.recommendation) return parsed;
  let numbered: ParsedQuestion | null = null;
  for (let list = 0; list < found.numberedLists; list++) {
    const candidate = parseQuestionBlockWith(directiveKind, body, options, list);
    if (!candidate || !recommendationNamesByLabel(candidate)) continue;
    if (numbered) return parsed;
    numbered = candidate;
  }
  if (!numbered) return parsed;
  if (recommendationNamesByLabel(parsed) && !bulletsAreGlossaryOf(parsed, numbered)) return parsed;
  return numbered;
};

/** Whether every plain-bullet choice of `bullets` has the label (normalized)
 *  of one of `numbered`'s choices: the bullets then define the choices. */
const bulletsAreGlossaryOf = (bullets: ParsedQuestion, numbered: ParsedQuestion): boolean => {
  const labels = new Set(numbered.choices.map((c) => normalizeQuestionText(c.label)));
  return bullets.choices.every((c) => labels.has(normalizeQuestionText(c.label)));
};

/** Whether a question's recommendation names its recommended choices by a
 *  whole label or name (normalized): the line, its part before a dash, its
 *  bold lead, or on pick any one of its `,` / `;` / `and` parts. Not when it
 *  names a choice only by the start of its label, or names none. */
const recommendationNamesByLabel = (q: ParsedQuestion): boolean => {
  const text = q.recommendation;
  const recommended = q.choices.filter((c) => c.recommended);
  if (!text || q.suggestedText !== undefined || recommended.length === 0) return false;
  const parts = [text, ...(q.kind === 'multi' ? text.split(/\s*[;,]\s*|\s+(?:and|&|\+)\s+/i) : [])];
  const names = new Set(
    parts.flatMap((p) => [p, splitLabel(p).label, splitBoldLead(p)?.label ?? '']).map(normalizeQuestionText).filter(Boolean),
  );
  return recommended.every((c) => [c.label, ...(c.aliases ?? [])].some((name) => names.has(normalizeQuestionText(name))));
};

/** A numbered list item at the block's own indent (`1. text`, `2) text`). */
const NUMBERED_ITEM_RE = /^\s*\d{1,9}([.)])\s+(.*)$/;

/** `parseQuestionBlock`, with the numbered list (by its index in the block)
 *  that stands in for the plain bullets as the choices (-1: none, the
 *  default parse). `found` gets how many numbered lists the block has and
 *  how many task-list choices. */
const parseQuestionBlockWith = (
  directiveKind: string | undefined,
  body: string,
  options: ParseQuestionBlockOptions | undefined,
  numberedList: number,
  found?: { numberedLists: number; taskChoices: number },
): ParsedQuestion | null => {
  if (!isQuestionDirectiveKind(directiveKind)) return null;
  const readDecisionLines = options?.decisionLines !== false;
  const readContractLines = options?.contractLines !== false;
  const readOptionLines = options?.optionLines === true;
  const readChangeLines = options?.changeLines === true;
  if (typeof body !== 'string') return null;
  const lines = body.replace(/\r\n?/g, '\n').replace(UNICODE_LINE_SEPARATORS_RE, ' ').split('\n');
  // Looked for first: only a question with this line reads a choice's `For:`, which is prose anywhere else.
  const standsForLine = readOptionLines ? findStandsForLine(lines) : null;

  let prompt = '';
  let promptLine = -1;
  // The text the key is hashed from when an id label came first: the label
  // line, which builds before the label was dropped read as the prompt, so a
  // stored question keeps its key (and its picks, answers and supersedes).
  let keyText: string | undefined;
  let keyTextLine = -1;
  let keyTextContext = -1;
  // The whole prompt line when a card line written after its bold title was split off (the key's text).
  let promptKeyText: string | undefined;
  const contextLines: string[] = [];
  const choices: QuestionChoice[] = [];
  const raws: string[] = [];
  // Further names a recommendation may use per choice (plain bullets only).
  const choiceNames: string[][] = [];
  // A plain bullet's context lines: its own line plus every continuation
  // line, so all of them leave the context when the bullets become choices.
  const plainBullets: { text: string; first: string; contextIndices: number[]; legacyText?: string }[] = [];
  // Context lines to drop at the end: plain bullets that became choices, and
  // the lines that wrap the final recommendation.
  const dropContext = new Set<number>();
  // The current recommendation's wrapped lines (their context indices). They
  // sit in the context until the end, so a later `Recommended:` that
  // replaces this one leaves them there instead of losing them.
  let recommendationWrapIndices: number[] = [];
  // The recommendation as its line reads, and with the lines that wrap it
  // (see isRecommendationWrap). A choice is matched on the line first.
  let recommendation: string | undefined;
  let recommendationWrapped: string | undefined;
  let recommendationOpen = false;
  // Any `Recommended:` (or arrow) line, even an empty one: a block that has
  // one never reads a recommended marker in a label.
  let recommendationLine = false;
  let lastChoice = -1;
  // The plain bullet the next line may continue (CommonMark list-item
  // paragraph rules): an indented line, or an unindented "lazy" line that
  // starts no other block, continues it; after a blank line only a line
  // indented to the bullet's content column does (a further paragraph).
  // `legacy`: a `Context:` line ended the bullet, but builds before 0.28.27
  // read it (and the lines after it) as the bullet's wrapped text; they are
  // gathered into `legacyText` only, for an alias (see below).
  let openBullet: { index: number; contentColumn: number; afterBlank: boolean; legacy?: true } | null = null;
  let decisionFlag = false;
  let decision: QuestionDecisionLink | undefined;
  const replaces: string[] = [];
  const contract: { stakes?: string; shows?: QuestionShows; why?: string; reversible?: QuestionIrreversible | null; goal?: string; assumes?: string[]; prototype?: QuestionPrototype } = {};
  const looks: QuestionShows[] = [];
  // How much context came before the first choice (`Details:` reads only that far).
  let contextBeforeChoices = -1;
  // A code fence open anywhere in the body after the prompt: a contract line
  // inside it is code, never read.
  let bodyFence: string | null = null;
  const trackBodyFence = (line: string) => {
    const marker = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (!marker) return;
    if (!bodyFence) bodyFence = marker;
    else if (marker[0] === bodyFence[0] && marker.length >= bodyFence.length && line.trim() === marker) bodyFence = null;
  };

  // Each body line's index in the context, when it went there, and the
  // numbered items written at the block's indent: read only after the loop
  // (`numberedLists`), they change nothing the loop does.
  const lineContext = new Map<number, number>();
  let currentLine = -1;
  // A bare `Before:` / `After:` whose value is written on the lines under it
  // (`bareValueBelow`), up to line `end`: where the default parse puts those lines is recorded.
  let valueBelow: { event: TrackedChangeLine; owner: number; from: number; end: number } | null = null;
  const numberedStarts: { line: number; delimiter: string; column: number; text: string }[] = [];
  const pushContext = (line: string) => {
    if (valueBelow && currentLine > valueBelow.from && currentLine <= valueBelow.end) valueBelow.event.ctx.push(contextLines.length);
    lineContext.set(currentLine, contextLines.length);
    contextLines.push(line);
  };
  // The code fence open in the current choice's or bullet's continuation
  // lines (its marker run), so a `Context:` line inside it stays code.
  let continuationFence: string | null = null;
  const trackContinuationFence = (line: string) => {
    const marker = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (!marker) return;
    if (!continuationFence) continuationFence = marker;
    else if (marker[0] === continuationFence[0] && marker.length >= continuationFence.length && line.trim() === marker) continuationFence = null;
  };

  // Change lines (`changeLines`). Every line of one is first put exactly
  // where the default parse puts it (a context line, or a piece of its
  // choice's description), and where it went is recorded. Only a shape the
  // card draws whole leaves those places at the end (`acceptChangeLines`);
  // anything else stays as written, so nothing an agent wrote is lost.
  const changeEvents: TrackedChangeLine[] = [];
  // A choice's own lines (indented under it, or right under its line), by choice.
  const choiceChangeEvents = new Map<number, TrackedChangeLine[]>();
  const trackChange = (choice: number, event: TrackedChangeLine) => {
    if (choice === -1) {
      changeEvents.push(event);
      return;
    }
    const list = choiceChangeEvents.get(choice) ?? [];
    list.push(event);
    choiceChangeEvents.set(choice, list);
  };
  // Each choice's description as the default parse builds it, piece by piece.
  const descParts: string[][] = [];
  let changeSource: { value: string; contextIndex: number } | undefined;
  // A bare `Before:` / `After:` still taking its `> ` quoted lines. A value
  // written after the colon is that one line: the plain line under it is
  // the agent's own words (commentary), never part of the value.
  let openValue: { event: TrackedChangeLine & { field: 'before' | 'after' }; owner: number; inDescription: boolean; lastLine: number } | null = null;
  const continuesValue = (i: number, text: string, inDescription: boolean, owner: number): boolean => {
    if (!openValue || openValue.lastLine !== i - 1 || openValue.inDescription !== inDescription || openValue.owner !== owner) return false;
    return openValue.event.quoted && QUOTE_LINE_RE.test(text);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    currentLine = i;
    if (line.trim() === '') {
      lastChoice = -1;
      if (openBullet) openBullet.afterBlank = true;
      recommendationOpen = false;
      if (contextLines.length > 0 && contextLines[contextLines.length - 1] !== '') pushContext('');
      continue;
    }
    const choice = directiveKind === 'question-text' ? null : line.match(CHOICE_RE);
    if (choice) {
      const raw = choice[2].trim();
      const { label, description } = splitLabel(raw);
      if (!label) continue;
      const legacyLabel = legacyImageSplitLabel(raw);
      if (contextBeforeChoices === -1) contextBeforeChoices = contextLines.length;
      choices.push({
        label,
        ...(description ? { description } : {}),
        ...(legacyLabel ? { aliases: [legacyLabel] } : {}),
        settled: choice[1].toLowerCase() === 'x',
        recommended: false,
      });
      raws.push(raw);
      descParts.push(description ? [description] : []);
      lastChoice = choices.length - 1;
      openBullet = null;
      continuationFence = null;
      recommendationOpen = false;
      continue;
    }
    if (standsForLine?.index === i) {
      // Above the prompt it stays the key's text, as an id label does: a parse without option lines (the Inbox's
      // stored key, `findQuestionBlocks`) reads this line as the prompt, and the card's key must be that one.
      if (!prompt && keyText === undefined) {
        keyText = line.trim().replace(/^#{1,6}\s+/, '');
        keyTextLine = i;
      }
      lastChoice = -1;
      openBullet = null;
      recommendationOpen = false;
      continue;
    }
    const replacesLine = line.match(REPLACES_RE);
    if (replacesLine) {
      for (const raw of replacesLine[1].split(/[\s,;]+/)) {
        const token = raw.replace(/\.$/, '');
        if (token && !replaces.includes(token)) replaces.push(token);
      }
      lastChoice = -1;
      openBullet = null;
      recommendationOpen = false;
      continue;
    }
    const rec = line.match(RECOMMENDED_RE) ?? line.match(ARROW_RE);
    if (rec) {
      recommendationLine = true;
      const text = rec[1].replace(/[*_]{1,2}$/, '').trim();
      if (text) {
        recommendation = recommendationWrapped = text;
        recommendationWrapIndices = [];
      }
      recommendationOpen = !!text;
      lastChoice = -1;
      openBullet = null;
      continue;
    }
    // The asker's own label before the prompt (`id: sd-approach`): never the
    // prompt, but it still shows, as the first context line, and the first
    // one stays the key's text (see `keyText`).
    if (!prompt && ID_LABEL_RE.test(line)) {
      if (keyText === undefined) {
        keyText = line.trim().replace(/^#{1,6}\s+/, '');
        keyTextLine = i;
        keyTextContext = contextLines.length;
      }
      pushContext(line.trimEnd());
      continue;
    }
    if (!prompt) {
      // A bold title with a card line after it (`**Shorter header.** Where: …`): the title is the
      // prompt and the rest is read as its own line. The key stays the whole line's, as before.
      const titled = line.match(TITLE_THEN_MORE_RE);
      const rest = titled?.[3];
      if (rest && ((readChangeLines && readChangeLine(rest)) || (readContractLines && readContractLine(rest)))) {
        prompt = titled![2]!;
        promptKeyText = line.trim();
        promptLine = i;
        lines[i] = titled![1]! + rest;
        i--;
        continue;
      }
      // A heading marker on the prompt line (`### Which…?`) is dropped.
      prompt = line.trim().replace(/^#{1,6}\s+/, '');
      promptLine = i;
      continue;
    }
    // A contract line (`Stakes:`, `Shows:`, `Why:`, `Reversible:`): read once
    // per field, never context, and only at the block's own indent (the
    // prompt's): an indented `Why:` under a choice or a plain bullet is that
    // choice's text. It ends the choice, bullet or recommendation above it,
    // as a `Context:` line does. Without contract lines it does exactly the
    // same and is kept as context.
    const fenceBefore = bodyFence;
    trackBodyFence(line);
    const atBlockIndent = indentWidth(line) <= indentWidth(lines[promptLine] ?? '');
    const numberedItem = fenceBefore || bodyFence || !atBlockIndent ? null : line.match(NUMBERED_ITEM_RE);
    if (numberedItem && numberedItem[2].trim()) {
      numberedStarts.push({
        line: i,
        delimiter: numberedItem[1],
        column: indentWidth(line) + (line.trimStart().length - numberedItem[2].length),
        text: numberedItem[2].trim(),
      });
    }
    const contractLine =
      fenceBefore || bodyFence || continuationFence || !atBlockIndent
        ? null
        : (readContractLine(line, readContractLines) ?? (readOptionLines ? readSharedPrototypeLine(line) : null));
    // A later `Shows:` line is one more thing to look at: every one is read (the card draws them all, never a few
    // previews and then the rest as raw lines).
    const moreLooks = contractLine?.field === 'shows' && readContractLines && 'shows' in contract;
    if (contractLine && (moreLooks || !(contractLine.field in contract))) {
      if (!moreLooks) (contract as Record<string, unknown>)[contractLine.field] = contractLine.value;
      if (contractLine.field === 'shows' && readContractLines) looks.push(contractLine.value);
      if (!readContractLines && contractLine.field !== 'prototype') pushContext(line.trim());
      lastChoice = -1;
      recommendationOpen = false;
      if (openBullet) {
        // Builds before contract lines joined such a line onto the plain
        // bullet above it: keep that text as a name a stored answer may quote.
        const inItem = indentWidth(line) >= openBullet.contentColumn;
        const continues = openBullet.afterBlank ? inItem : inItem || !STARTS_OTHER_BLOCK_RE.test(line.trimStart());
        if (continues) {
          const target = plainBullets[openBullet.index];
          target.legacyText = `${target.legacyText ?? target.text} ${line.trim()}`;
          openBullet.legacy = true;
          openBullet.afterBlank = false;
        } else {
          openBullet = null;
        }
      }
      continue;
    }
    // A `Decision:` line the default parse reads (the first flag, the first
    // link) ends the choice, bullet or recommendation before it. Without
    // decision lines it does exactly the same and is kept as context, so the
    // choices are always the default parse's (a stored answer still matches).
    const decisionLine = line.match(DECISION_RE);
    if (decisionLine) {
      if (!decisionFlag && DECISION_FLAG_RE.test(decisionLine[1])) {
        decisionFlag = true;
        lastChoice = -1;
        openBullet = null;
        recommendationOpen = false;
        if (!readDecisionLines) pushContext(line.trim());
        continue;
      }
      const link = decision ? null : parseDecisionLink(decisionLine[1]);
      if (link) {
        decision = link;
        lastChoice = -1;
        openBullet = null;
        recommendationOpen = false;
        if (!readDecisionLines) pushContext(line.trim());
        continue;
      }
    }
    if (recommendationOpen) {
      if (recommendationWrapped && isRecommendationWrap(recommendationWrapped, line)) {
        recommendationWrapped = `${recommendationWrapped} ${line.trim().replace(/[*_]{1,2}$/, '').trim()}`;
        recommendationWrapIndices.push(contextLines.length);
        pushContext(line.trimEnd());
        continue;
      }
      recommendationOpen = false;
    }
    // Inside a code fence a choice's continuation lines are code: a
    // `Context:` line there is the code's, not the block's context.
    const contextLine = !continuationFence && CONTEXT_LINE_RE.test(line);
    // An indented line right under a choice continues that choice (a
    // `Context:` line never does: it is context).
    if (lastChoice !== -1 && /^\s+\S/.test(line) && !contextLine) {
      trackContinuationFence(line);
      const c = choices[lastChoice];
      const extra = line.trim();
      const standsFor = standsForLine && !continuationFence && c.standsFor === undefined ? extra.match(CHOICE_STANDS_FOR_RE)?.[1] : undefined;
      if (standsFor) {
        c.standsFor = standsFor;
        continue;
      }
      // An option line (`Pros:`, `Cons:`, `Prototype:`), read once per field: never the description.
      const optionLine = readOptionLines && !continuationFence ? readOptionLine(extra) : null;
      if (optionLine && c[optionLine.field] === undefined) {
        if (optionLine.field === 'prototype') c.prototype = optionLine.value;
        else c[optionLine.field] = optionLine.value;
        continue;
      }
      // A choice's own `Where:` / `Before:` / `After:` (or a line of its
      // value): recorded, and still put in the description as the default
      // parse does; it leaves it only if the choice's place is drawn.
      if (readChangeLines && !continuationFence) {
        const part = descParts[lastChoice]!.length;
        if (continuesValue(i, extra, true, lastChoice)) {
          openValue!.event.lines.push(unquote(extra));
          openValue!.event.parts.push(part);
          openValue!.lastLine = i;
        } else {
          const changeLine = readChangeLine(extra);
          const text = changeLine?.value.trim() ?? '';
          if (changeLine && changeLine.field === 'where' && text) {
            trackChange(lastChoice, { field: 'where', value: text, ctx: [], parts: [part] });
          } else if (changeLine && (changeLine.field === 'before' || changeLine.field === 'after')) {
            const below = text ? null : bareValueBelow(lines, i, indentWidth(line), readOptionLines);
            const event: TrackedChangeLine & { field: 'before' | 'after' } = { field: changeLine.field, lines: text ? [text] : [], quoted: !text && !below, ctx: [], parts: [part], ...(below ? { below: below.value } : {}) };
            trackChange(lastChoice, event);
            openValue = { event, owner: lastChoice, inDescription: true, lastLine: i };
            if (below) valueBelow = { event, owner: lastChoice, from: i, end: below.end };
          }
        }
        if (valueBelow && i <= valueBelow.end && valueBelow.owner === lastChoice && !valueBelow.event.parts.includes(part)) valueBelow.event.parts.push(part);
      }
      descParts[lastChoice]!.push(extra);
      if (c.description) c.description = `${c.description} ${extra}`;
      else c.description = extra;
      raws[lastChoice] = `${raws[lastChoice]} ${extra}`;
      continue;
    }
    lastChoice = -1;
    const bullet = line.match(PLAIN_BULLET_RE);
    if (openBullet && !bullet) {
      // Indentation is compared with the bullet's own content column, never
      // with zero: a question inside a list item has every body line indented.
      const inItem = indentWidth(line) >= openBullet.contentColumn;
      const continues = openBullet.afterBlank
        ? inItem
        : inItem || !STARTS_OTHER_BLOCK_RE.test(line.trimStart());
      if (continues) {
        const target = plainBullets[openBullet.index];
        openBullet.afterBlank = false;
        if (contextLine || openBullet.legacy) {
          // Context, not the bullet: what an older build joined to the label
          // is kept only as a name a stored answer may quote.
          target.legacyText = `${target.legacyText ?? target.text} ${line.trim()}`;
          openBullet.legacy = true;
          pushContext(line.trimEnd());
          continue;
        }
        trackContinuationFence(line);
        target.text = `${target.text} ${line.trim()}`;
        target.contextIndices.push(contextLines.length);
        pushContext(line.trimEnd());
        continue;
      }
    }
    openBullet = null;
    continuationFence = null;
    // Change lines at the block's indent: only where the default parse keeps
    // the line as a context line of its own (outside a code fence, not a
    // bullet). The line goes to the context as always; where it went is
    // recorded. A choice's own lines are indented under it: one written at
    // the block's indent, even right after a choice, is the question's.
    if (readChangeLines && !bullet && !fenceBefore && !bodyFence && atBlockIndent) {
      const at = contextLines.length;
      if (continuesValue(i, line.trim(), false, -1)) {
        openValue!.event.lines.push(unquote(line));
        openValue!.event.ctx.push(at);
        openValue!.lastLine = i;
        pushContext(line.trimEnd());
        continue;
      }
      // A bold title squeezed before the label (`**Wider list.** Where: …`):
      // the label is read, and the title stays as text when the place is drawn.
      const squeezed = line.match(SQUEEZED_CHANGE_RE);
      const changeLine = readChangeLine(squeezed ? line.slice(squeezed[0].length) : line);
      const title = squeezed ? { title: squeezed[1]!.trim() } : {};
      if (changeLine) {
        const text = changeLine.value.trim();
        if (changeLine.field === 'where' && text) {
          trackChange(-1, { field: 'where', value: text, ctx: [at], parts: [], ...title });
        } else if (changeLine.field === 'source' && text && !changeSource && !squeezed) {
          changeSource = { value: text, contextIndex: at };
        } else if (changeLine.field === 'before' || changeLine.field === 'after') {
          const below = text ? null : bareValueBelow(lines, i, indentWidth(line), readOptionLines);
          const event: TrackedChangeLine & { field: 'before' | 'after' } = { field: changeLine.field, lines: text ? [text] : [], quoted: !text && !below, ctx: [at], parts: [], ...title, ...(below ? { below: below.value } : {}) };
          trackChange(-1, event);
          openValue = { event, owner: -1, inDescription: false, lastLine: i };
          if (below) valueBelow = { event, owner: -1, from: i, end: below.end };
        }
        pushContext(line.trimEnd());
        continue;
      }
    }
    if (bullet && bullet[1].trim()) {
      plainBullets.push({ text: bullet[1].trim(), first: bullet[1].trim(), contextIndices: [contextLines.length] });
      openBullet = {
        index: plainBullets.length - 1,
        contentColumn: indentWidth(line) + (line.trimStart().length - bullet[1].length),
        afterBlank: false,
      };
    }
    pushContext(line.trimEnd());
  }
  // The change lines the card draws whole (`acceptChangeLines`): their
  // places and values; the context lines and description pieces they leave.
  const accepted = readChangeLines
    ? acceptChangeLines(changeEvents, choices.map((_, index) => choiceChangeEvents.get(index) ?? []))
    : null;
  // Each choice's description as the default parse has it, and without the
  // pieces its drawn places took: its recommended marker is read as the
  // default parse reads it, so the card and the stored record agree.
  const defaultDescriptions = choices.map((c) => c.description);
  const keptDescriptions: Array<string | undefined> = choices.map((c) => c.description);
  if (accepted) {
    accepted.choices.forEach((placesOfChoice, index) => {
      const c = choices[index]!;
      if (placesOfChoice.places.length === 0) return;
      const kept = descParts[index]!.filter((_, part) => !placesOfChoice.parts.has(part));
      const description = kept.join(' ').trim();
      if (description) c.description = description;
      else delete c.description;
      keptDescriptions[index] = c.description;
      const first = placesOfChoice.places[0]!;
      if (first.before) c.before = first.before;
      if (first.after) c.after = first.after;
      if (placesOfChoice.places.length > 1 || placesOfChoice.places.some((g) => g.where !== undefined)) c.places = placesOfChoice.places;
    });
  }

  // A label and nothing to ask: the label is the prompt, as before it was
  // read, and leaves the context.
  if (!prompt && keyText !== undefined) {
    prompt = keyText;
    promptLine = keyTextLine;
    dropContext.add(keyTextContext);
  }
  if (!prompt) return null;

  // The numbered lists at the block's indent, two items or more: an item is
  // its line and the lines indented to its text under it (blank lines
  // between allowed); items one after another, only blank lines between and
  // the same `.` or `)`, are one list. A line the loop did not put in the
  // context (a recommendation, a contract line) ends the item.
  const numberedLists: { text: string; first: string; contextIndices: number[] }[][] = [];
  {
    const starts = new Set(numberedStarts.map((s) => s.line));
    let list: { text: string; first: string; contextIndices: number[] }[] = [];
    let delimiter = '';
    let lastLine = -1;
    const close = () => {
      if (list.length >= 2) numberedLists.push(list);
      list = [];
    };
    for (const start of numberedStarts) {
      const at = lineContext.get(start.line);
      if (at === undefined) {
        close();
        continue;
      }
      const item = { text: start.text, first: start.text, contextIndices: [at] };
      let end = start.line;
      for (let j = start.line + 1; j < lines.length && !starts.has(j); j++) {
        if (lines[j].trim() === '') continue;
        const ctx = lineContext.get(j);
        if (ctx === undefined || indentWidth(lines[j]) < start.column) break;
        item.text = `${item.text} ${lines[j].trim()}`;
        item.contextIndices.push(ctx);
        end = j;
      }
      const sameList = list.length > 0 && start.delimiter === delimiter && lines.slice(lastLine + 1, start.line).every((l) => l.trim() === '');
      if (!sameList) close();
      list.push(item);
      delimiter = start.delimiter;
      lastLine = end;
    }
    close();
  }
  if (found) {
    found.numberedLists = numberedLists.length;
    found.taskChoices = choices.length;
  }

  // A pick question written with plain bullets: the bullets are the choices
  // (or the numbered list `parseQuestionBlock` picked, see there).
  const bulletChoices = numberedLists[numberedList] ?? plainBullets;
  const choicesArePlainBullets = choices.length === 0 && directiveKind !== 'question-text' && bulletChoices.length > 0;
  if (choicesArePlainBullets) {
    const bullets: { text: string; first: string; contextIndices: number[]; legacyText?: string }[] = bulletChoices;
    const { splits, names } = plainBulletSplits(bullets);
    bullets.forEach((bullet, i) => {
      const { label, description } = splits[i];
      if (!label) return;
      // A bullet a `Context:` line ended: what builds before 0.28.27 read as
      // its label (the context joined on), so an answer stored then still
      // selects it.
      const legacy = bullet.legacyText
        ? (() => {
          const plain = splitLabel(bullet.legacyText);
          const preferred = splitBoldLead(bullet.legacyText) ?? plain;
          return [bullet.legacyText, capChoiceLabel(preferred).label, preferred.label, plain.label];
        })()
        : [];
      const aliases = [...new Set([bullet.text, ...names[i], ...legacy])]
        .filter((name) => name && normalizeQuestionText(name) !== normalizeQuestionText(label));
      choices.push({
        label,
        ...(description ? { description } : {}),
        ...(aliases.length > 0 ? { aliases } : {}),
        settled: false,
        recommended: false,
      });
      raws.push(bullet.text);
      choiceNames.push(names[i]);
      for (const index of bullet.contextIndices) dropContext.add(index);
      const first = Math.min(...bullet.contextIndices);
      if (Number.isFinite(first) && (contextBeforeChoices === -1 || first < contextBeforeChoices)) contextBeforeChoices = first;
    });
  }
  // Two choices whose text before the dash is the same ("Yes — keep it", "Yes — drop it") would be one answer: each
  // takes its whole text as its label, so a pick, a stored answer and the reply name one choice.
  const labelCount = new Map<string, number>();
  for (const c of choices) labelCount.set(normalizeQuestionText(c.label), (labelCount.get(normalizeQuestionText(c.label)) ?? 0) + 1);
  choices.forEach((c, i) => {
    // A choice's own Before / After was description text to the default parse: it counts here too, so both read one label.
    if (!(c.description || c.before || c.after) || (labelCount.get(normalizeQuestionText(c.label)) ?? 0) < 2) return;
    const { description: _d, ...rest } = c;
    choices[i] = { ...rest, label: raws[i]!.trim() };
  });
  if (choices.some((c) => c.label.includes('![') || c.description?.includes('!['))) {
    choices.splice(0, choices.length, ...withPictureChoices(choices));
  }
  for (const index of recommendationWrapIndices) dropContext.add(index);
  // The change: present when the card draws a place (the block's or a
  // choice's). `Source:` leaves the context only when it shows with the place
  // picture (a Where and a `Shows:` picture); otherwise it stays as written.
  let change: QuestionChange | undefined;
  if (accepted && (accepted.groups.length > 0 || accepted.choices.some((c) => c.places.length > 0))) {
    const shownWithPicture = !!changeSource && accepted.where !== undefined && readContractLines && contract.shows?.kind === 'image';
    change = {
      ...(accepted.where !== undefined ? { where: accepted.where } : {}),
      ...(shownWithPicture ? { source: changeSource!.value } : {}),
      groups: accepted.groups,
    };
    for (const index of accepted.context) dropContext.add(index);
    for (const { index, text } of accepted.titles) contextLines[index] = text;
    if (shownWithPicture) dropContext.add(changeSource!.contextIndex);
  }
  // The first choice's place once the dropped lines are gone.
  if (contextBeforeChoices !== -1) contextBeforeChoices -= [...dropContext].filter((i) => i < contextBeforeChoices).length;
  for (let i = contextLines.length - 1; i >= 0; i--) if (dropContext.has(i)) contextLines.splice(i, 1);

  const kind: QuestionKind = choices.length === 0 || directiveKind === 'question-text'
    ? 'text'
    : directiveKind === 'question-multi' ? 'multi' : 'single';

  // No `Recommended:` line: a recommendation written into a choice's label
  // (`- [ ] Foo (Recommended) — why`) names that choice, so the card still
  // shows the tag, Accept recommended and "(your recommendation)". Exactly
  // one marked choice on a pick-one question (several name none: the labels
  // stay as written), any number on pick any. The marker leaves the label;
  // the raw label stays an alias, so an answer that quotes it still matches.
  // A label that would then twin another choice's keeps its marker.
  // Decided on the description as the default parse has it (a choice's own
  // change lines included), so the card and the stored record agree.
  const marked = kind === 'text' ? [] : choices.map((c, i) => {
    const trimmed = !choicesArePlainBullets && keptDescriptions[i] !== defaultDescriptions[i] && c.description === keptDescriptions[i];
    if (!trimmed) return questionChoiceWithoutRecommendedMarker(c);
    const asDefault = questionChoiceWithoutRecommendedMarker({ label: c.label, description: defaultDescriptions[i] });
    if (!asDefault) return null;
    return questionChoiceWithoutRecommendedMarker(c) ?? { label: asDefault.label, ...(c.description ? { description: c.description } : {}) };
  });
  const markedAt = marked.flatMap((m, i) => (m ? [i] : []));
  const withoutMarker = (i: number) => {
    const c = choices[i];
    const next = marked[i]!;
    const twin = choices.some((o, j) => j !== i && normalizeQuestionText(o.label) === normalizeQuestionText(next.label));
    if (twin) return;
    const aliases = next.label === c.label ? c.aliases : [...new Set([...(c.aliases ?? []), c.label])];
    const { description: _d, aliases: _a, ...rest } = c;
    choices[i] = {
      ...rest,
      label: next.label,
      ...(next.description ? { description: next.description } : {}),
      ...(aliases?.length ? { aliases } : {}),
    };
  };
  if (!recommendationLine && kind !== 'text') {
    if (markedAt.length === 1 || (kind === 'multi' && markedAt.length > 0)) {
      for (const i of markedAt) {
        withoutMarker(i);
        choices[i].recommended = true;
      }
    }
  }

  let suggestedText: string | undefined;
  if (recommendation) {
    const wrapped = recommendationWrapped ?? recommendation;
    let hits: number[] = [];
    if (kind !== 'text') {
      // A label written with a marker is named by its label without it too.
      const names = choices.map((_, i) => [...(choiceNames[i] ?? []), ...(marked[i] ? [marked[i]!.label] : [])]);
      hits = matchRecommendation(recommendation, raws, choices, kind === 'multi', names, choicesArePlainBullets);
      if (hits.length === 0 && wrapped !== recommendation) {
        hits = matchRecommendation(wrapped, raws, choices, kind === 'multi', names, choicesArePlainBullets);
      }
    }
    if (hits.length > 0) for (const hit of hits) choices[hit].recommended = true;
    else suggestedText = wrapped;
    recommendation = wrapped;
    // The line decides; a marker left in a label is clutter (`Foo
    // (Recommended) (your recommendation)`) or a second recommendation the
    // card would show beside the line's: it leaves every label (matched
    // above against the label as written, which stays an alias).
    for (const i of markedAt) withoutMarker(i);
  }

  // The scenario table: its header names choices by their final labels, so it
  // is read last. Its lines stay in the context (every reader that does not
  // draw `scenarios` shows the table as before); the card that draws the
  // section leaves them out when it renders (`contextWithoutScenarioTable`).
  let scenarios: QuestionScenarioTable | undefined;
  // The table's first line, trimmed: a `Details:` body ends there (the card draws the table as its own section).
  let scenarioFirstLine: string | undefined;
  if (kind !== 'text') {
    const names = choices.map((c, i) => [...(choiceNames[i] ?? []), ...(c.aliases ?? []), ...(marked[i] ? [marked[i]!.label] : [])]);
    const matchHeader = (header: string): number =>
      matchRecommendation(header, raws, choices, false, names, choicesArePlainBullets)[0] ?? firstWordsChoice(header, choices);
    const read = readQuestionScenarioTable(contextLines, indentWidth(lines[promptLine] ?? ''), choices.map((c) => c.label), matchHeader);
    scenarios = read?.table;
    scenarioFirstLine = read ? contextLines[read.indices[0]!]?.trim() : undefined;
  }

  // Context keeps each line's indentation (a nested list, a wrapped list item,
  // a code fence), less the indentation every line shares, so it renders as
  // the markdown it was written as.
  const shared = Math.min(...contextLines.filter((l) => l.trim() !== '').map(indentWidth));
  const contextOf = (part: readonly string[]) => part
    .map((l) => (Number.isFinite(shared) && shared > 0 ? dedent(l, shared) : l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .trimEnd();
  const context = contextOf(contextLines);
  // `Details:` (question-details.ts): read on the context before the first choice, at the block's own indent.
  const details = readContractLines && /details/i.test(context)
    ? readQuestionDetails(
      contextOf(contextBeforeChoices === -1 ? contextLines : contextLines.slice(0, contextBeforeChoices)),
      Math.max(0, indentWidth(lines[promptLine] ?? '') - (Number.isFinite(shared) ? shared : 0)),
      scenarioFirstLine ? (line) => line.trim() === scenarioFirstLine : undefined,
    )
    : undefined;
  const waits = readContractLines ? readQuestionWaits(context) : undefined;

  return {
    kind,
    directiveKind,
    prompt,
    promptLine,
    context,
    choices: kind === 'text' ? [] : choices,
    ...(recommendation ? { recommendation } : {}),
    ...(suggestedText ? { suggestedText } : {}),
    ...(markedAt.length > 0 ? { recommendedMarker: true as const } : {}),
    key: questionKey(kind, keyText ?? promptKeyText ?? prompt),
    ...(!readDecisionLines ? {} : decision ? { decision } : decisionFlag ? { decisionOnAnswer: true as const } : {}),
    ...(replaces.length > 0 ? { replaces } : {}),
    ...(standsForLine ? { standsFor: standsForLine.id } : {}),
    ...(readContractLines && contract.stakes ? { stakes: contract.stakes } : {}),
    ...(readContractLines && contract.shows ? { shows: contract.shows, looks } : {}),
    ...(readContractLines && contract.why ? { why: contract.why } : {}),
    ...(readContractLines && contract.reversible ? { reversible: contract.reversible } : {}),
    ...(readContractLines && contract.goal ? { goal: contract.goal } : {}),
    ...(readContractLines && contract.assumes ? { assumes: contract.assumes } : {}),
    ...(readOptionLines && contract.prototype ? { prototype: contract.prototype } : {}),
    ...(change ? { change } : {}),
    ...(scenarios ? { scenarios } : {}),
    ...(details ? { details } : {}),
    ...(waits ? { waits } : {}),
  };
};

/** The block shape `indexQuestionBlocks` reads (structural, so core does not
 *  depend on the UI's `Block` type). */
export interface QuestionSourceBlock {
  id: string;
  type: string;
  directiveKind?: string;
  content: string;
  startLine: number;
}

export interface IndexedQuestion {
  blockId: string;
  /** 1-based position among the document's question blocks. */
  number: number;
  /** Document line of the prompt (1-based). */
  line: number;
  question: ParsedQuestion;
}

/** The one de-duplication rule for keys within a document: the first block
 *  with a key keeps it, later ones get `-2`, `-3`… in document order. Shared
 *  by `indexQuestionBlocks` and `findQuestionBlocks` so they cannot differ. */
const questionKeyDeduper = (): ((key: string) => string) => {
  const seen = new Map<string, number>();
  return (key) => {
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? key : `${key}-${count}`;
  };
};

/**
 * Every parseable question block of a document, in document order, numbered
 * from 1. Keys are de-duplicated with a `-2`, `-3`… suffix so two identical
 * prompts in one document never share an answer.
 */
export const indexQuestionBlocks = (
  blocks: ReadonlyArray<QuestionSourceBlock>,
  options?: ParseQuestionBlockOptions,
): IndexedQuestion[] => {
  const out: IndexedQuestion[] = [];
  const dedupe = questionKeyDeduper();
  for (const block of blocks) {
    if (block.type !== 'directive' || !isQuestionDirectiveKind(block.directiveKind)) continue;
    const parsed = parseQuestionBlock(block.directiveKind, block.content, options);
    if (!parsed) continue;
    const key = dedupe(parsed.key);
    out.push({
      blockId: block.id,
      number: out.length + 1,
      // The directive's opening `:::` sits on startLine; its body starts one below.
      line: block.startLine + 1 + parsed.promptLine,
      question: { ...parsed, key },
    });
  }
  return out;
};

/** Where one question block sits in a markdown document (see
 *  `findQuestionBlocks`). */
export interface QuestionBlockLocation {
  /** The block's key, de-duplicated exactly as `indexQuestionBlocks` does it
   *  (`-2`, `-3`… for repeated prompts). Address a block by this key. */
  key: string;
  directiveKind: QuestionDirectiveKind;
  /** 1-based line of the opening `:::question…`. */
  startLine: number;
  /** 1-based line of the closing `:::`, or the document's last line when the
   *  block is never closed (it then runs to the end, as it renders). */
  endLine: number;
  /** The exact source text of lines `startLine`..`endLine`, joined with `\n`
   *  (a `\r` before each newline is kept). */
  text: string;
}

/**
 * Every parseable question block of a markdown document, in document order,
 * located by line. For a server that has to find or verify a question without
 * the UI parser: the keys and block boundaries are the ones `@plannotator/ui`
 * renders, because both split the document with the same
 * `./markdown-structure` helpers (frontmatter, backtick code fences, display
 * math, directives, raw HTML blocks, link reference resolution). A
 * `:::question` inside a code fence, inside an HTML block, inside another
 * directive's body, or behind a blockquote marker is not a block.
 *
 * `frontmatter: false` matches `parseMarkdownToBlocks(markdown, { frontmatter:
 * false })`; the default strips a leading `--- … ---` block like it does.
 */
export const findQuestionBlocks = (
  markdown: string,
  options: { frontmatter?: boolean } = {},
): QuestionBlockLocation[] => {
  const dedupe = questionKeyDeduper();
  const out: QuestionBlockLocation[] = [];
  for (const directive of findDirectiveBlocks(markdown, options)) {
    if (!isQuestionDirectiveKind(directive.directiveKind)) continue;
    const parsed = parseQuestionBlock(directive.directiveKind, directive.inner);
    if (!parsed) continue;
    out.push({
      key: dedupe(parsed.key),
      directiveKind: directive.directiveKind,
      startLine: directive.startLine,
      endLine: directive.endLine,
      text: directive.text,
    });
  }
  return out;
};

/** One top-level `:::kind` directive of a markdown document (see `findDirectiveBlocks`). */
export interface DirectiveBlockLocation {
  /** The directive's kind, lower-cased (`:::Action` → `action`). */
  directiveKind: string;
  /** 1-based line of the opening `:::kind`. */
  startLine: number;
  /** 1-based line of the closing `:::`, or the document's last line when the block is never closed. */
  endLine: number;
  /** The lines between the opener and the closer, with link references resolved, joined with `\n`. */
  inner: string;
  /** The exact source text of lines `startLine`..`endLine`, joined with `\n`. */
  text: string;
}

/**
 * Every top-level directive of a markdown document, of any kind, in document
 * order, found exactly as `findQuestionBlocks` finds question blocks (the
 * block splitter's code fences, display math, directives, raw HTML blocks and
 * comments over several lines hide a `:::` opener). For a host with
 * directives of its own (the Plannotator Inbox's `:::action`): it adds no
 * grammar to plan review.
 */
export const findDirectiveBlocks = (
  markdown: string,
  options: { frontmatter?: boolean } = {},
): DirectiveBlockLocation[] => {
  const out: DirectiveBlockLocation[] = [];
  walkTopLevelLines(markdown, options, { directive: (block) => out.push(block) });
  return out;
};

/**
 * Every top-level line of a markdown document that the block splitter reads
 * as an ordinary line: not inside a code fence, display math, a directive's
 * body, a raw HTML block or a comment over several lines, and not a
 * directive's opener (the walk `findDirectiveBlocks` makes, so the two cannot
 * differ). `lineNumber` is the line's 1-based line in `markdown`. For a host
 * that checks lines the parser leaves as text (the Plannotator Inbox's
 * `:::question {#x}` warning).
 *
 * `line` is the parser's processed text, not the source line: link
 * references are resolved, and after a display math block that closes
 * mid-line it is only the text after the close. Read the source line by
 * `lineNumber` when the exact text matters.
 *
 * @internal Not part of the published grammar; it may change with the walk.
 */
export const forEachTopLevelLine = (
  markdown: string,
  options: { frontmatter?: boolean } = {},
  visit: (line: string, lineNumber: number) => void,
): void => {
  walkTopLevelLines(markdown, options, { line: visit });
};

/** The block splitter's top-level walk: directives to `directive`, every other line it reads as one line to `line`. */
function walkTopLevelLines(
  markdown: string,
  options: { frontmatter?: boolean },
  on: { directive?: (block: DirectiveBlockLocation) => void; line?: (line: string, lineNumber: number) => void },
): void {
  if (typeof markdown !== 'string') return;
  const { content, contentStartLine } = options.frontmatter === false
    ? { content: markdown, contentStartLine: 1 }
    : splitFrontmatter(markdown);
  const source = markdown.split('\n');
  const lines = resolveReferenceLinks(content).split('\n');
  const closeCache = new Map<string, TagCloseIndex>();

  // The block splitter's multi-line constructs, in its order. Every other
  // construct it knows (headings, rules, list items, quotes, tables,
  // paragraphs) is one line here and cannot hide a `:::` opener: those lines
  // start with a different character, and the splitter tests them first.
  for (let i = 0; i < lines.length; i++) {
    const commentEnd = htmlCommentEndAt(lines, i);
    if (commentEnd > i) {
      i = commentEnd;
      continue;
    }
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```')) {
      i = codeFenceCloseIndex(lines, i);
      continue;
    }
    const mathDelimiter = trimmed.startsWith('$$') ? '$$' : trimmed.startsWith('\\[') ? '\\[' : null;
    const math = mathDelimiter ? scanDisplayMath(lines, i, mathDelimiter) : null;
    if (math) {
      i = math.closeLine;
      // Text after the close is read again as its own line, as the splitter does.
      if (math.remainder) {
        lines[i] = math.remainder;
        i--;
      }
      continue;
    }
    const directiveOpen = trimmed.match(DIRECTIVE_OPEN_RE);
    if (directiveOpen) {
      const close = directiveCloseIndex(lines, i);
      const startLine = i + contentStartLine;
      const endLine = Math.min(close, lines.length - 1) + contentStartLine;
      on.directive?.({
        directiveKind: directiveOpen[1].toLowerCase(),
        startLine,
        endLine,
        inner: lines.slice(i + 1, close).join('\n'),
        text: source.slice(startLine - 1, endLine).join('\n'),
      });
      i = close;
      continue;
    }
    const htmlEnd = htmlBlockEndAt(lines, i, closeCache);
    if (htmlEnd !== -1) {
      i = htmlEnd;
      continue;
    }
    on.line?.(lines[i], i + contentStartLine);
  }
}

// ─────────────────────────────── Answers ───────────────────────────────

/** One answer to one question. Stored as `Annotation.questionAnswer`. */
export interface QuestionAnswer {
  v: 1;
  key: string;
  kind: QuestionKind;
  /** The prompt, so the export and archive need no re-parse. */
  prompt: string;
  /** Picked choice LABELS (never ids). */
  selected: string[];
  /** "Other…" text on a choice question. */
  other?: string;
  /** Free-text answer. */
  text?: string;
  note?: string;
  skipped?: boolean;
  /**
   * With `skipped`: the Plannotator Inbox skipped it with a Send, because the
   * person pressed "Skip them" there (not Skip on the card). Printed as
   * "Skipped by the person". Read only with `skipped: true`.
   */
  by_reply?: boolean;
  /** Document line of the prompt when answered. */
  sourceLine?: number;
  /** Files the person put in the answer (a picture pasted into Other or a note); the host gives each `path`. */
  images?: QuestionAnswerFile[];
  /**
   * A window's own mark, never stored: what of the stored answer it could not read. Such a field draws as absent, and a
   * save keeps what is stored there (`answerKeeps`).
   */
  unread?: readonly (QuestionAnswerField | 'revision')[];
}

/** What of a stored answer a save can leave as it is. */
export type QuestionAnswerField = 'kind' | 'prompt' | 'selected' | 'other' | 'text' | 'note' | 'images' | 'skipped';
export const QUESTION_ANSWER_FIELDS: readonly QuestionAnswerField[] = ['kind', 'prompt', 'selected', 'other', 'text', 'note', 'images', 'skipped'];

/** A file in an answer, as a comment's `images` entry: `kind: 'file'` for one that is not a picture. */
export interface QuestionAnswerFile {
  path: string;
  name: string;
  kind?: 'file';
}

const isAnswerFile = (value: unknown): value is QuestionAnswerFile => {
  if (!value || typeof value !== 'object') return false;
  const f = value as Record<string, unknown>;
  return typeof f.path === 'string' && f.path !== '' && typeof f.name === 'string' && (f.kind === undefined || f.kind === 'file');
};

/** The lines naming files beside a comment or an answer: `**Attached images:**` then `- [name] \`path\``, files under `**Attached files:**`. */
export const attachedFileLines = (list: readonly QuestionAnswerFile[] | undefined): string => {
  const pictures = (list ?? []).filter((f) => f.kind !== 'file');
  const files = (list ?? []).filter((f) => f.kind === 'file');
  let out = '';
  if (pictures.length > 0) out += `**Attached images:**\n${pictures.map((f) => `- [${f.name}] \`${f.path}\`\n`).join('')}`;
  if (files.length > 0) out += `**Attached files:**\n${files.map((f) => `- [${f.name}] \`${f.path}\`\n`).join('')}`;
  return out;
};

const cap = (value: string, max: number): string => (value.length > max ? value.slice(0, max) : value);

/**
 * An answer's copy of its question's prompt, cut at `MAX_QUESTION_PROMPT_CHARS`
 * between characters (never inside an emoji). The Plannotator Inbox compares
 * a posted answer's prompt with its question's through this same cut.
 */
export function capQuestionPrompt(prompt: string): string {
  return sliceText(prompt, MAX_QUESTION_PROMPT_CHARS);
}

/**
 * Fail-closed validator: returns a normalized copy holding only the known
 * fields (the prompt copy cut to its cap, empty optionals dropped), or null
 * for anything malformed. Every reader of `questionAnswer` goes through it,
 * so a row from an older or foreign writer can never throw in a renderer.
 */
export const parseQuestionAnswer = (value: unknown): QuestionAnswer | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.v !== 1) return null;
  if (typeof v.key !== 'string' || !QUESTION_KEY_RE.test(v.key)) return null;
  if (v.kind !== 'single' && v.kind !== 'multi' && v.kind !== 'text') return null;
  if (typeof v.prompt !== 'string') return null;
  if (!Array.isArray(v.selected) || !v.selected.every((s) => typeof s === 'string')) return null;
  for (const field of ['other', 'text', 'note'] as const) {
    if (v[field] !== undefined && typeof v[field] !== 'string') return null;
  }
  if (v.skipped !== undefined && typeof v.skipped !== 'boolean') return null;
  if (v.by_reply !== undefined && typeof v.by_reply !== 'boolean') return null;
  if (v.sourceLine !== undefined && !(Number.isInteger(v.sourceLine) && (v.sourceLine as number) > 0)) return null;
  // Absent (or malformed: ignored, never the whole answer) is not the same as `[]`: a host keeps what it stored for an
  // answer without the field (a window that does not know it), and `[]` takes the last file out.
  const images = Array.isArray(v.images) && v.images.every(isAnswerFile)
    ? v.images.map((f) => ({ path: f.path, name: f.name, ...(f.kind ? { kind: f.kind } : {}) }))
    : undefined;

  const selected = [...new Set((v.selected as string[])
    .map((s) => s.trim())
    .filter(Boolean))];
  // The person's own words are kept whole: never cut without a word.
  const other = typeof v.other === 'string' ? v.other : '';
  const text = typeof v.text === 'string' ? v.text : '';
  const note = typeof v.note === 'string' ? v.note : '';
  return {
    v: 1,
    key: v.key,
    kind: v.kind,
    prompt: capQuestionPrompt(v.prompt),
    selected,
    ...(other.trim() ? { other } : {}),
    ...(text.trim() ? { text } : {}),
    ...(note.trim() ? { note } : {}),
    ...(v.skipped === true ? { skipped: true } : {}),
    ...(v.skipped === true && v.by_reply === true ? { by_reply: true } : {}),
    ...(typeof v.sourceLine === 'number' ? { sourceLine: v.sourceLine } : {}),
    ...(images ? { images } : {}),
    ...(Array.isArray(v.unread) && v.unread.length > 0 ? { unread: v.unread as QuestionAnswer['unread'] } : {}),
  };
};

/**
 * The answer with each picked label read against the question's current
 * choices: a label that names a choice by one of its `aliases` (a label an
 * older version gave it) becomes that choice's label, so an answer saved
 * before the label changed still shows its pick. An exact name is tried
 * before a normalized one (case, emphasis, punctuation), and a label that
 * names no choice, or several, is kept as it is. Returns the same object
 * when nothing maps.
 */
export const canonicalQuestionAnswer = <A extends QuestionAnswer>(
  question: Pick<ParsedQuestion, 'choices'>,
  answer: A,
): A => {
  if (answer.selected.length === 0) return answer;
  const labels = new Set(question.choices.map((c) => c.label));
  if (answer.selected.every((stored) => labels.has(stored))) return answer;
  // The one choice a stored label names, or -1 when none or several do: an
  // ambiguous label (two bullets that shared a first line, or names that only
  // differ in case or emphasis) stays as stored rather than picking one.
  const only = (hits: number[]): number => (hits.length === 1 ? hits[0] : -1);
  // Through 0.28.17 an answer's labels were cut at
  // MAX_QUESTION_CHOICE_LABEL_CHARS: a stored label that is exactly a long
  // label's first 200 characters names that choice. Exact only, never
  // normalized, so a question with a long label matches nothing else looser.
  const cutLabels = question.choices.map((c) => legacyCutName(c.label));
  const cutHit = (stored: string): number =>
    only(question.choices.flatMap((_, i) => (cutLabels[i] === stored ? [i] : [])));
  const hasAliases = question.choices.some((c) => c.aliases?.length);
  // Answers were capped on validation, so a long alias is matched cut too.
  const names = question.choices.map((c) =>
    (c.aliases ?? []).flatMap((alias) => {
      const cut = legacyCutName(alias);
      return cut === null ? [alias] : [alias, cut];
    }));
  const exactHit = (stored: string): number =>
    only(question.choices.flatMap((_, i) => (names[i].includes(stored) ? [i] : [])));
  const normalizedHit = (stored: string): number => {
    const target = normalizeQuestionText(stored);
    if (!target) return -1;
    return only(question.choices.flatMap((c, i) =>
      normalizeQuestionText(c.label) === target || names[i].some((n) => normalizeQuestionText(n) === target) ? [i] : []));
  };
  let changed = false;
  const selected = answer.selected.map((stored) => {
    if (labels.has(stored)) return stored;
    let hit = hasAliases ? exactHit(stored) : -1;
    if (hit === -1) hit = cutHit(stored);
    if (hit === -1 && hasAliases) hit = normalizedHit(stored);
    if (hit === -1) return stored;
    changed = true;
    return question.choices[hit].label;
  });
  return changed ? { ...answer, selected: [...new Set(selected)] } : answer;
};

/** A name as a build through 0.28.17 stored it in an answer when it was
 *  longer than MAX_QUESTION_CHOICE_LABEL_CHARS (cut to that length), else
 *  null (such a name was stored whole). */
const legacyCutName = (name: string): string | null => {
  const trimmed = name.trim();
  return trimmed.length > MAX_QUESTION_CHOICE_LABEL_CHARS ? cap(trimmed, MAX_QUESTION_CHOICE_LABEL_CHARS) : null;
};

/** Whether the export needs a question's choices to print an answer's
 *  current label: a choice has older names, or a label long enough that an
 *  older build stored it cut. */
export const questionChoicesNeedCanonicalLabels = (choices: ReadonlyArray<Pick<QuestionChoice, 'label' | 'aliases'>>): boolean =>
  choices.some((c) => (c.aliases?.length ?? 0) > 0 || legacyCutName(c.label) !== null);

/** A choice was picked, "Other…" was filled, or free text was written. */
export const isQuestionAnswered = (answer: QuestionAnswer): boolean =>
  answer.selected.length > 0 || !!answer.other?.trim() || !!answer.text?.trim();

/**
 * The unread fields a save of this answer leaves as stored: all but those the person has written since. A choice, Other
 * or words write the whole pick (where several choices may be picked, each writes only itself), a skip everything but the
 * note; files are added to the stored ones.
 */
export const answerKeeps = (answer: QuestionAnswer): QuestionAnswerField[] => {
  if (!answer.unread) return [];
  const { unread, skipped } = answer;
  const one = answer.kind !== 'multi' && !unread.includes('kind');
  const picked = answer.selected.length > 0;
  const other = !!answer.other?.trim();
  const words = !!answer.text?.trim();
  const written: Record<QuestionAnswerField, boolean> = {
    kind: false,
    prompt: false,
    selected: picked || !!skipped || (one && (other || words)),
    other: other || !!skipped || (one && picked),
    text: words || !!skipped,
    note: !!answer.note?.trim(),
    images: !!skipped,
    skipped: !!skipped || picked || other || words,
  };
  return QUESTION_ANSWER_FIELDS.filter((field) => unread.includes(field) && !written[field]);
};

/** An answer a press on a choice made: what is ticked is said, even when that is nothing. */
export const pressedAnswer = (answer: QuestionAnswer): QuestionAnswer => {
  if (!answer.unread?.includes('selected')) return answer;
  const { unread, ...rest } = answer;
  const left = unread.filter((field) => field !== 'selected');
  return left.length > 0 ? { ...rest, unread: left } : rest;
};

/** The answer with what the person has written no longer unread: taken away again, it is gone. */
export const settleUnread = (answer: QuestionAnswer): QuestionAnswer => {
  if (!answer.unread) return answer;
  const { unread, ...rest } = answer;
  const left = [...answerKeeps(answer), ...(unread.includes('revision') ? (['revision'] as const) : [])];
  return left.length > 0 ? { ...rest, unread: left } : rest;
};

/** Nothing worth keeping: not answered, not skipped, no note. The host
 *  removes the answer's annotation when an edit makes it empty. */
export const isQuestionAnswerEmpty = (answer: QuestionAnswer): boolean =>
  !isQuestionAnswered(answer) && !answer.skipped && !answer.note?.trim() && !answer.images?.length && answerKeeps(answer).length === 0;

/** How a question reads to the reviewer: `answered` (a pick, Other or free
 *  text), `skipped`, `settled` (the agent marked a choice `[x]` and the
 *  reviewer has not picked, filled Other or skipped; a note alone keeps it
 *  settled), or `open`. The card, the panel and the progress chip all use
 *  this one rule. */
export type QuestionStatus = 'open' | 'answered' | 'skipped' | 'settled';

export const questionStatus = (
  question: Pick<ParsedQuestion, 'choices'>,
  answer?: QuestionAnswer | null,
): QuestionStatus => {
  if (answer && isQuestionAnswered(answer)) return 'answered';
  if (answer?.skipped) return 'skipped';
  if (question.choices.some((c) => c.settled)) return 'settled';
  return 'open';
};

/** An empty answer for a question, ready to edit. */
export const emptyQuestionAnswer = (indexed: Pick<IndexedQuestion, 'line' | 'question'>): QuestionAnswer => ({
  v: 1,
  key: indexed.question.key,
  kind: indexed.question.kind,
  prompt: capQuestionPrompt(indexed.question.prompt),
  selected: [],
  sourceLine: indexed.line,
});

/** The answer a question's recommendation stands for: the recommended
 *  choices, or the suggested text (as the free-text answer on a text
 *  question, as "Other…" on a choice question). Null without one. */
export const recommendedQuestionAnswer = (
  indexed: Pick<IndexedQuestion, 'line' | 'question'>,
  base?: QuestionAnswer,
): QuestionAnswer | null => {
  const { question } = indexed;
  const start = base ?? emptyQuestionAnswer(indexed);
  const labels = question.choices.filter((c) => c.recommended).map((c) => c.label);
  const { skipped: _skipped, other: _other, text: _text, ...rest } = start;
  if (labels.length > 0) return { ...rest, selected: labels };
  if (!question.suggestedText) return null;
  return question.kind === 'text'
    ? { ...rest, selected: [], text: question.suggestedText }
    : { ...rest, selected: [], other: question.suggestedText };
};

/** What `isRecommendedQuestionAnswer` may also read, for answers saved
 *  against an older reading of the same block. */
export interface RecommendedAnswerContext {
  /** The recommendation as written (`ParsedQuestion.recommendation`). An
   *  answer that put exactly these words in Other is the recommended one:
   *  a card through 0.28.26 that read a recommendation naming the start of
   *  a choice as a suggestion filled it into Other. */
  recommendation?: string;
  /** Every choice label. With no recommended label, a `suggestedText` that
   *  names the start of one of them (`recommendationHeadChoice`) stands for
   *  that choice: an Inbox record stored through 0.28.26 kept the suggestion
   *  and no recommended choice. */
  choiceLabels?: readonly string[];
  /** Each choice's other names, parallel to `choiceLabels` (`QuestionChoice.aliases`),
   *  read with the label as `matchRecommendation` reads them. */
  choiceAliases?: ReadonlyArray<readonly string[] | undefined>;
}

/** Whether an answer is exactly what the question recommended. */
export const isRecommendedQuestionAnswer = (
  answer: QuestionAnswer,
  recommendedLabels: readonly string[],
  suggestedText?: string,
  context: RecommendedAnswerContext = {},
): boolean => {
  if (answer.kind === 'text') {
    return !!suggestedText && !!answer.text && answer.text.trim() === suggestedText.trim();
  }
  const sameSet = (labels: readonly string[]): boolean => {
    if (answer.other?.trim()) return false;
    // Picks that are all exact choice labels compare exactly: "ship it." is not "Ship it" when both are choices.
    const exact = new Set(labels);
    const known = new Set(context.choiceLabels ?? labels);
    if (answer.selected.every((l) => known.has(l))) return answer.selected.length === exact.size && answer.selected.every((l) => exact.has(l));
    const want = new Set(labels.map(normalizeQuestionText));
    const got = new Set(answer.selected.map(normalizeQuestionText));
    return want.size === got.size && [...want].every((l) => got.has(l));
  };
  const otherIs = (text: string | undefined): boolean =>
    !!text && answer.selected.length === 0 && !!answer.other?.trim()
    && normalizeQuestionText(answer.other) === normalizeQuestionText(text);
  if (recommendedLabels.length > 0) return sameSet(recommendedLabels) || otherIs(context.recommendation);
  if (otherIs(suggestedText)) return true;
  if (suggestedText && context.choiceLabels) {
    const names = context.choiceLabels.map((label, i) => [label, ...(context.choiceAliases?.[i] ?? [])]);
    const head = recommendationHeadChoice(suggestedText, names);
    if (head !== -1) return sameSet([context.choiceLabels[head]]);
  }
  return false;
};

const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

/**
 * The answer as one line, for `Annotation.text`, so a consumer that does not
 * know `questionAnswer` still reads it: `Answer: Local only — note: …`,
 * `Skipped`, `Note: …`.
 */
export const formatQuestionAnswerText = (answer: QuestionAnswer): string => {
  const parts: string[] = [];
  if (answer.selected.length) parts.push(answer.selected.map(oneLine).join('; '));
  if (answer.other?.trim()) parts.push(`Other: ${oneLine(answer.other)}`);
  if (answer.text?.trim()) parts.push(oneLine(answer.text));
  let out = parts.length ? `Answer: ${parts.join('; ')}` : answer.skipped ? 'Skipped' : '';
  if (answer.note?.trim()) out = out ? `${out} — note: ${oneLine(answer.note)}` : `Note: ${oneLine(answer.note)}`;
  return out || 'No answer';
};

/**
 * The body lines of one answer in the export (no heading):
 * `Answer: X (your recommendation)`, a bulleted list for several picks, a
 * blockquote for free text, `Skipped`, then `Note: …`.
 */
export const formatQuestionAnswerLines = (
  answer: QuestionAnswer,
  opts: { recommended?: boolean; settledLabels?: readonly string[] } = {},
): string => {
  const rec = opts.recommended ? ' (your recommendation)' : '';
  let out = '';
  // A settled question the reviewer only added a note to: the settled
  // choice stands as the answer, printed with the note.
  const settled = opts.settledLabels ?? [];
  if (settled.length > 0 && !isQuestionAnswered(answer) && !answer.skipped) {
    const labels = settled.map(oneLine);
    out += labels.length > 1
      ? `Answer (already settled in the document):\n${labels.map((l) => `- ${l}\n`).join('')}`
      : `Answer: ${labels[0]} (already settled in the document)\n`;
  }
  const picks = [...answer.selected.map(oneLine)];
  // A multi-line Other answer keeps its line breaks, quoted under `Other:`
  // the way a multi-line note is quoted under `Note:` (indented under its
  // bullet when there are several picks); a one-line one stays on its line.
  const other = answer.other?.trim() ?? '';
  const otherLines = /\r?\n/.test(other) ? other.split(/\r?\n/) : null;
  if (other) picks.push(otherLines ? 'Other:' : `Other: ${oneLine(other)}`);
  const quoted = (indent: string) => (otherLines ?? []).map((line) => `${indent}> ${line}\n`).join('');
  if (answer.text?.trim()) {
    out += `Answer${rec}:\n> ${answer.text.trim().replace(/\r?\n/g, '\n> ')}\n`;
  } else if (picks.length > 1) {
    out += `Answer${rec}:\n${picks.map((p) => `- ${p}\n`).join('')}${quoted('  ')}`;
  } else if (picks.length === 1 && otherLines) {
    out += `Answer${rec}: ${picks[0]}\n${quoted('')}`;
  } else if (picks.length === 1) {
    out += `Answer: ${picks[0]}${rec}\n`;
  } else if (answer.skipped) {
    out += answer.by_reply ? 'Skipped by the person\n' : 'Skipped\n';
  }
  const note = answer.note?.trim();
  if (note) {
    // A multi-line note keeps its line breaks, as a blockquote like free
    // text; a one-line note stays on the `Note:` line.
    out += /\r?\n/.test(note)
      ? `Note:\n> ${note.replace(/\r?\n/g, '\n> ')}\n`
      : `Note: ${note}\n`;
  }
  return out + attachedFileLines(answer.images);
};

/** What the export needs to know about one question of the document. */
export interface QuestionExportItem {
  key: string;
  number: number;
  prompt: string;
  line?: number;
  recommendedLabels: string[];
  suggestedText?: string;
  /** The recommendation as written, and every choice label: see
   *  `RecommendedAnswerContext`. Absent reads as unknown. */
  recommendation?: string;
  choiceLabels?: string[];
  choiceAliases?: (string[] | undefined)[];
  /** The agent marked a choice `[x]`: decided, not waiting on the reviewer. */
  settled: boolean;
  /** The `[x]` choice labels. Absent reads as none. */
  settledLabels?: string[];
  /** The question's choices, so an answer that quotes an older label is
   *  printed with the current one (`canonicalQuestionAnswer`). Absent: the
   *  answer's labels are printed as stored. */
  choices?: Pick<QuestionChoice, 'label' | 'aliases'>[];
}

export const questionExportItems = (indexed: ReadonlyArray<IndexedQuestion>): QuestionExportItem[] =>
  indexed.map(({ number, line, question }) => ({
    key: question.key,
    number,
    prompt: question.prompt,
    line,
    recommendedLabels: question.choices.filter((c) => c.recommended).map((c) => c.label),
    ...(question.suggestedText ? { suggestedText: question.suggestedText } : {}),
    ...(question.recommendation ? { recommendation: question.recommendation } : {}),
    choiceLabels: question.choices.map((c) => c.label),
    choiceAliases: question.choices.map((c) => c.aliases),
    settled: question.choices.some((c) => c.settled),
    settledLabels: question.choices.filter((c) => c.settled).map((c) => c.label),
    ...(questionChoicesNeedCanonicalLabels(question.choices) ? { choices: question.choices.map(({ label, aliases }) => ({ label, ...(aliases ? { aliases } : {}) })) } : {}),
  }));

export const QUESTION_ANSWERS_HEADING = 'Answers to your questions';

/**
 * The "Answers to your questions" export section. Empty string when there is
 * no answer, note or skip to report (the export then carries no section).
 *
 * `Q<n>` is the document order of every question block, so numbers match the
 * "Question N of M" eyebrows. Questions the agent already settled with `[x]`
 * and the reviewer left alone are neither counted nor listed as unanswered;
 * one the reviewer only added a note to counts as answered by its settled
 * choice, which is printed with the note.
 * An answer whose question is no longer in the document is still reported.
 */
export const formatQuestionAnswersSection = (
  questions: ReadonlyArray<QuestionExportItem>,
  answers: ReadonlyArray<QuestionAnswer>,
  opts: { headingLevel?: 2 | 3 } = {},
): string => {
  const choicesByKey = new Map(questions.map((q) => [q.key, q.choices]));
  const reported = answers
    .filter((a) => !isQuestionAnswerEmpty(a))
    .map((a) => {
      const choices = choicesByKey.get(a.key);
      return choices ? canonicalQuestionAnswer({ choices: choices as QuestionChoice[] }, a) : a;
    });
  if (reported.length === 0) return '';
  const h = '#'.repeat(opts.headingLevel ?? 2);
  const sub = `${h}#`;
  const byKey = new Map<string, QuestionAnswer>();
  for (const a of reported) if (!byKey.has(a.key)) byKey.set(a.key, a);

  const open = questions.filter((q) => !q.settled || byKey.has(q.key));
  const settledUntouched = questions.length - open.length;
  // A settled question with only a note (no pick, Other or skip) counts as
  // answered: the settled choice stands.
  const settledStands = (q: QuestionExportItem, a: QuestionAnswer): boolean =>
    q.settled && !isQuestionAnswered(a) && !a.skipped;
  const answered = open.filter((q) => {
    const a = byKey.get(q.key);
    return a ? isQuestionAnswered(a) || settledStands(q, a) : false;
  }).length;

  let out = `${h} ${QUESTION_ANSWERS_HEADING}\n\n`;
  out += `${answered} of ${open.length} question${open.length === 1 ? '' : 's'} answered.`;
  if (settledUntouched > 0) {
    out += ` ${settledUntouched} already settled in the document ${settledUntouched === 1 ? 'was' : 'were'} left as is.`;
  }
  out += '\n\n';

  const unanswered: QuestionExportItem[] = [];
  const matched = new Set<string>();
  for (const q of open) {
    const a = byKey.get(q.key);
    if (!a) {
      unanswered.push(q);
      continue;
    }
    matched.add(q.key);
    const where = q.line ? ` (line ${q.line})` : '';
    out += `${sub} Q${q.number}. ${oneLine(q.prompt)}${where}\n`;
    out += formatQuestionAnswerLines(a, {
      recommended: isQuestionAnswered(a) && isRecommendedQuestionAnswer(a, q.recommendedLabels, q.suggestedText, {
        recommendation: q.recommendation,
        choiceLabels: q.choiceLabels,
        choiceAliases: q.choiceAliases,
      }),
      ...(settledStands(q, a) ? { settledLabels: q.settledLabels ?? [] } : {}),
    });
    out += '\n';
  }
  for (const a of byKey.values()) {
    if (matched.has(a.key)) continue;
    out += `${sub} ${oneLine(a.prompt)} (this question is no longer in the document)\n`;
    out += formatQuestionAnswerLines(a);
    out += '\n';
  }
  if (unanswered.length > 0) {
    out += `${sub} Unanswered\n`;
    for (const q of unanswered) out += `- Q${q.number}. ${oneLine(q.prompt)}${q.line ? ` (line ${q.line})` : ''}\n`;
    out += '\n';
  }
  return out;
};

// ───────────────────────── Annotation record ─────────────────────────

export const QUESTION_ANSWER_ANNOTATION_PREFIX = 'ann-question-';

export const questionAnswerAnnotationId = (key: string): string => `${QUESTION_ANSWER_ANNOTATION_PREFIX}${key}`;

/** The annotation that carries an answer, structurally (`type` is the
 *  literal `'COMMENT'`, which a host maps onto its own annotation type). */
export interface QuestionAnswerAnnotationRecord {
  id: string;
  blockId: string;
  startOffset: 0;
  endOffset: 0;
  type: 'COMMENT';
  text: string;
  originalText: string;
  createdA: number;
  questionAnswer: QuestionAnswer;
}

/** Build the annotation for an answer: id `ann-question-<key>`, the block's
 *  id, the prompt as the quote and the one-line answer as the text. Pass the
 *  existing row's `createdA` when updating so ordering stays put. */
export const buildQuestionAnswerAnnotation = (
  blockId: string,
  answer: QuestionAnswer,
  createdA: number = Date.now(),
): QuestionAnswerAnnotationRecord => ({
  id: questionAnswerAnnotationId(answer.key),
  blockId,
  startOffset: 0,
  endOffset: 0,
  type: 'COMMENT',
  text: formatQuestionAnswerText(answer),
  originalText: answer.prompt,
  createdA,
  questionAnswer: answer,
});

// ───────────────────────── Authoring guide ─────────────────────────

/**
 * The syntax reference as one string, for a host's agent prompts. Plannotator
 * writes its own skill text from this same source. The "In the Inbox: Asking about a screen" line is INBOX_SCREEN_RULE
 * (packages/shared/inbox/connection.ts) word for word. It stands after the `- [x]` line on purpose: Claude Code may cut
 * the tool description that carries this guide at 2,048 characters, and the `body` field, never cut, opens with the rule.
 */
export const QUESTION_AUTHORING_GUIDE = `## Asking the reviewer questions

Ask what only the reviewer can decide as a question block. Answers come back at the top of their feedback ("Answers to your questions", then "Unanswered").

\`\`\`markdown
:::question
Where should we keep the edit that loses a sync conflict?

When two devices edit one note offline, the later save wins and the other is lost. Local storage keeps it with no server work.

- [ ] Nowhere — silent loss, as today
- [ ] Local only, purged after 30 days — cheap
- [ ] Server-side per user — survives reinstall, needs a retention policy

Recommended: Local only, purged after 30 days
:::
\`\`\`

- \`:::question\` picks one choice, \`:::question-multi\` any number, \`:::question-text\` free text (so does a block with no choices).
- The first line is the question; the lines after it are context. Never send a bare question: the reviewer switches in cold, thinks at the level of the product, and does not know what you know.
  - Say what the choice affects, what you know or tried, and why you recommend it, so they can decide without opening anything else.
  - Be terse: one to three short sentences, plain words, no jargon or internal names.
  - Add a screenshot (\`![alt](path)\`) for anything visual.
  - Link a file that shows it better (a plan, a mock): \`[the mock](mock.html)\`. In the Inbox, attach it too; the link opens it beside the thread.
- Choices: \`- [ ] label\`, optionally \`- [ ] label — why\`, in natural order. The reviewer can also answer "Other", add a note, or skip.
- \`Recommended: <label>\` marks yours (\`A, B and C\` on \`:::question-multi\`); other text is one more answer, tagged Recommended. Never move yours first.
- Ask only what you cannot decide alone, about 8 a round. Do not ask rhetorical questions or questions the codebase answers.
- \`- [x]\` marks a settled choice. On resubmit, check the chosen answer, or drop the block and state the decision in prose.
- Leave blank lines between the parts so the block reads well on GitHub.
- Each answer comes back under its question (\`### Q2. <question> (line N)\`) as \`Answer: <choice>\`, marked \`(your recommendation)\` when the reviewer took yours, or as \`Other: …\`, free text in a quote, or \`Skipped\`, plus any \`Note:\`. A question you marked \`- [x]\` is settled and only comes back if the reviewer changed it or added a note.
- In the Inbox: Asking about a screen? Put its pictures inside \`:::question\`: each look to pick is a picture choice, \`- [ ] A · Label — ![Label](path) what changes\`, with today's screen at most once, as its own choice when keeping it is an option, else as \`Shows: ![Today](path)\`. Only one small change asked yes or no uses \`Where:\` in words with \`Before: ![Old](path)\` and \`After: ![New](path)\` per changed place, never above several choices.
- In the Inbox, withdraw your own questions that are still open (read_thread state \`open\`) as the thread moves on: when a newer message replaces them, makes them moot or follows up on them, name them in \`supersedes\` (or a \`Replaces:\` line) so they stop keeping the thread at the top of the person's list. One the person has picked on is refused: reply instead, or use the \`@<n>\` id the refusal gives when your work changed the question.
`;
