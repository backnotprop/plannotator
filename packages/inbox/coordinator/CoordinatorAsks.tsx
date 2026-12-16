import { memo, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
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
import { useLinkRow, type AskLinks } from './askLinks';
import type { CoordinatorLines } from './useCoordinatorLines';
import { VisibleRows, type RowPlace } from './VisibleRows';

/** Said to a screen reader only: the icon says it on screen (the person, 2026-12-14). */
const labels = { 'in-progress': 'In progress', open: 'Open', complete: 'Complete' };
const icons = { 'in-progress': 'doing', open: 'todo', complete: 'done' } as const;

interface Props {
  /** The coordinator's id: its asks' details are read by it. */
  coordinator: string;
  asks: readonly InboxCoordinatorAsk[];
  threads: CoordinatorLines['byId'];
  links: AskLinks;
  onJump: (message: string, key: string) => void;
  jumpToAsks?: React.Ref<() => void>;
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
 * One ask, ending with the agent of the first thread working on it (askLinks.ts lights them). Its tooltip is the whole
 * name and those threads, then the coordinator's details of it, which a screen reader hears as the row's description. A
 * row whose whole name shows, with neither, has none (the person, 2026-12-15: one saying the same is redundant).
 */
const AskRow = memo(function AskRow({ coordinator, ask, threads, links, activity, selected, onPress, place }: Pick<Props, 'coordinator' | 'threads' | 'links'> & { ask: InboxCoordinatorAsk; activity: ReturnType<typeof workerActivity>; selected: boolean; onPress: (ask: InboxCoordinatorAsk) => void; place: RowPlace }) {
  const row = useRef<HTMLButtonElement>(null);
  const link = useLinkRow(links, 'ask', ask.key, row);
  const { text, read } = useAskDetails(coordinator, ask, row);
  const describedBy = useId();
  const now = useRelativeClock(!!activity?.at);
  const age = activity?.at && `Last worker activity ${relativeWords(activity.at, now)}`;
  const workers = (ask.threads ?? []).flatMap((id) => threads.get(id) ?? []);
  const host = workers[0]?.thread.agent?.app ?? workers[0]?.thread.agent?.host;
  const names = workers.map((w) => titleOf(w.row)).join(', ');
  const title = names ? `${ask.name} · ${names}` : ask.name;
  return (
    <li ref={place.ref} aria-posinset={place.at} aria-setsize={place.of}>
      {/* Only when it says more than the row does: details, the threads' names, or a name that is cut. */}
      <Tip align="start" wide={false} when={(el) => Boolean(ask.details_at || names) || isTextCut(el.querySelector('.ib-co-askrow-name'))}
        content={<div className="ib-co-asktip" data-co-asktip="" dir="auto"><div className="ib-co-asktip-name">{title}</div>{age && <div>{age}</div>}{text && <div className="ib-co-asktip-text">{text}</div>}</div>}>
        <button ref={row} type="button" className="ib-co-askrow" data-co-ask={ask.key} data-co-link={link} data-state={ask.state} data-stuck={activity?.stuck || undefined}
          data-selected={selected || undefined} aria-describedby={text ? describedBy : undefined}
          onPointerEnter={read} onFocus={read} onClick={() => onPress(ask)}>
          <StepIcon status={icons[ask.state]} />
          <span className="ib-co-askrow-name" dir="auto">{ask.name}</span>
          <span className="ib-sr">{`, ${labels[ask.state]}`}{names ? `, ${names}` : ''}</span>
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
 * What is unfinished on top (open and in progress alike), what is done under it, each newest first by when the person
 * asked (the person, 2026-12-15: "the primary sort is, is it done yet or is it still open? Open at the top"), so an ask
 * that finishes moves down to its place among the done ones. Each opens a goal tab. Each reads as a worker row
 * above it: one line cut with an ellipsis, its icon and no state word; the heading as Working's, folding on a press as Done does, but open at first: these are the person's own requests.
 */
export function CoordinatorAsks({ jumpToAsks, coordinator, asks, threads, links, onJump }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  const [open, setOpen] = useState(true);
  const [onlyStuck, setOnlyStuck] = useState(false);
  const [query, setQuery] = useState('');
  const [pictures, setPictures] = useState(false);
  const [doneOnly, setDoneOnly] = useState(false);
  const heading = useRef<HTMLButtonElement>(null);
  useImperativeHandle(jumpToAsks, () => () => {
    setOpen(true);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      // Move just the thread list. scrollIntoView also scrolls the dock, taking the phone's Chat button with it.
      const section = heading.current?.closest('.ib-co-asks');
      const list = section?.closest('.ib-co-scroll');
      if (list && section) list.scrollTop += section.getBoundingClientRect().top - list.getBoundingClientRect().top;
    });
  }, []);
  // A message id is `msg_<ulid>`: its order is the order the messages were written. Requests of one message keep log order.
  const listed = useMemo(() => {
    const done = (ask: InboxCoordinatorAsk) => Number(ask.state === 'complete');
    return [...asks].sort((a, b) => done(a) - done(b) || (a.message_id < b.message_id ? 1 : a.message_id > b.message_id ? -1 : 0));
  }, [asks]);
  const activity = useMemo(() => new Map(asks.map(ask => [ask.key, workerActivity(ask, threads)])), [asks, threads]);
  const stuck = useMemo(() => listed.filter(ask => activity.get(ask.key)?.stuck), [listed, activity]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (onlyStuck ? stuck : listed).filter(a => (!pictures || a.result?.media.length) && (!doneOnly || a.state === 'complete') && a.name.toLowerCase().includes(term));
  }, [onlyStuck, stuck, listed, doneOnly, pictures, query]);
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
        <button ref={heading} type="button" className="ib-co-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          Goals <GoalsDone asks={asks} />
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={open ? 'chevD' : 'chevR'} size={12} /></span>
        </button>
        {(onlyStuck || stuck.length > 0) && (
          <button type="button" className="ib-co-btn ib-co-quiet" aria-pressed={onlyStuck} data-co-stuck-asks=""
            aria-label={`All workers stuck, ${plural(stuck.length, 'goal')}`}
            onClick={() => { setDoneOnly(false); setOnlyStuck(!onlyStuck); setOpen(true); }}>
            All workers stuck <span className="ib-co-n">{stuck.length}</span>
          </button>
        )}
      </h3>
      {open && (asks.length > 10 || query || doneOnly || pictures) && <div className="ib-goal-find">
        <input type="search" aria-label="Find goals" placeholder="Find goals" value={query} onChange={e => setQuery(e.target.value)} />
        <button type="button" className="ib-co-btn ib-co-quiet" aria-pressed={doneOnly}
          onClick={() => { setOnlyStuck(false); setDoneOnly(!doneOnly); }}>Done</button>
        {(pictures || asks.some(ask => ask.result?.media.length)) && <button type="button" className="ib-co-btn ib-co-quiet" aria-pressed={pictures}
          onClick={() => setPictures(!pictures)}>Pictures</button>}
      </div>}
      {open && !filtered.length && <p className="ib-co-empty">{onlyStuck && !stuck.length ? 'No goals have all workers stuck.' : 'No matching goals.'}</p>}
      {/* The window's tooltips close as the pointer leaves the row; these stay while it is on them, so long details scroll. */}
      <TooltipProvider delayDuration={TIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}>
        {open && (
          <ul>
            <VisibleRows items={filtered} idOf={keyOf} listed={links.asksListed}>
              {(ask, place) => <AskRow coordinator={coordinator} ask={ask} activity={activity.get(ask.key) ?? null} threads={threads} links={links} selected={selected?.key === ask.key} onPress={press} place={place} />}
            </VisibleRows>
          </ul>
        )}
      </TooltipProvider>
    </section>
  );
}
