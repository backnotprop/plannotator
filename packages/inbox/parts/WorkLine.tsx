import { Popover } from '@base-ui/react/popover';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useId } from 'react';
import type { InboxRun, InboxStepsWire } from '@plannotator/core/inbox-types';
import { latestRunStep, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { inboxRunSilenceWords } from '@plannotator/core/inbox-run-line';
import { StepGlyph, StepsPie } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { StepsButton, type StepsButtonProps } from '../steps/StepsButton';
import { stepsButtonList, stepsCount } from '../steps/model';
import { stepsEdgeLine, type EdgeLine } from '../steps/edgeLine';
import { inboxNow, useRunSteps } from '../data/runSteps';
import { StepList, StepsPopover, stepCount, stepTime as took } from './RunSteps';
import { activities, newestAction, type Activity } from './sharedActivity';
import { useThreadSubagents } from '../data/subagents';
import { chatAction, runAction } from './runAction';
import { ChatTurn } from './ChatWork';
import { planSteps } from './StepStretches';
import { TERMINAL_MARK_WORDS } from '../agents/rexMark';
import './workLine.css';

export type WorkLineProps = StepsButtonProps & {
  run: InboxRun | null;
  machine: string | null;
  fallback?: string;
  workers?: { thread: string; since: number | null };
  pending?: string | null;
  /** A coordinator's chat: its panel opened or closed. While open it outlasts the turn (ThreadWork.tsx keeps the line). */
  onPanelOpen?: (open: boolean) => void;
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
export function RollingAction({ phrase, actor, shared, shown }: { phrase: string; actor?: Activity; shared: boolean; shown: Map<string, number> }) {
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

/** The step running now, whole: its own description, and the command or the words it is writing, selectable. */
function NowStep({ step }: { step: InboxRunStep }) {
  const raw = [step.body, step.detail].filter(Boolean).join('\n\n') || (step.description ? '' : step.label);
  return (
    <div className="ib-work-now" data-work-now="">
      <strong dir="auto">{chatAction(step)}</strong>
      {raw && <div className="ib-work-raw" dir="auto" data-work-raw="">{raw}</div>}
    </div>
  );
}

function History({ turn, now }: { turn: InboxRunSteps; now: number }) {
  const id = useId();
  // The step still open is read above the list, so the list holds what came before it.
  const current = turn.steps.findLast((step) => step.end === undefined);
  const before = current ? { ...turn, count: turn.count - 1, steps: turn.steps.filter((step) => step !== current) } : turn;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = ref.current?.querySelector('ol');
    if (list) list.scrollTop = list.scrollHeight;
  }, []);
  // The agent's own checklist (Antigravity's update_steps, an ACP plan), in its order.
  const plan = planSteps(turn);
  return (
    <div className="ib-work-history" ref={ref}>
      {current && <NowStep step={current} />}
      {plan.length > 0 && (
        <ul className="ib-work-plan" data-work-plan="">
          {plan.map((item, i) => (
            <li key={`${i}:${item.step}`} data-step-status={item.status}><StepGlyph status={item.status} size={12} /><span dir="auto">{item.step}</span></li>
          ))}
        </ul>
      )}
      {before.count > 0 && <><strong>Recent actions</strong><StepList steps={before} now={now} id={id} /></>}
    </div>
  );
}

function Goal({ list, edge, time, more }: { list: InboxStepsWire; edge: EdgeLine; time: string | null; more: number }) {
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
      {time && <span className="ib-work-time">{time}</span>}
    </span>
  );
}

export function WorkLine({ run, machine, pending, workers, fallback = 'Working', onPanelOpen, ...props }: WorkLineProps) {
  const [open, setOpen] = useState(false);
  const opened = useRef({ open, onPanelOpen });
  opened.current = { open, onPanelOpen };
  const onOpen = (next: boolean) => {
    setOpen(next);
    opened.current.onPanelOpen?.(next);
  };
  useEffect(() => () => {
    if (opened.current.open) opened.current.onPanelOpen?.(false);
  }, []);
  // `quiet`: its session works in other open threads too, so what it does now is no one thread's (server inbox-shared-session.ts).
  const active = !!run && run.state === 'working' && !run.quiet;
  const shared = workers?.since != null;
  const { ref, visible } = useRunVisible(active || shared);
  const subs = useThreadSubagents(shared && visible ? workers.thread : null, machine, { rows: 'live', open: null, every: false });
  const previous = useRef(new Map<string, Activity>());
  const shown = useRef(new Map<string, number>());
  const live = useMemo(() => activities(subs?.subagents ?? [], previous.current, Date.now() - (subs?.ahead ?? 0)), [subs?.subagents]);
  useLayoutEffect(() => { previous.current = live; }, [live]);
  const frame = useRunSteps(active && visible ? run.launch_id : null, machine);
  // An open panel keeps the turn after it ends, as its finished summary.
  const turn = frame && frame.steps.length && (frame.ended_at === undefined || (open && !!onPanelOpen)) ? frame : null;
  const over = turn?.ended_at !== undefined;
  const since = turn?.turn_at ?? (run?.since ? Date.parse(run.since) : workers?.since ?? null);
  const now = !active && subs ? Date.now() - subs.ahead : inboxNow(machine);
  const age = since == null || !Number.isFinite(since) ? 0 : Math.max(0, now - since);
  const [, tick] = useState(0);
  useLayoutEffect(() => {
    if ((!active && !shared) || over || !visible || since == null || !Number.isFinite(since)) return;
    const unit = age < 60_000 ? 1000 : 60_000;
    const timer = setTimeout(() => tick(n => n + 1), unit - age % unit);
    return () => clearTimeout(timer);
  }, [active, shared, over, visible, age, since]);

  const { chat } = props;
  const current = chat && turn ? latestRunStep(turn.steps) : turn?.steps.at(-1);
  // It waits on the person in its own terminal: that is the news, whatever it or a subagent did last.
  const waits = frame?.ended_at === undefined && frame?.waiting ? TERMINAL_MARK_WORDS[frame.waiting] : undefined;
  const actor = useMemo(() => pending || waits || over ? undefined : newestAction(live, current, shown.current), [pending, waits, over, live, current?.at]);
  if (!active && !pending && !shared) return <StepsButton {...props} />;
  const first = stepsButtonList(props.lists, props.answeredSince);

  // The first real snapshot replaces the generic startup text immediately.
  const reel = pending ?? turn?.turn_at ?? (shared && !subs ? 'starting' : 0);
  const phrase = pending ?? waits ?? (over && turn ? `Worked for ${took(turn.ended_at! - turn.turn_at)} · ${stepCount(turn.count)}` : null)
    ?? actor?.words ?? (current ? (chat ? chatAction : runAction)(current) : fallback);
  const elapsed = since == null || over ? '' : age < 60_000 ? `${Math.max(1, Math.floor(age / 1000))} s` : `${Math.floor(age / 60_000)} min`;
  const silence = active && !over ? inboxRunSilenceWords(run, now) : null;
  const edge = first && stepsEdgeLine(first, { now: new Date(now), answeredSince: props.answeredSince });
  // Only a coordinator's line swaps the turn's time for the step's: elsewhere the time stays beside the activity.
  const stepTime = chat && edge?.live && edge.tail;
  const description = [actor?.name, phrase, stepTime || elapsed, silence].filter(Boolean).join('. ');
  const silent = silence && <span data-run-silent="">{silence}</span>;
  const content = (
    <span className="ib-work-pair" data-silent={silence ? '' : undefined} data-goal={first ? '' : undefined}>
      {first && edge && <Goal list={first} edge={edge} time={stepTime || null} more={props.lists.length - 1} />}
      <span className="ib-work-activity">
        {!first && <span className="ib-work-dot" data-over={over ? '' : undefined} />}
        <RollingAction key={visible ? reel : 'hidden'} phrase={phrase} actor={actor} shared={shared} shown={shown.current} />
        {!stepTime && elapsed && <span className="ib-work-meta">{elapsed}</span>}
        {!chat && silent}
      </span>
      {chat && silent}
    </span>
  );
  // A coordinator's chat: now in plain words, the checklist, then what came before (ChatWork.tsx).
  const panel = chat && (turn || actor)
    ? (list: React.ReactNode) => <ChatTurn turn={turn} now={now} actor={actor} thread={workers?.thread} machine={machine}>{list}</ChatTurn> : undefined;
  const history = turn && <History turn={turn} now={now} />;
  return (
    <span ref={ref} className="ib-work-line" data-run-steps={turn ? '' : undefined}>
      {first ? <StepsButton {...props} work={{ content, description, panel, onOpen }} /> : turn || panel ? (
        <StepsPopover
          open={open}
          onOpenChange={onOpen}
          trigger={(button, open) => (
            <Popover.Trigger ref={button} className="ib-work-button" data-run-steps-reel=""
              aria-label={open ? 'Hide actions' : 'Show actions'} aria-description={description}>
              {content}
            </Popover.Trigger>
          )}
          list={() => panel ? panel(null) : history}
          chat={chat}
        />
      ) : content}
    </span>
  );
}
