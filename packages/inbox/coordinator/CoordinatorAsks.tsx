import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { TooltipProvider, TOOLTIP_SKIP_DELAY_MS } from '@plannotator/ui/components/Tooltip';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { gridStretch } from '../../shared/inbox/grid';
import { plural } from '../format';
import { relativeTime, relativeWords, useRelativeClock } from '../relativeTime';
import { placeOf } from '../agents/places';
import { HostMark, Icon } from '../icons';
import { titleOf } from '../components/rowParts';
import { isTextCut, Tip, TIP_DELAY_MS } from '../components/Tip';
import { useAskDetails } from './askDetails';
import type { CoordinatorLines } from './useCoordinatorLines';
import { VisibleRows, type RowPlace } from './VisibleRows';
import { goalKind, goalOrder, type GoalKind } from './goalOrder';

/** Said to a screen reader only: the icon says it on screen (the person, 2026-12-14). */
const labels: Record<GoalKind, string> = { doing: 'In progress', todo: 'Not started', paused: 'Paused', done: 'Shipped' };

/** Paused on purpose: a ring with two bars, grey so it never reads as the half circle (the person, 2026-12-16). */
function PausedIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="pn-space-icon ib-co-askpaused">
      <circle cx="8" cy="8" r="7.375" stroke="currentColor" strokeWidth="1.25" />
      <path d="M6.5 5.5V10.5M9.5 5.5V10.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

function GoalIcon({ kind }: { kind: GoalKind }) {
  return kind === 'paused' ? <PausedIcon /> : <StepIcon status={kind} />;
}

interface Props {
  /** The coordinator's id: its asks' details are read by it. */
  coordinator: string;
  asks: readonly InboxCoordinatorAsk[];
  threads: CoordinatorLines['byId'];
  onJump: (message: string, key: string) => void;
}

/** Same movement as the worker rows. A nudge alone never advances the clock. */
function workerActivity(ask: InboxCoordinatorAsk, threads: Props['threads']) {
  if (ask.state === 'complete' || !ask.threads?.length) return null;
  let moved = 0;
  let stuck = true;
  for (const id of ask.threads) {
    const line = threads.get(id);
    // A worker missing from this read could be making progress on another computer.
    if (!line) return null;
    const t = line.thread;
    const last = gridStretch({
      // A row from an older linked computer may leave these out; one row must never blank the panel.
      created_at: t.created_at, last_agent_at: t.last_agent_at ?? null, sent: t.sent ?? null, pulls: t.pulls ?? [],
      steps_at: t.steps?.at ?? null, nudge: t.nudge?.last ?? null,
    }, 0);
    moved = Math.max(moved, last.moved);
    // One in Quiet counts nowhere.
    if (line.place.group !== 'stuck' || line.entry.quiet_at) stuck = false;
  }
  return { stuck, at: moved ? new Date(moved).toISOString() : null };
}

/**
 * One ask, ending with the agent of the first thread working on it. Its tooltip is the whole name
 * and those threads, then the coordinator's details of it, which a screen reader hears as the row's description. A
 * row whose whole name shows, with neither, has none (the person, 2026-12-15: one saying the same is redundant).
 */
const AskRow = memo(function AskRow({ coordinator, ask, threads, activity, selected, onPress, place }: Pick<Props, 'coordinator' | 'threads'> & { ask: InboxCoordinatorAsk; activity: ReturnType<typeof workerActivity>; selected: boolean; onPress: (ask: InboxCoordinatorAsk) => void; place: RowPlace }) {
  const row = useRef<HTMLButtonElement>(null);
  const { text, read } = useAskDetails(coordinator, ask, row);
  const describedBy = useId();
  const now = useRelativeClock(!!activity?.at);
  const age = activity?.at && `Last worker activity ${relativeWords(activity.at, now)}`;
  const workers = (ask.threads ?? []).flatMap((id) => threads.get(id) ?? []);
  const host = workers[0]?.thread.agent?.app ?? workers[0]?.thread.agent?.host;
  const names = workers.map((w) => titleOf(w.row)).join(', ');
  const title = names ? `${ask.name} · ${names}` : ask.name;
  const kind = goalKind(ask);
  const paused = ask.paused && `Paused ${new Date(ask.paused.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}: ${ask.paused.why}`;
  return (
    <li ref={place.ref} aria-posinset={place.at} aria-setsize={place.of}>
      {/* Only when it says more than the row does: details, the threads' names, or a name that is cut. */}
      <Tip align="start" wide={false} when={(el) => Boolean(ask.details_at || names || paused) || isTextCut(el.querySelector('.ib-co-askrow-name'))}
        content={<div className="ib-co-asktip" data-co-asktip="" dir="auto"><div className="ib-co-asktip-name">{title}</div>{paused && <div data-co-askpaused="">{paused}</div>}{age && <div>{age}</div>}{text && <div className="ib-co-asktip-text">{text}</div>}</div>}>
        <button ref={row} type="button" className="ib-co-askrow"  data-co-ask={ask.key} data-state={ask.state} data-kind={kind} data-stuck={activity?.stuck || undefined}
          data-selected={selected || undefined} aria-describedby={text ? describedBy : undefined}
          onPointerEnter={read} onFocus={read} onClick={() => onPress(ask)}>
          <GoalIcon kind={kind} />
          <span className="ib-co-askrow-name" dir="auto">{ask.name}</span>
          <span className="ib-sr">{`, ${labels[kind]}`}{paused ? `, ${ask.paused!.why}` : ''}{names ? `, ${names}` : ''}</span>
          {!!ask.result?.media.length && <span className="ib-goal-photo"><Icon name="photo" size={14} /><span className="ib-sr">With pictures</span></span>}
          {activity?.stuck && <span className="ib-co-ask-stuck"><span className="ib-sr">All workers </span>Stuck</span>}
          <span className="ib-co-agent">{host && <HostMark host={host} place={placeOf(workers[0]?.thread.agent)} />}</span>
          {activity?.at && <time data-co-moved="" dateTime={activity.at} aria-label={age || undefined}>{relativeTime(activity.at, now)}</time>}
        </button>
      </Tip>
      {text && <span id={describedBy} hidden>{text}</span>}
    </li>
  );
});

const keyOf = (ask: InboxCoordinatorAsk) => ask.key;

/** "80 of 112": the goals done, of all of them (the person, 2026-12-15: "it might just say 80 out of 112"). */
export function GoalsDone({ asks }: { asks: readonly InboxCoordinatorAsk[] }) {
  return <span className="ib-co-n">{asks.filter((ask) => ask.state === 'complete').length} of {asks.length}<span className="ib-sr"> done</span></span>;
}

/**
 * In progress, not started, paused, shipped, each most recent first and with no labels: the icon says which (goalOrder.ts;
 * the person, 2026-12-16: "Until it's shipped it's in progress. Once it's shipped, it's done. If it's paused, it's paused.
 * If it's not started, it's not started"). Each opens a goal tab. Each reads as a worker row
 * above it: one line cut with an ellipsis, its icon and no state word; the heading as Working's, folding on a press as Done does, but open at first: these are the person's own requests.
 */
export function CoordinatorAsks({ coordinator, asks, threads, onJump }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  const [open, setOpen] = useState(true);
  const [onlyStuck, setOnlyStuck] = useState(false);
  const activity = useMemo(() => new Map(asks.map(ask => [ask.key, workerActivity(ask, threads)])), [asks, threads]);
  // The person's order: in progress, not started, paused, shipped; each most recent first (goalOrder.ts).
  const listed = useMemo(() => goalOrder(asks, (ask) => {
    const at = activity.get(ask.key)?.at;
    return at ? Date.parse(at) : null;
  }), [asks, activity]);
  const stuck = useMemo(() => listed.filter(ask => activity.get(ask.key)?.stuck), [listed, activity]);
  const shown = onlyStuck ? stuck : listed;
  // The same function for every row and draw, so a change of one ask draws that row alone.
  const jump = useRef(onJump);
  useEffect(() => { jump.current = onJump; }, [onJump]);
  const press = useCallback((ask: InboxCoordinatorAsk) => { select(ask); jump.current(ask.message_id, ask.key); }, []);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => select(null), 1800);
    return () => clearTimeout(timer);
  }, [selected]);

  return (
    <section className="ib-co-asks" aria-label="Goals">
      <h3 className="ib-co-gh">
        <button type="button" className="ib-co-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          Goals <GoalsDone asks={asks} />
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={open ? 'chevD' : 'chevR'} size={12} /></span>
        </button>
        {(onlyStuck || stuck.length > 0) && (
          <button type="button" className="ib-co-btn ib-co-quiet" aria-pressed={onlyStuck} data-co-stuck-asks=""
            aria-label={`All workers stuck, ${plural(stuck.length, 'goal')}`}
            onClick={() => { setOnlyStuck(!onlyStuck); setOpen(true); }}>
            All workers stuck <span className="ib-co-n">{stuck.length}</span>
          </button>
        )}
      </h3>
      {open && !shown.length && <p className="ib-co-empty">No goals have all workers stuck.</p>}
      {/* The window's tooltips close as the pointer leaves the row; these stay while it is on them, so long details scroll. */}
      <TooltipProvider delayDuration={TIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}>
        {open && (
          <ul>
            <VisibleRows items={shown} idOf={keyOf}>
              {(ask, place) => <AskRow coordinator={coordinator} ask={ask} activity={activity.get(ask.key) ?? null} threads={threads} selected={selected?.key === ask.key} onPress={press} place={place} />}
            </VisibleRows>
          </ul>
        )}
      </TooltipProvider>
    </section>
  );
}
