/**
 * A question card's assumptions (the `Assumes:` contract line; the `Goal:` row is `QuestionGroups.tsx`'s).
 *
 * Under Why ("Assumes:" for screen readers): each assumption on its own line with a quiet "Not true?" control. Pressing it adds the
 * line "Not true: <assumption>" to the question's note (the note is what the agent gets back, so the person sees
 * what will be sent); pressing again takes exactly that line out. The note is the only record: a line deleted by
 * hand un-presses the control. A read-only card (answered, closed, replaced) shows the assumptions as text, with
 * the ones its sent note marks.
 */
import React, { useId } from 'react';
import { QuestionIcon } from './questionIcons';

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
  labeled,
  note,
  onToggle,
  readOnly,
  inline,
}: {
  items: readonly string[];
  labeled?: boolean;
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
      <span id={labelId} className={labeled ? 'font-medium text-foreground/90' : 'sr-only'}>
        {labeled ? <>Assumes<span className="sr-only">:</span></> : 'Assumes:'}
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
              className={labeled ? 'pointer-coarse:py-1' : 'grid grid-cols-[12px_minmax(0,1fr)] items-start gap-x-2 pointer-coarse:py-1'}
              data-question-assumption=""
              data-not-true={marked ? '' : undefined}
            >
              {!labeled && (
                <span className="inline-flex h-[18px] w-3 select-none items-center text-muted-foreground" aria-hidden="true">
                  <QuestionIcon name="Question" size={12} />
                </span>
              )}
              {/* The assumption's words set the direction (`dir="auto"`: Hebrew or Arabic from the right); the icon column does not move. */}
              <span className="min-w-0" dir="auto" data-question-assumption-words="">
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
