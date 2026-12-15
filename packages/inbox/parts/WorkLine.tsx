import { Popover } from '@base-ui/react/popover';
import { useLayoutEffect, useRef, useState, useId } from 'react';
import type { InboxRun, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { inboxRunSilenceWords } from '@plannotator/core/inbox-run-line';
import { StepsPie } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { StepsButton, type StepsButtonProps } from '../steps/StepsButton';
import { stepsButtonList, stepsCount } from '../steps/model';
import { stepsEdgeLine, type EdgeLine } from '../steps/edgeLine';
import { inboxNow, useRunSteps } from '../data/runSteps';
import { StepList, StepsPopover } from './RunSteps';
import { runAction } from './runAction';
import './workLine.css';

export type WorkLineProps = StepsButtonProps & {
  run: InboxRun | null;
  machine: string | null;
  session?: string | null;
  fallback?: string;
  pending?: string | null;
};

function useRunVisible(active: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(() => !document.hidden);
  useLayoutEffect(() => {
    if (!active || !ref.current) return;
    let inside = true;
    const update = () => setVisible(inside && !document.hidden);
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      inside = !!entry?.isIntersecting;
      update();
    });
    observer?.observe(ref.current);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, [active]);
  return { ref, visible: !active || visible };
}

// At most one pending change. A newer phrase replaces it without moving
// the deadline. Nothing ticks while the words stay the same.
function RollingAction({ phrase }: { phrase: string }) {
  const [pair, setPair] = useState({ text: phrase, from: '', index: 0 });
  const changed = useRef(performance.now());
  useLayoutEffect(() => {
    if (pair.text === phrase) return;
    const advance = () => {
      changed.current = performance.now();
      setPair({ text: phrase, from: pair.text, index: pair.index + 1 });
    };
    const remaining = changed.current + 1150 - performance.now();
    if (remaining <= 0) return advance();
    const timer = setTimeout(advance, remaining);
    return () => clearTimeout(timer);
  }, [phrase, pair]);

  return (
    <span className="ib-work-window" key={pair.index}>
      {pair.from && <span className="ib-work-previous" aria-hidden="true">{pair.from}</span>}
      <span className="ib-work-current" data-change={pair.from ? '' : undefined}>{pair.text}</span>
    </span>
  );
}

function History({ turn, now }: { turn: InboxRunSteps; now: number }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = ref.current?.querySelector('ol');
    if (list) list.scrollTop = list.scrollHeight;
    const panel = ref.current?.closest('.ib-stp-scroll');
    if (panel && ref.current) {
      const bottom = ref.current.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
      if (bottom > 0) panel.scrollTop += bottom + 8;
    }
  }, []);
  return (
    <div className="ib-work-history" ref={ref}>
      <strong>Recent actions</strong>
      <StepList steps={turn} now={now} id={id} />
    </div>
  );
}

function Goal({ list, edge, more }: { list: InboxStepsWire; edge: EdgeLine; more: number }) {
  const { done, total } = stepsCount(list);
  const doing = list.steps.filter(step => step.status === 'doing').length;
  const position = !edge.position ? null : edge.mark === 'waiting' ? 'Waiting on you'
    : doing > 1 ? `${doing} in progress` : doing ? edge.position : `Next · ${edge.position}`;
  return (
    <span className="ib-work-goal">
      <StepsPie done={done} total={total} size={14} />
      {position && <span className="ib-work-position">{position}</span>}
      <span className="ib-work-title" dir="auto">{edge.words}</span>
      {more > 0 && <span>+{more}</span>}
      {edge.live && edge.tail && <span className="ib-work-time">{edge.tail}</span>}
    </span>
  );
}

export function WorkLine({ run, machine, session, pending, fallback = 'Working', ...props }: WorkLineProps) {
  const active = !!run && run.state === 'working';
  const { ref, visible } = useRunVisible(active);
  const frame = useRunSteps(active && visible ? run.launch_id : null, machine);
  const turn = frame && frame.ended_at === undefined && frame.steps.length ? frame : null;
  const since = turn?.turn_at ?? (run?.since ? Date.parse(run.since) : null);
  const now = inboxNow(machine);
  const age = since == null || !Number.isFinite(since) ? 0 : Math.max(0, now - since);
  const [, tick] = useState(0);
  useLayoutEffect(() => {
    if (!active || !visible || since == null || !Number.isFinite(since)) return;
    const unit = age < 60_000 ? 1000 : 60_000;
    const timer = setTimeout(() => tick(n => n + 1), unit - age % unit);
    return () => clearTimeout(timer);
  }, [active, visible, age, since]);

  if (!active && !pending) return <StepsButton {...props} />;
  const first = stepsButtonList(props.lists, props.answeredSince);
  const current = turn?.steps.at(-1);
  const phrase = pending ?? (current ? runAction(current) : fallback);
  const count = turn ? `${turn.count} ${turn.count === 1 ? 'action' : 'actions'}` : '';
  const elapsed = since == null ? '' : age < 60_000 ? `${Math.max(1, Math.floor(age / 1000))} s` : `${Math.floor(age / 60_000)} min`;
  const silence = active ? inboxRunSilenceWords(run, now) : null;
  const edge = first && stepsEdgeLine(first, { now: new Date(now), answeredSince: props.answeredSince });
  const progress = edge?.live && edge.tail;
  const description = [phrase, elapsed, count, silence].filter(Boolean).join('. ');
  const content = (
    <span className="ib-work-pair" data-silent={silence ? '' : undefined} data-goal={first ? '' : undefined}>
      {first && edge && <Goal list={first} edge={edge} more={props.lists.length - 1} />}
      <span className="ib-work-activity">
        {!first && <span className="ib-work-dot" />}
        <RollingAction key={pending ?? turn?.turn_at ?? 0} phrase={phrase} />
        <span className="ib-work-meta">{[!progress && elapsed, count].filter(Boolean).join(' · ')}</span>
      </span>
      {silence && <span data-run-silent="">{silence}</span>}
    </span>
  );
  // Only show actions under a specific goal when the launch and goal are
  // unambiguous. Parallel goals share one history at the top of the panel.
  const doing = first?.steps.flatMap((step, i) => step.status === 'doing' ? [i] : []) ?? [];
  const under = first && edge?.live && doing.length === 1 && (session ? session === first.agent.session : props.lists.length === 1)
    ? { list: first.id, index: doing[0]! } : undefined;
  const history = turn && <History turn={turn} now={now} />;
  return (
    <span ref={ref} className="ib-work-line" data-run-steps={turn ? '' : undefined}>
      {first ? <StepsButton {...props} work={{ content, description, history, under }} /> : turn ? (
        <StepsPopover
          trigger={(button, open) => (
            <Popover.Trigger ref={button} className="ib-work-button" data-run-steps-reel=""
              aria-label={open ? 'Hide actions' : 'Show actions'} aria-description={description}>
              {content}
            </Popover.Trigger>
          )}
          list={() => history}
        />
      ) : content}
    </span>
  );
}
