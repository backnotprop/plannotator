/**
 * A session's steps as rows (approval "inbox-thread-steps", A1): the shape, the step, and its right side (a done
 * step's time, a note, or "Waiting on you ›"). One text weight, no fills but hover; drawn the same in the foot's
 * popover, the phone's sheet and the Board's opened card. Read only: nothing here changes a step.
 */

import { useState } from 'react';
import type { InboxStepsWire } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { STEP_STATUS_WORDS, presenceClass, stepMeta, stepsAsOf, stepsCount, stepsListLabels, stepsName } from './model';
import { StepGlyph, StepsPie } from './StepsMarks';

export function StepsList({ list, onWaiting, now }: { list: InboxStepsWire; onWaiting?: (() => void) | null; now?: Date }) {
  return (
    <ul className="ib-sts" data-steps-list="">
      {list.steps.map((step, index) => {
        const meta = stepMeta(step, now);
        return (
          <li key={`${index}:${step.step}`} className="ib-st-row" data-step-status={step.status} aria-label={`${step.step}, ${STEP_STATUS_WORDS[step.status]}${step.note && step.status !== 'done' ? `: ${step.note}` : ''}`}>
            <span className="ib-st-gl">
              <StepGlyph status={step.status} />
            </span>
            {/* An agent's words, in whatever script: the browser finds their direction. */}
            <span className="ib-st-t" dir="auto">
              {step.step}
            </span>
            {meta?.kind === 'time' && (
              <span className="ib-st-m ib-st-time" title={meta.title}>
                {meta.text}
              </span>
            )}
            {meta?.kind === 'note' && (
              <span className="ib-st-m" dir="auto" title={meta.text}>
                {meta.text}
              </span>
            )}
            {meta?.kind === 'waiting' &&
              (onWaiting ? (
                <button type="button" className="ib-st-m ib-st-jump" data-steps-waiting="" onClick={onWaiting}>
                  Waiting on you
                  <Icon name="chevR" size={12} />
                </button>
              ) : (
                <span className="ib-st-m ib-st-wait">Waiting on you</span>
              ))}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A list's head: "Checklist ◑ 3/6", "· as of 2:40 PM" once its session ended, and what the caller adds at the right
 * (the Board icon, a phone's close). With more than one session's list, each head names its agent instead.
 */
export function StepsHead({
  list,
  label,
  named = false,
  children,
  now,
  headingId,
  heading = false,
}: {
  list: InboxStepsWire;
  label: string;
  /** The label is an agent's name (more than one list), which can be cut. */
  named?: boolean;
  children?: React.ReactNode;
  now?: Date;
  headingId?: string;
  /** The label is a section heading (the opened card's, beside Threads and Links), not plain words. */
  heading?: boolean;
}) {
  const { done, total, text } = stepsCount(list);
  const asOf = stepsAsOf(list, now);
  const Label = heading ? 'h3' : 'span';
  return (
    <div className="ib-st-head" data-steps-head="">
      {/* An agent's name (`named`) can be cut: its title has it whole. "Checklist" never is, so it has none. */}
      <Label className="ib-st-lbl" id={headingId} title={named ? label : undefined} dir="auto">
        {label}
      </Label>
      <span className="ib-st-plan" aria-label={`${done} of ${total} done`}>
        <StepsPie done={done} total={total} size={12} />
        <span className="ib-st-num" aria-hidden="true">
          {text}
        </span>
      </span>
      {asOf && (
        <span className="ib-st-asof" data-steps-as-of="">
          as of {asOf}
        </span>
      )}
      <span className="ib-st-grow" />
      {children}
    </div>
  );
}

/** Every shown list keeps its head and its place in the server's order. */
export function StepsLists({
  lists,
  onWaiting,
  headExtra,
  now,
  heading = false,
}: {
  lists: readonly InboxStepsWire[];
  /** "Waiting on you ›" for a list, or null where there is nowhere to go. */
  onWaiting?: (list: InboxStepsWire) => (() => void) | null;
  /** What sits at the right of the first head (the Board icon, a phone's close). */
  headExtra?: React.ReactNode;
  now?: Date;
  /** Each head's label is a section heading (the opened card). */
  heading?: boolean;
}) {
  const [expandedPast, setExpandedPast] = useState<Record<string, boolean>>({});
  const hasLiveList = lists.some((list) => list.presence !== 'ended');
  // Two sessions of one agent each get a number, so the person can tell the lists apart.
  const labels = stepsListLabels(lists);
  return (
    <>
      {lists.map((list, index) => {
        const ended = list.presence === 'ended';
        const expanded = !ended || (expandedPast[list.id] ?? !hasLiveList);
        return (
          <section key={list.id} className={`ib-st-group ${presenceClass(list.presence)}`} data-steps-group={list.agent.session ?? ''} data-presence={list.presence} aria-label={stepsName(labels[index]!, list)}>
            <StepsHead list={list} label={lists.length > 1 ? labels[index]! : 'Checklist'} named={lists.length > 1} now={now} heading={heading}>
              {ended && (
                <button
                  type="button"
                  className="ib-st-card"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? 'Collapse' : 'Expand'} ${labels[index]}'s checklist`}
                  onClick={() => setExpandedPast((past) => ({ ...past, [list.id]: !expanded }))}
                >
                  <Icon name={expanded ? 'chevD' : 'chevR'} size={14} />
                </button>
              )}
              {index === 0 ? headExtra : null}
            </StepsHead>
            {expanded && <StepsList list={list} onWaiting={onWaiting?.(list) ?? null} now={now} />}
          </section>
        );
      })}
    </>
  );
}
