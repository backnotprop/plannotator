/** How far a row's checklist is, a pie and "4/10", and the card with its steps: on hover and keyboard focus, on a touch screen on a tap. */
import { useCallback, useState } from 'react';
import type { InboxListRow, InboxStep } from '@plannotator/core/inbox-types';
import { StepGlyph, StepsPie } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { AuthorMark } from '../icons';
import { agentName, shortTime } from '../format';
import { isPhone } from '../phone';
import { presenceClass } from '../steps/model';
import { useCountedSteps } from '../steps/stepsRead';
import { coarse, PullsPopover } from '../threadPulls/ThreadPulls';
import { rowHasCard } from './rowParts';
import { RowTip } from './RowTip';

const LINES = 12;
const ORDER: InboxStep['status'][] = ['doing', 'waiting', 'todo', 'done'];
const still = { onPointerEnter: () => undefined, onPointerLeave: () => undefined };

/** The counts a row shows: only while steps are left. */
export const rowStepsLeft = (row: InboxListRow) => (row.steps_count && row.steps_count.done < row.steps_count.total ? row.steps_count : null);

/** While steps are left. `kbd`: the row has keyboard focus; its question card, when it has one, opens instead. */
export function StepsMark({ row, kbd = false }: { row: InboxListRow; kbd?: boolean }) {
  const steps = rowStepsLeft(row);
  if (!steps) return null;
  return <StepsMarkShown row={row} steps={steps} open={kbd && !rowHasCard(row)} />;
}

function StepsMarkShown({ row, steps, open }: { row: InboxListRow; steps: NonNullable<InboxListRow['steps_count']>; open: boolean }) {
  const [tapped, setTapped] = useState<{ anchor: HTMLElement; sheet: boolean } | null>(null);
  const close = useCallback(() => setTapped(null), []);
  return (
    <>
      <RowTip content={<StepsCard row={row} steps={steps} />} open={open || undefined}>
        <span
          className="ib-row-steps"
          data-steps-mark={row.steps_waiting ? 'waiting' : ''}
          onClickCapture={(e) => {
            if (!coarse()) return;
            // A tap opens the card, not the thread.
            e.preventDefault();
            e.stopPropagation();
            setTapped({ anchor: e.currentTarget, sheet: isPhone() });
          }}
        >
          <span className="ib-sr">{` ${steps.done} of ${steps.total} steps done${row.steps_waiting ? ', a step waits on you' : ''} `}</span>
          {row.steps_waiting ? <StepGlyph status="waiting" /> : <StepsPie {...steps} size={14} />}
          <span aria-hidden="true">{`${steps.done}/${steps.total}`}</span>
        </span>
      </RowTip>
      {tapped && (
        <PullsPopover anchor={tapped.anchor} sheet={tapped.sheet} label={`Checklist, ${steps.done} of ${steps.total} done`} onClose={close} cardHover={still}>
          <StepsCard row={row} steps={steps} />
        </PullsPopover>
      )}
    </>
  );
}

const inOrder = (steps: readonly InboxStep[]) => ORDER.flatMap((status) => steps.filter((step) => step.status === status));
const SAID: Record<string, string> = { doing: 'In progress', waiting: 'Waiting', todo: 'Next', done: 'Done' };

/** The card's words for a screen reader, beside the row (the row names it in `aria-describedby`). */
export function StepsWords({ row, id }: { row: InboxListRow; id: string }) {
  const list = useCountedSteps(row.thread_id);
  const said = list && list !== 'none' ? inOrder(list.steps).filter((step) => step.status !== 'done') : [];
  return <span hidden id={id}>{said.map((step) => `${SAID[step.status]}: ${step.step}.`).join(' ')}</span>;
}

function StepsCard({ row, steps }: { row: InboxListRow; steps: { done: number; total: number } }) {
  const list = useCountedSteps(row.thread_id);
  const read = list === 'none' ? null : list;
  const all = inOrder(read?.steps ?? []);
  const shown = all.length > LINES ? all.slice(0, LINES - 1) : all;
  const rest = all.slice(shown.length);
  const lines = list === null ? Array.from({ length: Math.min(steps.total, LINES) }, () => null) : shown;
  return (
    <div className="ib-wcard ib-scard" data-steps-card="" aria-busy={list === null || undefined}>
      <div className="ib-wc-sub">
        Checklist
        <span className="ib-scard-n">{`${steps.done} of ${steps.total}`}</span>
      </div>
      {lines.length > 0 && (
        <div className={`ib-scard-l ${presenceClass(read?.presence ?? 'idle')}`}>
          {lines.map((step, i) => (
            <div key={i} className="ib-scard-s" data-status={step?.status}>
              {step ? <StepGlyph status={step.status} /> : <span className="ib-oc-wait" />}
              {step && (
                <span>
                  <span className="ib-scard-t" dir="auto">{step.step}</span>
                  {step.note && step.status !== 'done' && <span className="ib-scard-note" dir="auto">{step.note}</span>}
                </span>
              )}
            </div>
          ))}
          {rest.length > 0 && <div className="ib-scard-s ib-wc-more"><span />{`+${rest.length} ${rest.every((step) => step.status === 'done') ? 'done' : 'more'}`}</div>}
        </div>
      )}
      {read && (
        <div className="ib-wc-foot">
          <AuthorMark author={read.agent} tip={false} />
          <span className="ib-wc-agent">{agentName(read.agent)}</span>
          <span aria-hidden="true">·</span>
          <span>{shortTime(read.updated_at)}</span>
        </div>
      )}
    </div>
  );
}
