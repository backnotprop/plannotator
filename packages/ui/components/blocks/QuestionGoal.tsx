/**
 * A question card's Goal line and its assumptions (the `Goal:` and `Assumes:` contract lines).
 *
 * - The line under the prompt: "Goal: <text>" when the block has `Goal:`; otherwise, only where the host says what
 *   the person asked (the Inbox thread and decision mode, through `QuestionAskedContext`, when the thread's first
 *   message is the person's), "You asked: “<their words>”", and only on a question that is not small
 *   (`questionIsWeighty`). A small question draws nothing from here. The question card no longer draws "You asked"
 *   (the owner, 2026-12-09: only a Goal the agent wrote gets a row, `QuestionGroups.tsx`); the hosts still provide
 *   `QuestionAskedContext`.
 * - Under Why: "Assumes:", then each assumption on its own line with a quiet "Not true?" control. Pressing it adds the
 *   line "Not true: <assumption>" to the question's note (the note is what the agent gets back, so the person sees
 *   what will be sent); pressing again takes exactly that line out. The note is the only record: a line deleted by
 *   hand un-presses the control. A read-only card (answered, closed, replaced) shows the assumptions as text, with
 *   the ones its sent note marks.
 */
import React, { createContext, useContext, useId } from 'react';
import type { ParsedQuestion } from '@plannotator/core/question-block';
import { QuestionIcon } from './questionIcons';

/**
 * The person's own first message of the thread the card sits in, as words (the card cuts it to one line). Null, the
 * default, where there is none: plan review, annotate, a thread an agent started.
 */
export const QuestionAskedContext = createContext<string | null>(null);

/** About how many characters of the person's first message "You asked" shows. */
export const YOU_ASKED_CHARS = 140;

let graphemeSegmenter: Intl.Segmenter | null | undefined;
/** The characters a person sees (graphemes; code points without Intl.Segmenter): a cut never splits an emoji. */
function charactersOf(text: string): string[] {
  if (graphemeSegmenter === undefined) graphemeSegmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  return graphemeSegmenter ? Array.from(graphemeSegmenter.segment(text), (s) => s.segment) : Array.from(text);
}

// A link's or picture's destination, one level of balanced parentheses (as core's inline-markdown reads it).
const DEST = String.raw`\((?:[^()\n]|\([^()\n]*\))*\)`;
const IMAGE_RE = new RegExp(String.raw`!\[([^\]\n]*)\](?:${DEST}|\[[^\]\n]*\])`, 'g');
const LINK_RE = new RegExp(String.raw`\[([^\]\n]*)\](?:${DEST}|\[[^\]\n]*\])`, 'g');
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
// An alt text that is a file's name or path, not words: never shown.
const PATHLIKE_RE = /[\\/]|\.(?:png|jpe?g|gif|webp|svg|avif|heic|bmp|tiff?)$/i;

/**
 * Markdown as the plain words a person reads: a fenced block dropped, a picture as its alt text (dropped when it has
 * none or the alt is a file's name), a link as its text, headings, list, task and quote markers, tags, emphasis and
 * code marks taken out, whitespace made one space. Never a picture's path.
 */
export function plainWords(markdown: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const open = line.match(FENCE_RE);
    if (fence) {
      if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length && line.trim() === open[1]) fence = null;
      continue;
    }
    if (open) {
      fence = open[1]!;
      continue;
    }
    kept.push(
      line
        .replace(/^(?:\s*>)+/, '')
        .replace(/^\s*#{1,6}(?:\s+|$)/, '')
        .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, '')
        .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|?)+\s*$/, ''),
    );
  }
  const words = kept
    .join(' ')
    .replace(IMAGE_RE, (_m, alt: string) => {
      const text = alt.trim();
      return text && !PATHLIKE_RE.test(text) ? ` ${text} ` : ' ';
    })
    .replace(LINK_RE, '$1')
    .replace(/<\/?[A-Za-z][^<>]*>/g, ' ')
    .replace(/`+/g, '')
    .replace(/\*{1,3}|~~|(?<![\p{L}\p{N}])_{1,3}|_{1,3}(?![\p{L}\p{N}])/gu, '')
    .replace(/\s*\|\s*/g, ' ');
  return words.replace(/\s+/g, ' ').trim();
}

/**
 * The person's words as one line of plain words (`plainWords`), cut on a word near `max` characters with an
 * ellipsis. Null when no words are left (a message that is only a picture or code).
 */
export function youAskedLine(words: string, max = YOU_ASKED_CHARS): string | null {
  const flat = plainWords(words);
  if (!/[\p{L}\p{N}]/u.test(flat)) return null;
  const chars = charactersOf(flat);
  if (chars.length <= max) return flat;
  const cut = chars.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).join('').replace(/[\s.,;:!?-]+$/, '')}…`;
}

const STOP_LINE_RE = /^\s*(?:[*_]{1,2})?(?:stopped|holds up)(?:[*_]{1,2})?\s*:/im;
// A markdown table's rule row (`|---|---|`, `--- | ---`); a bare `---` is a thematic break, not a table.
const TABLE_RULE_RE = /^\s*\|?\s*:?-{3,}:?\s*\|[\s|:-]*$/m;

/**
 * A question that is not small: it says what is at stake (`Stakes:`, `Stopped:`, `Holds up:`, `Reversible: no`),
 * weighs its options (Pros, Cons, a scenario table, any table), shows pictures, or names its assumptions.
 * Only such a question gets the "You asked" line.
 */
export function questionIsWeighty(question: ParsedQuestion): boolean {
  return (
    !!question.stakes ||
    !!question.reversible ||
    !!question.assumes?.length ||
    !!question.shows ||
    !!question.scenarios ||
    question.choices.some((c) => !!c.image || !!c.pros?.length || !!c.cons?.length) ||
    STOP_LINE_RE.test(question.context) ||
    TABLE_RULE_RE.test(question.context)
  );
}

export function QuestionGoalLine({ question, inline }: { question: ParsedQuestion; inline: (text: string) => React.ReactNode }) {
  const youAsked = useContext(QuestionAskedContext);
  if (question.goal) {
    return (
      <p className="m-0 mt-0.5 text-[12.5px] leading-[1.45] text-muted-foreground" data-question-part="goal">
        <span className="text-foreground/75">Goal:</span> {inline(question.goal)}
      </p>
    );
  }
  const words = youAsked ? youAskedLine(youAsked) : '';
  if (!words || !questionIsWeighty(question)) return null;
  return (
    <p className="m-0 mt-0.5 truncate text-[12.5px] leading-[1.45] text-muted-foreground" data-question-part="you-asked">
      <span className="text-foreground/75">You asked:</span> &ldquo;{words}&rdquo;
    </p>
  );
}

/** The note line one assumption's "Not true?" adds. */
export const notTrueLine = (assumption: string): string => `Not true: ${assumption}`;

/** Whether the note carries this assumption's line (the control's pressed state). */
export const isMarkedNotTrue = (note: string, assumption: string): boolean => {
  const line = notTrueLine(assumption);
  return note.split('\n').some((l) => l.trim() === line);
};

/**
 * The note with this assumption's line added (on its own line after the person's words) or, when it is there, taken
 * out: one line only, the last (the one the control added), so the same words the person typed above it stay.
 */
export function toggleNotTrue(note: string, assumption: string): string {
  const line = notTrueLine(assumption);
  const lines = note.split('\n');
  let at = lines.length - 1;
  while (at >= 0 && lines[at]!.trim() !== line) at--;
  if (at !== -1) return lines.filter((_l, i) => i !== at).join('\n');
  if (!note) return line;
  return note.endsWith('\n') ? `${note}${line}` : `${note}\n${line}`;
}

export function QuestionAssumptions({
  items,
  note,
  onToggle,
  readOnly,
  inline,
}: {
  items: readonly string[];
  note: string;
  /** The note with the assumption's line toggled, and whether it was just added. */
  onToggle: (nextNote: string, added: boolean) => void;
  readOnly: boolean;
  inline: (text: string) => React.ReactNode;
}) {
  const uid = useId().replace(/:/g, '');
  const labelId = `q-assumes-${uid}`;
  return (
    <div className="annotation-exclude text-[12.5px] leading-[1.45]" data-pinpoint-ignore="" data-question-part="assumes">
      {/* Under the recommended choice each assumption carries the question-mark icon; the word is for screen readers. */}
      <span id={labelId} className="sr-only">
        Assumes:
      </span>
      <ul className="m-0 list-none p-0" aria-labelledby={labelId}>
        {items.map((assumption, i) => {
          const marked = isMarkedNotTrue(note, assumption);
          const textId = `${labelId}-${i}`;
          return (
            // Two columns, as the Why line above: the icon, then the words. "Not true?" flows after the last word, or
            // onto the next line of the words' column when it does not fit: never under the icon. On a touch screen each
            // line gets 4 px above and below (a 26 px pitch), so "Not true?"'s 24 px box stays inside its own line.
            <li
              key={`${i}:${assumption}`}
              className="grid grid-cols-[12px_minmax(0,1fr)] items-start gap-x-2 pointer-coarse:py-1"
              data-question-assumption=""
              data-not-true={marked ? '' : undefined}
            >
              <span className="inline-flex h-[18px] w-3 select-none items-center text-muted-foreground" aria-hidden="true">
                <QuestionIcon name="Question" size={12} />
              </span>
              <span className="min-w-0" data-question-assumption-words="">
                <span id={textId} className={marked ? 'text-foreground line-through decoration-destructive/60' : 'text-muted-foreground'}>
                  {inline(assumption)}
                </span>
                {readOnly ? (
                  marked && <>{' '}<span className="ml-1 whitespace-nowrap font-medium text-destructive" data-question-not-true-sent="">Not true</span></>
                ) : (
                  <>
                    {' '}
                    <button
                      type="button"
                      // One name pressed or not ("Not true?" reads "Not true" once pressed): aria-pressed says which.
                      aria-label="Not true"
                      aria-pressed={marked}
                      aria-describedby={textId}
                      onClick={() => onToggle(toggleNotTrue(note, assumption), !marked)}
                      // Underlined, as a thing to press (H1). On a touch screen the target grows to 24 px tall (WCAG
                      // 2.5.8), an invisible box centred on the words that never reaches the next line or a choice row.
                      className={
                        "relative ml-1 cursor-pointer whitespace-nowrap rounded-[3px] border-0 bg-transparent p-0 text-[12px] underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:before:absolute pointer-coarse:before:-inset-x-2 pointer-coarse:before:inset-y-[calc(50%-12px)] pointer-coarse:before:content-[''] " +
                        (marked ? 'font-medium text-destructive decoration-destructive/45' : 'text-muted-foreground decoration-muted-foreground/45')
                      }
                      data-question-not-true=""
                    >
                      {marked ? 'Not true' : 'Not true?'}
                    </button>
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
