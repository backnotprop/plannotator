import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { IndexedQuestion, QuestionAnswer } from '@plannotator/core/question-block';
import { sameAnswerParts, type QuestionAcceptBehavior } from '@plannotator/ui/components/blocks/QuestionBlock';

/** Focus follows a press only while the person has not put it elsewhere meanwhile: it is on the page, or in the card. */
function focusFree(card: Element | null | undefined): boolean {
  const at = document.activeElement;
  return !at || at === document.body || !!card?.contains(at);
}

/**
 * `onReopenSkip`: a card its Skip closed (sent with no reply, so no agent was told) offers Undo in its foot, which
 * opens the question again. Focus follows the press: Skip takes the card's own controls away, so it lands on Undo (on
 * the card itself for a Stopped one, which has no Undo), and Undo's on the card's first control again.
 */
export function useAcceptedUndo(message: InboxMessageWire, readOnly: boolean, answers: ReadonlyMap<string, QuestionAnswer>, footerFor: (key: string) => string | null, onReopenSkip?: (key: string) => void) {
  const footerRef = useRef(footerFor);
  footerRef.current = footerFor;
  const reopenRef = useRef({ onReopenSkip, questions: message.questions });
  reopenRef.current = { onReopenSkip, questions: message.questions };
  /** Where focus goes once the card draws its press: the Undo of a card just skipped (a Stopped one: the card), or the first control of the card Undo opened again. */
  const focusNext = useRef<{ key: string; to: 'undo' | 'card' } | { key: string; to: 'control'; card: HTMLElement | null } | null>(null);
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
    const next = focusNext.current;
    if (!next) return;
    if (next.to !== 'control') {
      // The skip went another way (taken back, or a Send carried it): no closed card will draw for it.
      const wire = message.questions?.find((q) => q.key === next.key);
      if (!answers.get(next.key)?.skipped || (next.to === 'undo' && wire?.sent_reply_id)) focusNext.current = null;
      return;
    }
    const control = next.card?.querySelector<HTMLElement>('input[data-question-control]:not(:disabled), textarea:not(:disabled)');
    const free = focusFree(next.card);
    if (free && !control) return;
    focusNext.current = null;
    if (free) control!.focus({ preventScroll: true });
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
              focusNext.current = { key, to: 'control', card: event.currentTarget.closest<HTMLElement>('[data-question-key]') };
              reopen(key);
            }
          : null;
      if (!text && !undo) return null;
      /** The closed card drew: focus goes to `el` (its Undo, or the card itself), while nothing else took it meanwhile. */
      const landOn = (to: 'undo' | 'card') => (el: HTMLElement | null) => {
        if (!el || focusNext.current?.key !== key || focusNext.current.to !== to || wire?.state !== 'sent') return;
        focusNext.current = null;
        const card = el.closest<HTMLElement>('[data-question-key]');
        if (!focusFree(card)) return;
        if (to === 'card' && card) card.tabIndex = -1;
        (to === 'card' ? card : el)?.focus({ preventScroll: true });
      };
      return (
        <span className="ib-qfoot-st" ref={wire?.stopped ? landOn('card') : undefined}>
          {text}
          {undo && (
            <button
              type="button"
              className="ib-qfoot-undo"
              onClick={undo}
              ref={accepted ? undefined : landOn('undo')}
            >
              Undo
            </button>
          )}
        </span>
      );
    },
    [footerFor, acceptedUndo, undoCurrent, !!onReopenSkip, message.questions],
  );
  /** A pick on the card: its Skip (a closing one) sends focus to its Undo once it draws, or to a Stopped card itself. */
  const notePick = (key: string, answer: QuestionAnswer | null) => {
    const wire = message.questions?.find((q) => q.key === key);
    if (onReopenSkip && answer?.skipped && !answers.get(key)?.skipped) focusNext.current = { key, to: wire?.stopped ? 'card' : 'undo' };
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
