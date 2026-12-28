/**
 * What opens when the person presses the line above a coordinator's box (the owner's pick "A · Line above", 2026-12-15:
 * "it's a fucking mess just to see what you're doing"). First what happens now, in the agent's own words; then the
 * checklist, what is worked on and what waits on the person first, done steps folded; then what came before, one
 * sentence per stretch of steps (StepStretches.tsx). A step reads as its description; its command and output show
 * only when the person opens it.
 */
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxStepStatus } from '@plannotator/core/inbox-types';
import type { InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import { latestRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { useStepDetail } from '../data/stepDetail';
import { useThreadSubagents } from '../data/subagents';
import { Icon } from '../icons';
import { STEP_STATUS_WORDS, stepMeta, stepsListLabels, stepsListWaits, type StepsAnsweredSince } from '../steps/model';
import { stepCount, stepTime } from './RunSteps';
import { planSteps, StepRow, Stretches } from './StepStretches';
import type { Activity } from './sharedActivity';
import './chatWork.css';

/** The line's own pace (WorkLine.tsx): the panel changes at most this often, all at once. */
const PACE_MS = 1150;
/** Steps that are the agent's words or thoughts, not something it did. */
const WORDS = new Set(['Writing', 'Thinking']);
// A checklist update shows as the checklist, never as what the agent is doing.
const CHECKLIST = new Set(['Updated its checklist', 'Used steps']);

/** The current step and the agent's last whole message this turn. While it writes, the slot keeps its last action, so the rows stay where they are. */
export function chatTurn(steps: InboxRunSteps) {
  const latest = latestRunStep(steps.steps);
  const current = latest && (latest.label === 'Writing' || CHECKLIST.has(latest.label))
    ? steps.steps.findLast((step) => !WORDS.has(step.label) && !CHECKLIST.has(step.label))
    : latest;
  const writing = steps.steps.findLast((step) => step.label === 'Writing');
  return { said: (writing?.body || writing?.detail || '').trim(), current };
}

function Fold({ open, onToggle, className, label, end, children }: { open: boolean; onToggle: () => void; className?: string; label: ReactNode; end?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <>
      <button type="button" className={`ib-cw-row${className ? ` ${className}` : ''}`} aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
        {label}
        {end}
        <Icon name={open ? 'chevD' : 'chevR'} size={14} className="ib-cw-chev" />
      </button>
      {open && <div id={id}>{children}</div>}
    </>
  );
}

/** The latest `value`, at most once per `ms`: a burst shows as one change. */
function usePaced<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const at = useRef(performance.now());
  useLayoutEffect(() => {
    if (Object.is(shown, value)) return;
    const take = () => {
      at.current = performance.now();
      setShown(value);
    };
    const wait = at.current + ms - performance.now();
    if (wait <= 0) return take();
    const timer = setTimeout(take, wait);
    return () => clearTimeout(timer);
  }, [value, shown, ms]);
  return shown;
}

/** The panel while an agent works, and its finished summary once the turn ends. `children` is the checklist, which stands between now and before. */
export function ChatTurn({ turn: live, now: clock, actor: newest, thread, machine, children }: {
  turn: InboxRunSteps | null; now: number; actor?: Activity; thread?: string; machine: string | null; children: ReactNode;
}) {
  const { turn, now } = usePaced(useMemo(() => ({ turn: live, now: clock }), [live, clock]), PACE_MS);
  const [pressed, setPressed] = useState<{ open: boolean; actor?: Activity }>({ open: false });
  // A reader with the current step open stays with that worker, even when another one takes the line.
  const actor = pressed.open ? pressed.actor : newest;
  const subs = useThreadSubagents(actor && thread ? thread : null, machine, { rows: true, open: actor?.key ?? null, every: false });
  const own = useStepDetail(actor ? null : turn, machine, true);
  const steps = actor ? (subs?.open?.launch_id === actor.key ? subs.open : null) : own;
  const shown = steps && chatTurn(steps);
  const over = steps?.ended_at !== undefined;
  const since = steps?.ended_at ?? now;
  const cut = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const said = cut.current;
    if (!said) return;
    said.scrollTop = said.scrollHeight;
    said.toggleAttribute('data-cw-cut', said.scrollHeight > said.clientHeight + 1);
  });
  const plan = children ? [] : planSteps(steps);
  return (
    <>
      <section className="ib-cw-now" data-cw-now="" data-cw-over={over ? '' : undefined}>
        <h4>{over ? `Worked for ${stepTime(steps!.ended_at! - steps!.turn_at)} · ${stepCount(steps!.count)}` : 'Now'}</h4>
        {actor && <strong dir="auto">{actor.name}</strong>}
        {shown?.said && <p className="ib-cw-said" dir="auto" ref={cut}>{shown.said}</p>}
        {shown?.current ? (
          <ul className="ib-wst">
            <StepRow step={shown.current} live={!over} since={since} open={pressed.open} onToggle={() => setPressed((was) => ({ open: !was.open, actor }))} />
          </ul>
        ) : !shown && actor && <p className="ib-cw-said">{actor.words}</p>}
      </section>
      {children}
      {plan.length > 0 && <Plan items={plan} />}
      {steps && <Stretches turn={steps} skip={shown?.current?.n} live={!over} since={since} />}
    </>
  );
}

const ORDER: InboxStep['status'][] = ['doing', 'waiting', 'todo'];

function List({ list, label, waiting, asked, now }: { list: InboxStepsWire; label: string | null; waiting: (step: InboxStep) => (() => void) | null; asked: boolean; now?: Date }) {
  const [open, setOpen] = useState(false);
  const left = ORDER.flatMap((status) => list.steps.filter((step) => step.status === status));
  const over = list.steps.filter((step) => step.status === 'done' || step.status === 'dropped');
  const done = over.filter((step) => step.status === 'done').length;
  const row = (step: InboxStep, i: number) => {
    const meta = stepMeta(step, now);
    const go = meta?.kind === 'waiting' && asked ? waiting(step) : null;
    const spoken = `${step.step}, ${STEP_STATUS_WORDS[step.status]}${meta?.kind === 'note' ? `: ${meta.text}` : ''}`;
    return (
      <li key={`${i}:${step.step}`} className="ib-cw-item" data-step-status={step.status} aria-label={spoken}>
        {step.status === 'waiting' ? <Icon name="question" size={14} className="ib-cw-ask" /> : <StepGlyph status={step.status} />}
        <span className="ib-cw-words" dir="auto">{step.step}</span>
        {meta?.kind === 'time' && <time title={meta.title}>{meta.text}</time>}
        {meta?.kind === 'note' && <span className="ib-cw-note" dir="auto" title={meta.text}>{meta.text}</span>}
        {meta?.kind === 'waiting' && asked && (go
          ? <button type="button" className="ib-cw-wait" data-steps-waiting="" onClick={go}>Waits for you</button>
          : <span className="ib-cw-wait">Waits for you</span>)}
      </li>
    );
  };
  const heading = label ?? (left.some((step) => step.status === 'doing') ? 'In progress' : left.length ? 'Next' : 'Checklist');
  return (
    <section data-steps-group={list.agent.session ?? ''} data-presence={list.presence} className={`ib-st-${list.presence}`}>
      <h4 dir="auto">{heading}</h4>
      {left.length > 0 && <ul data-steps-list="">{left.map(row)}</ul>}
      {over.length > 0 && (
        <Fold open={open} onToggle={() => setOpen(!open)} className="ib-cw-done" label={<><StepGlyph status="done" /><span className="ib-cw-words">{done} done</span></>}>
          <ul>{over.map(row)}</ul>
        </Fold>
      )}
    </section>
  );
}

export function ChatSteps({ lists, onWaiting, answeredSince, now }: {
  lists: readonly InboxStepsWire[]; onWaiting: (list: InboxStepsWire, step: InboxStep) => (() => void) | null; answeredSince?: StepsAnsweredSince; now?: Date;
}) {
  const labels = stepsListLabels(lists);
  return <>{lists.map((list, i) => (
    <List key={list.id} list={list} label={lists.length > 1 ? labels[i]! : null} waiting={(step) => onWaiting(list, step)} asked={stepsListWaits(list, answeredSince)} now={now} />
  ))}</>;
}

/** The agent's own checklist when the Inbox has none for it (Antigravity's `update_steps`), in the checklist's look. */
function Plan({ items }: { items: { step: string; status: InboxStepStatus }[] }) {
  const [open, setOpen] = useState(false);
  const left = ORDER.flatMap((status) => items.filter((item) => item.status === status));
  const done = items.filter((item) => item.status === 'done');
  const row = (item: { step: string; status: InboxStepStatus }, i: number) => (
    <li key={`${i}:${item.step}`} className="ib-cw-item" data-step-status={item.status} aria-label={`${item.step}, ${STEP_STATUS_WORDS[item.status]}`}>
      <StepGlyph status={item.status} />
      <span className="ib-cw-words" dir="auto">{item.step}</span>
    </li>
  );
  return (
    <section data-cw-plan="">
      <h4>{left.some((item) => item.status === 'doing') ? 'In progress' : left.length ? 'Next' : 'Checklist'}</h4>
      {left.length > 0 && <ul data-steps-list="">{left.map(row)}</ul>}
      {done.length > 0 && (
        <Fold open={open} onToggle={() => setOpen(!open)} className="ib-cw-done" label={<><StepGlyph status="done" /><span className="ib-cw-words">{done.length} done</span></>}>
          <ul>{done.map(row)}</ul>
        </Fold>
      )}
    </section>
  );
}
