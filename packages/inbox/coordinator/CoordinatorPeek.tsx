import { useEffect, useState } from 'react';
import { inboxStepsProgress } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { Comment16, Pierre } from '@plannotator/ui/components/space/pierre';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { useStepRevision } from './coordinatorStepChanges';
import { shownStepLists, STEP_STATUS_WORDS } from '../steps/model';
import { peekSteps } from './coordinatorPeekModel';

/** A named event and an open peek share one read, even when only a step's words changed. */
export function useRowSteps(threadId: string, count: string, open: boolean) {
  const revision = useStepRevision(threadId);
  const [got, setGot] = useState<{ thread: string; revision: number; base: string | null; count: string; peek: ReturnType<typeof peekSteps> | null } | null>(null);
  // When the list catches up, retire the override. Reusing an earlier count must not bring it back.
  if (got && ((got.base !== null && got.base !== count) || (!open && got.peek))) {
    setGot({ ...got, base: got.base === count ? count : null, peek: open ? got.peek : null });
  }
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open && (!revision || got?.revision === revision)) return;
    let live = true;
    const controller = new AbortController();
    setFailed(false);
    inboxApi.threadSteps(threadId, controller.signal)
      .then((answer) => {
        if (!live) return;
        const lists = answer.on ? shownStepLists(answer.steps) : [];
        const { done, total } = inboxStepsProgress(lists[0]?.steps ?? []);
        setGot({ thread: threadId, revision, base: count, count: total ? `${done}/${total}` : '', peek: open ? peekSteps(lists) : null });
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [threadId, count, open, revision, attempt]);
  const current = got?.thread === threadId ? got : null;
  // Once the list itself has moved on, its newer count wins.
  return { count: current?.revision && current.base === count ? current.count : count, got: current?.peek, failed, retry: () => setAttempt((n) => n + 1) };
}

export function OpenThread({ onOpen }: { onOpen: () => void }) {
  return <button type="button" className="ib-co-open-thread" onClick={onOpen}><Pierre icon={Comment16} />Open thread</button>;
}

export function CoordinatorPeek({
  id,
  threadId,
  progress,
  children,
}: {
  id: string;
  threadId: string;
  progress: ReturnType<typeof useRowSteps>;
  children?: React.ReactNode;
}) {
  const { got, failed, retry } = progress;
  const steps = got?.steps ?? [];
  return (
    <div className="ib-co-peek" id={id} data-co-peek={threadId}>
      {children}
      {failed && <div className="ib-co-retry" role="status">Couldn’t load steps. <button type="button" className="ib-co-link" onClick={retry}>Retry</button></div>}
      {steps.length > 0 && (
        <ul className={`ib-co-pk-steps ib-st-${got?.presence ?? 'ended'}`}>
          {steps.map((step, i) => (
            <li key={`${i}-${step.step}`} className="ib-co-pk" data-co-step={step.status}>
              <span className="ib-co-pk-gl">
                <StepGlyph status={step.status} />
              </span>
              <span className="ib-co-pk-t" dir="auto">
                {step.step}
              </span>
              {step.note && step.status !== 'waiting' && (
                <span className="ib-co-pk-n" dir="auto">
                  {step.note}
                </span>
              )}
              <span className="ib-sr">{`, ${STEP_STATUS_WORDS[step.status]}`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
