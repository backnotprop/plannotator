/**
 * What opens when the person presses the line above a coordinator's box (the owner's pick "A · Line above", 2026-12-15:
 * "it's a fucking mess just to see what you're doing"). First what happens now, in the agent's own words; then the
 * checklist, what is worked on and what waits on the person first, done steps folded; then, quietly, the last few
 * steps. A step reads as its description. Its command shows only when the person opens that step.
 */
import { useId, useState, type ReactNode } from 'react';
import type { InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import { latestRunStep, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { useThreadSubagents } from '../data/subagents';
import { Icon } from '../icons';
import { STEP_STATUS_WORDS, stepMeta, stepsListLabels, stepsListWaits, type StepsAnsweredSince } from '../steps/model';
import { chatAction } from './runAction';
import { stepTime } from './RunSteps';
import type { Activity } from './sharedActivity';
import './chatWork.css';

const BEFORE = 3;
/** Steps that are the agent's words or thoughts, not something it did. */
const WORDS = new Set(['Writing', 'Thinking']);

/** The current step, the agent's last whole message this turn, and the few things it did before, newest first. */
export function chatTurn(steps: InboxRunSteps, opened: ReadonlySet<number> = new Set()) {
  const current = latestRunStep(steps.steps);
  const writing = steps.steps.findLast((step) => step.label === 'Writing');
  const did = steps.steps.filter((step) => step !== current && !WORDS.has(step.label)).reverse();
  // Several reads in a row read the same: one line for them, unless the person has one open.
  const distinct = did.filter((step, i) => i === 0 || opened.has(step.n) || chatAction(step) !== chatAction(did[i - 1]!));
  return {
    said: (writing?.body || writing?.detail || '').trim(),
    current: current && current.label !== 'Writing' ? current : undefined,
    before: distinct.filter((step, i) => i < BEFORE || opened.has(step.n)),
  };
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

function Step({ step, when, title, open, onToggle }: { step: InboxRunStep; when: string; title?: string; open: boolean; onToggle: () => void }) {
  const raw = [step.body, step.detail].filter(Boolean).join('\n\n') || (step.description ? '' : step.label);
  const words = <span className="ib-cw-words" dir="auto">{chatAction(step)}</span>;
  const time = <time title={title}>{when}</time>;
  return (
    <li data-cw-step={step.n} data-failed={step.failed ? '' : undefined}>
      {raw ? (
        <Fold open={open} onToggle={onToggle} label={words} end={time}>
          <div className="ib-cw-raw" dir="auto" data-cw-raw="">{raw}</div>
        </Fold>
      ) : (
        <div className="ib-cw-row">{words}{time}</div>
      )}
    </li>
  );
}

/** The panel while an agent works. `children` is the checklist, which stands between now and before. */
export function ChatTurn({ turn, now, actor: newest, thread, machine, children }: {
  turn: InboxRunSteps | null; now: number; actor?: Activity; thread?: string; machine: string | null; children: ReactNode;
}) {
  const [opened, setOpened] = useState<{ numbers: ReadonlySet<number>; actor?: Activity }>({ numbers: new Set() });
  // A reader with a step open stays with that worker, even when another one takes the line.
  const actor = opened.numbers.size ? opened.actor : newest;
  const subs = useThreadSubagents(actor && thread ? thread : null, machine, { rows: true, open: actor?.key ?? null, every: false });
  const steps = actor ? (subs?.open?.launch_id === actor.key ? subs.open : null) : turn;
  const shown = steps && chatTurn(steps, opened.numbers);
  const toggle = (n: number) => setOpened((was) => {
    const numbers = new Set(was.numbers);
    if (!numbers.delete(n)) numbers.add(n);
    return { numbers, actor };
  });
  const row = (step: InboxRunStep, current: boolean) => (
    <Step key={step.n} step={step} open={opened.numbers.has(step.n)} onToggle={() => toggle(step.n)}
      when={current ? 'now' : stepTime(now - (step.end ?? step.at))} title={new Date(step.at).toLocaleTimeString()} />
  );
  return (
    <>
      <section className="ib-cw-now" data-cw-now="">
        <h4>Now</h4>
        {actor && <strong dir="auto">{actor.name}</strong>}
        {shown?.said && <p className="ib-cw-said" dir="auto">{shown.said}</p>}
        {shown?.current ? <ul>{row(shown.current, true)}</ul> : !shown && actor && <p className="ib-cw-said">{actor.words}</p>}
      </section>
      {children}
      {!!shown?.before.length && (
        <section className="ib-cw-before" data-cw-before="">
          <h4>Before</h4>
          <ul>{shown.before.map((step) => row(step, false))}</ul>
        </section>
      )}
    </>
  );
}

const ORDER: InboxStep['status'][] = ['doing', 'waiting', 'todo'];

function List({ list, label, waiting, asked, now }: { list: InboxStepsWire; label: string | null; waiting: (() => void) | null; asked: boolean; now?: Date }) {
  const [open, setOpen] = useState(false);
  const left = ORDER.flatMap((status) => list.steps.filter((step) => step.status === status));
  const over = list.steps.filter((step) => step.status === 'done' || step.status === 'dropped');
  const done = over.filter((step) => step.status === 'done').length;
  const row = (step: InboxStep, i: number) => {
    const meta = stepMeta(step, now);
    const spoken = `${step.step}, ${STEP_STATUS_WORDS[step.status]}${meta?.kind === 'note' ? `: ${meta.text}` : ''}`;
    return (
      <li key={`${i}:${step.step}`} className="ib-cw-item" data-step-status={step.status} aria-label={spoken}>
        {step.status === 'waiting' ? <Icon name="question" size={14} className="ib-cw-ask" /> : <StepGlyph status={step.status} />}
        <span className="ib-cw-words" dir="auto">{step.step}</span>
        {meta?.kind === 'time' && <time title={meta.title}>{meta.text}</time>}
        {meta?.kind === 'note' && <span className="ib-cw-note" dir="auto" title={meta.text}>{meta.text}</span>}
        {meta?.kind === 'waiting' && asked && (waiting
          ? <button type="button" className="ib-cw-wait" data-steps-waiting="" onClick={waiting}>Waits for you</button>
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
  lists: readonly InboxStepsWire[]; onWaiting: (list: InboxStepsWire) => (() => void) | null; answeredSince?: StepsAnsweredSince; now?: Date;
}) {
  const labels = stepsListLabels(lists);
  return <>{lists.map((list, i) => (
    <List key={list.id} list={list} label={lists.length > 1 ? labels[i]! : null} waiting={onWaiting(list)} asked={stepsListWaits(list, answeredSince)} now={now} />
  ))}</>;
}
