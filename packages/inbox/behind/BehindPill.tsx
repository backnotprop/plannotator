import { useEffect } from 'react';
import { Icon } from '../icons';
import type { BehindAnswer } from './behindApi';
import { behindDialogAnswer, openBehindDialog } from './BehindDialogHost';
import { BEHIND_WORDS } from './behindWords';

/**
 * The sidebar foot's "5 threads fallen behind" (owner-approved 2026-11-30: above the Connect agent pill), drawn only
 * while something still needs the person (`count`: nudged threads leave it). Tidy's brush stands in for a broom.
 * Pressing it opens the dialog, which the window draws outside the sidebar (BehindDialogHost); `onOpen` then closes a
 * phone's sheet. The dialog stays open while its rows change, and closes once none is left.
 */
export function BehindPill({ answer, onAnswer, onOpenThread, onOpen }: { answer: BehindAnswer | null; onAnswer: (next: BehindAnswer) => void; onOpenThread: (thread: string) => void; onOpen?: () => void }) {
  useEffect(() => {
    if (answer) behindDialogAnswer(answer);
  }, [answer]);
  const count = answer?.count ?? 0;
  if (count <= 0 || !answer) return null;
  return (
    <button
      type="button"
      className="ib-cpill ib-fb-pill"
      aria-haspopup="dialog"
      onClick={() => {
        openBehindDialog({ answer, onAnswer, onOpenThread });
        onOpen?.();
      }}
      data-fallen-behind={count}
    >
      <Icon name="brush" size={16} />
      <span className="ib-cpill-l">
        <span className="ib-fb-pn">{count}</span> {BEHIND_WORDS.pill(count)}
      </span>
    </button>
  );
}
