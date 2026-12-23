import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { IndexedQuestion, QuestionAnswer } from '@plannotator/core/question-block';
import { sameAnswerParts, type QuestionAcceptBehavior } from '@plannotator/ui/components/blocks/QuestionBlock';

/** Focus follows a press only while the person has not put it elsewhere meanwhile: it is on the page, or in the card. */
function focusFree(card: Element | null | undefined): boolean {
  const at = document.activeElement;
  return !at || at === document.body || !!card?.contains(at);
}

/**
 * Accept recommended's Undo, at the end of its card's status line. A Stopped card's Skip goes to its agent at once and
 * locks the card, its controls gone: focus lands on the card itself.
 */
export function useAcceptedUndo(message: InboxMessageWire, readOnly: boolean, answers: ReadonlyMap<string, QuestionAnswer>, footerFor: (key: string) => string | null) {
  const footerRef = useRef(footerFor);
  footerRef.current = footerFor;
  const questionsRef = useRef(message.questions);
  questionsRef.current = message.questions;
  /** A Stopped card just skipped: focus goes to it once it draws locked. */
  const focusNext = useRef<string | null>(null);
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
    // The skip went another way (taken back, replaced): no locked card will draw for it.
    if (focusNext.current && !answers.get(focusNext.current)?.skipped) focusNext.current = null;
  });
  const renderFooter = useCallback(
    (question: IndexedQuestion) => {
      const key = question.question.key;
      const text = footerRef.current(key);
      const accepted = undoCurrent && acceptedUndo?.key === key ? acceptedUndo : null;
      const wire = questionsRef.current?.find((q) => q.key === key);
      if (!text && !accepted) return null;
      const landOn = (el: HTMLElement | null) => {
        if (!el || focusNext.current !== key || wire?.state !== 'sent') return;
        focusNext.current = null;
        const card = el.closest<HTMLElement>('[data-question-key]');
        if (!card || !focusFree(card)) return;
        card.tabIndex = -1;
        card.focus({ preventScroll: true });
      };
      return (
        <span className="ib-qfoot-st" ref={wire?.stopped ? landOn : undefined}>
          {text}
          {accepted && (
            <button
              type="button"
              className="ib-qfoot-undo"
              onClick={() => {
                setAcceptedUndo(null);
                accepted.undo();
              }}
            >
              Undo
            </button>
          )}
        </span>
      );
    },
    [footerFor, acceptedUndo, undoCurrent, message.questions],
  );
  /** A pick on the card: a Stopped one's Skip sends focus to the card once it draws locked. */
  const notePick = (key: string, answer: QuestionAnswer | null) => {
    if (answer?.skipped && !answers.get(key)?.skipped && message.questions?.find((q) => q.key === key)?.stopped) focusNext.current = key;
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
