/**
 * A question card's Goal line and its assumptions (the `Goal:` and `Assumes:` contract lines).
 *
 * - The line under the prompt: "Goal: <text>" when the block has `Goal:`; otherwise, only where the host says what
 *   the person asked (the Inbox thread and decision mode, through `QuestionAskedContext`, when the thread's first
 *   message is the person's), "You asked: “<their words>”", and only on a question that is not small
 *   (`questionIsWeighty`). A small question draws nothing from here.
 * - Under Why: "Assumes:", then each assumption on its own line with a quiet "Not true?" control. Pressing it adds the
 *   line "Not true: <assumption>" to the question's note (the note is what the agent gets back, so the person sees
 *   what will be sent); pressing again takes exactly that line out. The note is the only record: a line deleted by
 *   hand un-presses the control. A read-only card (answered, closed, replaced) shows the assumptions as text, with
 *   the ones its sent note marks.
 */
import React, { createContext, useContext, useId } from 'react';
import type { ParsedQuestion } from '@plannotator/core/question-block';

/**
 * The person's own first message of the thread the card sits in, as words (the card cuts it to one line). Null, the
 * default, where there is none: plan review, annotate, a thread an agent started.
 */
export const QuestionAskedContext = createContext<string | null>(null);

/** About how many characters of the person's first message "You asked" shows. */
export const YOU_ASKED_CHARS = 140;

/** The person's words as one line, cut on a word near `max` with an ellipsis. */
export function youAskedLine(words: string, max = YOU_ASKED_CHARS): string {
  const flat = words.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`;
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

/** The note with this assumption's line added (on its own line after the person's words) or, when it is there, taken out. */
export function toggleNotTrue(note: string, assumption: string): string {
  const line = notTrueLine(assumption);
  const lines = note.split('\n');
  if (lines.some((l) => l.trim() === line)) return lines.filter((l) => l.trim() !== line).join('\n');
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
    <div className="annotation-exclude mt-1.5 text-[12.5px] leading-[1.45]" data-pinpoint-ignore="" data-question-part="assumes">
      <span id={labelId} className="font-semibold text-foreground/85">
        Assumes:
      </span>
      <ul className="m-0 mt-0.5 list-none p-0" aria-labelledby={labelId}>
        {items.map((assumption, i) => {
          const marked = isMarkedNotTrue(note, assumption);
          const textId = `${labelId}-${i}`;
          return (
            <li
              key={`${i}:${assumption}`}
              className="flex min-h-[22px] flex-wrap items-baseline gap-x-2 pointer-coarse:items-center"
              data-question-assumption=""
              data-not-true={marked ? '' : undefined}
            >
              <span className="select-none text-muted-foreground/70" aria-hidden="true">
                ·
              </span>
              <span id={textId} className={marked ? 'min-w-0 text-foreground line-through decoration-destructive/60' : 'min-w-0 text-muted-foreground'}>
                {inline(assumption)}
              </span>
              {readOnly ? (
                marked && <span className="font-medium text-destructive" data-question-not-true-sent="">Not true</span>
              ) : (
                <button
                  type="button"
                  aria-pressed={marked}
                  aria-describedby={textId}
                  onClick={() => onToggle(toggleNotTrue(note, assumption), !marked)}
                  className={
                    'cursor-pointer rounded-[5px] border-0 bg-transparent px-1 py-0 text-[12px] hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11 pointer-coarse:px-2 ' +
                    (marked ? 'font-medium text-destructive' : 'text-muted-foreground/80')
                  }
                  data-question-not-true=""
                >
                  {marked ? 'Not true' : 'Not true?'}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
