import { createContext, useContext, type ReactNode } from 'react';
import { Comment16, Pierre } from '@plannotator/ui/components/space/pierre';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { agentRunWords } from '../agents/AgentPlace';
import { Icon } from '../icons';
import { STEP_STATUS_WORDS } from '../steps/model';
import type { CoordinatorLine } from './useCoordinatorLines';
import type { useRowSteps } from './coordinatorStepChanges';

/** The row's own Hide, for its drop-down on a touch screen and the phone, where no button shows on the row. */
export const PeekHide = createContext<(() => void) | null>(null);

export function OpenThread({ line, onOpen }: { line: CoordinatorLine; onOpen: () => void }) {
  const where = agentRunWords({ agent: line.thread.agent, machine: line.machine });
  const hide = useContext(PeekHide);
  return <>
    <button type="button" className="ib-co-open-thread" onClick={onOpen}><Pierre icon={Comment16} />Open thread</button>
    {hide && <button type="button" className="ib-co-open-thread ib-co-peekhide" onClick={hide}><Icon name="eyeOff" size={14} />Hide</button>}
    {where && <span className="ib-co-runs" title={where} dir="auto">{where}</span>}
  </>;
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
  children?: ReactNode;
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
                <StepGlyph status={step.status} size={11} />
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
