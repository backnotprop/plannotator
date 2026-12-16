/**
 * A session's steps as rows (approval "inbox-thread-steps", A1): the shape, the step, and its right side (a done
 * step's time, a note, or "Waiting on you ›"). One text weight, no fills but hover; drawn the same in the foot's
 * popover, the phone's sheet and the Board's opened card. Read only: nothing here changes a step.
 */

import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { Fragment, useRef } from 'react';
import type { InboxStepsWire } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { STEP_STATUS_WORDS, presenceClass, stepMeta, stepsAsOf, stepsCount, stepsListFolds, stepsListLabels, stepsName } from './model';
import { StepGlyph, StepsPie } from '@plannotator/ui/components/inbox-thread/StepsMarks';

type Work = { history: React.ReactNode; under?: { list: string; index: number } };
export function StepsList({ list, onWaiting, now, work }: { work?: Work; list: Pick<InboxStepsWire, 'steps'> & { id?: string }; onWaiting?: (() => void) | null; now?: Date }) {
  return (
    <ul className="ib-sts" data-steps-list="">
      {list.steps.map((step, index) => {
        const meta = stepMeta(step, now);
        return (
          <Fragment key={`${index}:${step.step}`}>
          <li className="ib-st-row" data-step-status={step.status} aria-label={`${step.step}, ${STEP_STATUS_WORDS[step.status]}${step.note && step.status !== 'done' ? `: ${step.note}` : ''}`}>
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
          {work?.under && work.under.list === list.id && work.under.index === index && <li className="ib-work-under">{work.history}</li>}
          </Fragment>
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
  fold,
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
  /** The head opens and folds its list (an ended session's beside a live one): the whole head is the button. */
  fold?: { open: boolean; onToggle: () => void };
}) {
  const { done, total, text } = stepsCount(list);
  const asOf = stepsAsOf(list, now);
  // A heading cannot sit inside a button: a folding head keeps its label as words.
  const Label = heading && !fold ? 'h3' : 'span';
  const words = (
    <>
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
      {fold && <FoldChev open={fold.open} />}
      <span className="ib-st-grow" />
    </>
  );
  return (
    <div className="ib-st-head" data-steps-head="">
      {fold ? (
        <button type="button" className="ib-st-fold" aria-expanded={fold.open} data-fold-row="" data-steps-fold="" onClick={fold.onToggle}>
          {words}
        </button>
      ) : (
        words
      )}
      {children}
    </div>
  );
}

/** The ended lists the person opened or folded by hand (list id → open), kept by the caller past the popover's close. */
export type StepsFolds = Readonly<Record<string, boolean>>;

/**
 * Every shown list: one head and its rows each, in the server's order; one list reads "Checklist". An ended
 * session's list beside a live one starts folded to its head (`stepsListFolds`); its head opens it.
 */
export function StepsLists({
  work,
  lists,
  onWaiting,
  headExtra,
  now,
  heading = false,
  folds = {},
  onFold,
}: {
  lists: readonly InboxStepsWire[];
  work?: Work;
  folds?: StepsFolds;
  /** The person opened (true) or folded a list; without it no list folds. */
  onFold?: (listId: string, open: boolean) => void;
  /** "Waiting on you ›" for a list, or null where there is nowhere to go. */
  onWaiting?: (list: InboxStepsWire) => (() => void) | null;
  /** What sits at the right of the first head (the Board icon, a phone's close). */
  headExtra?: React.ReactNode;
  now?: Date;
  /** Each head's label is a section heading (the opened card). */
  heading?: boolean;
}) {
  // Two sessions of one agent each get a number, so the person can tell the lists apart.
  const labels = stepsListLabels(lists);
  // Whether each list started folded while this panel shows (it is drawn only while open): a session that ends, or
  // starts, under the person's eyes leaves every list as it is until the panel opens again.
  const started = useRef(new Map<string, boolean>()).current;
  return (
    <>
      {lists.map((list, index) => {
        if (!started.has(list.id)) started.set(list.id, stepsListFolds(list, lists));
        const folding = !!onFold && (stepsListFolds(list, lists) || started.get(list.id)!);
        const open = !folding || (folds[list.id] ?? !started.get(list.id));
        return (
          <section key={list.id} className={`ib-st-group ${presenceClass(list.presence)}`} data-steps-group={list.agent.session ?? ''} data-presence={list.presence} aria-label={stepsName(labels[index]!, list)}>
            <StepsHead
              list={list}
              label={lists.length > 1 ? labels[index]! : 'Checklist'}
              named={lists.length > 1}
              now={now}
              heading={heading}
              fold={folding ? { open, onToggle: () => onFold?.(list.id, !open) } : undefined}
            >
              {index === 0 ? headExtra : null}
            </StepsHead>
            {open && <StepsList work={work} list={list} onWaiting={onWaiting?.(list) ?? null} now={now} />}
          </section>
        );
      })}
    </>
  );
}
