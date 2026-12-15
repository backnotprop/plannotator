import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { IndexedQuestion, QuestionAnswer } from '@plannotator/core/question-block';
import { sameAnswerParts, type QuestionAcceptBehavior } from '@plannotator/ui/components/blocks/QuestionBlock';

/**
 * `onReopenSkip`: a card its Skip closed (sent with no reply, so no agent was told) offers Undo in its foot, which
 * opens the question again. Focus follows the press: Skip takes the card's own controls away, so it lands on Undo, and
 * Undo's on the card's first control again.
 */
export function useAcceptedUndo(message: InboxMessageWire, readOnly: boolean, answers: ReadonlyMap<string, QuestionAnswer>, footerFor: (key: string) => string | null, onReopenSkip?: (key: string) => void) {
  const footerRef = useRef(footerFor);
  footerRef.current = footerFor;
  const reopenRef = useRef({ onReopenSkip, questions: message.questions });
  reopenRef.current = { onReopenSkip, questions: message.questions };
  /** Where focus goes once the card draws its press: the Undo of a card just skipped, or the card Undo opened again. */
  const focusNext = useRef<{ key: string; card?: HTMLElement | null } | null>(null);
  const [acceptedUndo, setAcceptedUndo] = useState<{ key: string; answer: QuestionAnswer; undo: () => void } | null>(null);
  const undoState = acceptedUndo ? message.questions?.find((q) => q.key === acceptedUndo.key)?.state : undefined;
  const undoCurrent =
    acceptedUndo !== null &&
    !readOnly &&
    (undoState === undefined || undoState === 'open' || undoState === 'picked') &&
    !!answers.get(acceptedUndo.key) &&
    sameAnswerParts(answers.get(acceptedUndo.key)!, acceptedUndo.answer);
  useEffect(() => {
    if (acceptedUndo && !undoCurrent) setAcceptedUndo(null);
  }, [acceptedUndo, undoCurrent]);
  useEffect(() => {
    const card = focusNext.current?.card;
    const control = card?.querySelector<HTMLElement>('input[data-question-control]:not(:disabled), textarea:not(:disabled)');
    if (!control) return;
    focusNext.current = null;
    control.focus({ preventScroll: true });
  });
  const renderFooter = useCallback(
    (question: IndexedQuestion) => {
      const key = question.question.key;
      const text = footerRef.current(key);
      const accepted = undoCurrent && acceptedUndo?.key === key ? acceptedUndo : null;
      const { onReopenSkip: reopen, questions } = reopenRef.current;
      const wire = questions?.find((q) => q.key === key);
      const undo = accepted
        ? () => {
            setAcceptedUndo(null);
            accepted.undo();
          }
        : reopen && wire?.state === 'sent' && wire.answer?.skipped && !wire.sent_reply_id && !wire.stopped
          ? (event: MouseEvent<HTMLButtonElement>) => {
              focusNext.current = { key, card: event.currentTarget.closest<HTMLElement>('[data-question-key]') };
              reopen(key);
            }
          : null;
      if (!text && !undo) return null;
      return (
        <span className="ib-qfoot-st">
          {text}
          {undo && (
            <button
              type="button"
              className="ib-qfoot-undo"
              onClick={undo}
              ref={(el) => {
                if (!el || accepted || focusNext.current?.key !== key || focusNext.current.card !== undefined) return;
                focusNext.current = null;
                el.focus({ preventScroll: true });
              }}
            >
              Undo
            </button>
          )}
        </span>
      );
    },
    [footerFor, acceptedUndo, undoCurrent, !!onReopenSkip, message.questions],
  );
  /** A pick on the card: its Skip (a closing one, with Undo to offer) sends focus to that Undo once it draws. */
  const notePick = (key: string, answer: QuestionAnswer | null) => {
    const wire = message.questions?.find((q) => q.key === key);
    if (onReopenSkip && answer?.skipped && !answers.get(key)?.skipped && !wire?.stopped) focusNext.current = { key };
  };
  const acceptBehavior = useMemo<QuestionAcceptBehavior>(
    () => ({
      asideWhileTyping: true,
      keepOther: true,
      onAccepted: (undo, accepted) => {
        setAcceptedUndo({ ...accepted, undo });
      },
    }),
    [],
  );
  return { renderFooter, acceptBehavior, notePick };
}
