import { plural } from '../format';

/**
 * What Send and Edit draft are described by in the thread's foot, hidden: the skip lives in the open questions list and a
 * phone draws no status, so these say the draft's words (a phone) and what this Send does with the unanswered questions.
 */
export function FootDescriptions({ draftId, skipId, draft, open, skipped, keepOpen }: { draftId: string; skipId: string; draft: string | null; open: number; skipped: number; keepOpen: boolean }) {
  return (
    <>
      {draft !== null && (
        <span id={draftId} hidden>
          {`Draft, ${draft}`}
        </span>
      )}
      {open > 0 && (
        <span id={skipId} hidden data-skip-note={keepOpen ? 'keep' : 'skip'}>
          {keepOpen ? `${plural(open, 'question')} ${open === 1 ? 'stays' : 'stay'} open when you send` : `${plural(skipped, 'question')} will be skipped when you send`}
        </span>
      )}
    </>
  );
}
