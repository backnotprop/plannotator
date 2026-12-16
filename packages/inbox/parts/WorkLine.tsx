import { Popover } from '@base-ui/react/popover';
import { useLayoutEffect, useMemo, useRef, useState, useId } from 'react';
import type { InboxRun, InboxStepsWire } from '@plannotator/core/inbox-types';
import { latestRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { inboxRunSilenceWords } from '@plannotator/core/inbox-run-line';
import { StepsPie } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { StepsButton, type StepsButtonProps } from '../steps/StepsButton';
import { stepsButtonList, stepsCount } from '../steps/model';
import { stepsEdgeLine, type EdgeLine } from '../steps/edgeLine';
import { inboxNow, useRunSteps } from '../data/runSteps';
import { StepList, StepsPopover } from './RunSteps';
import { activities, newestAction, type Activity } from './sharedActivity';
import { useThreadSubagents } from '../data/subagents';
import { runAction } from './runAction';
import { ChatTurn } from './ChatWork';
import './workLine.css';

export type WorkLineProps = StepsButtonProps & {
  run: InboxRun | null;
  machine: string | null;
  session?: string | null;
  fallback?: string;
  workers?: { thread: string; since: number | null };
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
function RollingAction({ phrase, actor, shared, shown }: { phrase: string; actor?: Activity; shared: boolean; shown: Map<string, number> }) {
  const [pair, setPair] = useState({ text: phrase, actor, from: '', previous: actor, index: 0 });
  const changed = useRef(performance.now());
  useLayoutEffect(() => {
    if (pair.actor) shown.set(pair.actor.key, changed.current);
    if (pair.text === phrase && pair.actor?.key === actor?.key && pair.actor?.name === actor?.name) return;
    const advance = () => {
      changed.current = performance.now();
      setPair({ text: phrase, actor, from: pair.text, previous: pair.actor, index: pair.index + 1 });
    };
    const remaining = changed.current + (shared ? 2300 : 1150) - performance.now();
    if (remaining <= 0) return advance();
    const timer = setTimeout(advance, remaining);
    return () => clearTimeout(timer);
  }, [phrase, pair, actor, shared, shown]);

  const line = (who: Activity | undefined, text: string) => who
    ? <><bdi className="ib-work-who">{who.name}</bdi><span> · {text}</span></> : text;

  return (
    <span className="ib-work-window" key={pair.index}>
      {pair.from && <span className="ib-work-previous" aria-hidden="true">{line(pair.previous, pair.from)}</span>}
      <span className="ib-work-current" data-change={pair.from ? '' : undefined}>{line(pair.actor, pair.text)}</span>
    </span>
  );
}

function History({ turn, now, actor: newest, thread, machine }: {
  turn: InboxRunSteps | null; now: number; actor?: Activity; thread?: string; machine: string | null;
}) {
  const id = useId();
  // Keep the same worker under a reader, even when a different worker takes the line.
  const [reading, setReading] = useState<{ actor?: Activity } | null>(null);
  const actor = reading ? reading.actor : newest;
  // Only request a worker's full steps while the popover is open.
  const subs = useThreadSubagents(actor && thread ? thread : null, machine, { rows: true, open: actor?.key ?? null, every: false });
  const steps = actor ? subs?.open?.launch_id === actor.key ? subs.open : null : turn;
  return (
    <div className="ib-work-history" onScrollCapture={event => {
      if (event.target instanceof HTMLElement && event.target.scrollTop > 1) setReading(held => held ?? { actor });
      else setReading(null);
    }}>
      {actor && <strong dir="auto">{actor.name}</strong>}
      {steps ? <StepList key={steps.launch_id} steps={steps} now={now} id={id} /> : actor?.words}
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

export function WorkLine({ run, machine, pending, workers, fallback = 'Working', ...props }: WorkLineProps) {
  const active = !!run && run.state === 'working';
  const shared = workers?.since != null;
  const { ref, visible } = useRunVisible(active || shared);
  const subs = useThreadSubagents(shared && visible ? workers.thread : null, machine, { rows: 'live', open: null, every: false });
  const previous = useRef(new Map<string, Activity>());
  const shown = useRef(new Map<string, number>());
  const live = useMemo(() => activities(subs?.subagents ?? [], previous.current, Date.now() - (subs?.ahead ?? 0)), [subs?.subagents]);
  useLayoutEffect(() => { previous.current = live; }, [live]);
  const frame = useRunSteps(active && visible ? run.launch_id : null, machine);
  const turn = frame && frame.ended_at === undefined && frame.steps.length ? frame : null;
  const since = turn?.turn_at ?? (run?.since ? Date.parse(run.since) : workers?.since ?? null);
  const now = !active && subs ? Date.now() - subs.ahead : inboxNow(machine);
  const age = since == null || !Number.isFinite(since) ? 0 : Math.max(0, now - since);
  const [, tick] = useState(0);
  useLayoutEffect(() => {
    if ((!active && !shared) || !visible || since == null || !Number.isFinite(since)) return;
    const unit = age < 60_000 ? 1000 : 60_000;
    const timer = setTimeout(() => tick(n => n + 1), unit - age % unit);
    return () => clearTimeout(timer);
  }, [active, shared, visible, age, since]);

  const current = turn ? latestRunStep(turn.steps) : undefined;
  const actor = useMemo(() => pending ? undefined : newestAction(live, current, shown.current), [pending, live, current?.at]);
  if (!active && !pending && !shared) return <StepsButton {...props} />;
  const first = stepsButtonList(props.lists, props.answeredSince);

  // The first real snapshot replaces the generic startup text immediately.
  const reel = pending ?? turn?.turn_at ?? (shared && !subs ? 'starting' : 0);
  const phrase = pending ?? actor?.words ?? (current ? runAction(current) : fallback);
  const elapsed = since == null ? '' : age < 60_000 ? `${Math.max(1, Math.floor(age / 1000))} s` : `${Math.floor(age / 60_000)} min`;
  const silence = active ? inboxRunSilenceWords(run, now) : null;
  const edge = first && stepsEdgeLine(first, { now: new Date(now), answeredSince: props.answeredSince });
  const stepTime = edge?.live && edge.tail;
  const description = [actor?.name, phrase, stepTime || elapsed, silence].filter(Boolean).join('. ');
  const content = (
    <span className="ib-work-pair" data-silent={silence ? '' : undefined} data-goal={first ? '' : undefined}>
      {first && edge && <Goal list={first} edge={edge} more={props.lists.length - 1} />}
      <span className="ib-work-activity">
        {!first && <span className="ib-work-dot" />}
        <RollingAction key={visible ? reel : 'hidden'} phrase={phrase} actor={actor} shared={shared} shown={shown.current} />
        {!stepTime && elapsed && <span className="ib-work-meta">{elapsed}</span>}
      </span>
      {silence && <span data-run-silent="">{silence}</span>}
    </span>
  );
  // A coordinator's chat: now in plain words, the checklist, then what came before (ChatWork.tsx).
  const panel = props.chat && (turn || actor)
    ? (list: React.ReactNode) => <ChatTurn turn={turn} now={now} actor={actor} thread={workers?.thread} machine={machine}>{list}</ChatTurn> : undefined;
  const history = (turn || actor) && <History turn={turn} now={now} actor={actor} thread={workers?.thread} machine={machine} />;
  return (
    <span ref={ref} className="ib-work-line" data-run-steps={turn ? '' : undefined}>
      {first ? <StepsButton {...props} work={{ content, description, history, panel }} /> : history ? (
        <StepsPopover
          trigger={(button, open) => (
            <Popover.Trigger ref={button} className="ib-work-button" data-run-steps-reel=""
              aria-label={open ? 'Hide actions' : 'Show actions'} aria-description={description}>
              {content}
            </Popover.Trigger>
          )}
          list={() => panel ? panel(null) : history}
          chat={props.chat}
        />
      ) : content}
    </span>
  );
}
