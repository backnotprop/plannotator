import { useEffect, useState } from 'react';
import { Icon } from '../icons';
import type { BehindAnswer } from './behindApi';
import { BehindDialog } from './BehindDialog';
import { BEHIND_WORDS } from './behindWords';

/**
 * The sidebar foot's "5 threads fallen behind" (owner-approved 2026-11-30: above the Connect agent pill), drawn only
 * while something still needs the person (`count`: nudged threads leave it). Tidy's brush stands in for a broom.
 * Pressing it opens the dialog; the dialog stays open while its rows change, and closes once none is left.
 */
export function BehindPill({ answer, onAnswer, onOpenThread }: { answer: BehindAnswer | null; onAnswer: (next: BehindAnswer) => void; onOpenThread: (thread: string) => void }) {
  const [open, setOpen] = useState(false);
  const empty = !answer || answer.rows.length === 0;
  useEffect(() => {
    if (empty) setOpen(false);
  }, [empty]);
  const count = answer?.count ?? 0;
  return (
    <>
      {count > 0 && (
        <button type="button" className="ib-cpill ib-fb-pill" aria-haspopup="dialog" onClick={() => setOpen(true)} data-fallen-behind={count}>
          <Icon name="brush" size={16} />
          <span className="ib-cpill-l">
            <span className="ib-fb-pn">{count}</span> {BEHIND_WORDS.pill(count)}
          </span>
        </button>
      )}
      {open && answer && (
        <BehindDialog
          answer={answer}
          onAnswer={onAnswer}
          onClose={() => setOpen(false)}
          onOpenThread={(thread) => {
            setOpen(false);
            onOpenThread(thread);
          }}
        />
      )}
    </>
  );
}
