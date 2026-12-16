import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { TooltipProvider, TOOLTIP_SKIP_DELAY_MS } from '@plannotator/ui/components/Tooltip';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { placeOf } from '../agents/places';
import { HostMark, Icon } from '../icons';
import { titleOf } from '../components/rowParts';
import { isTextCut, Tip, TIP_DELAY_MS } from '../components/Tip';
import { useAskDetails } from './askDetails';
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
  onJump: (message: string, key: string) => void;
}

/** Every thread working on it is stuck. */
function allStuck(ask: InboxCoordinatorAsk, threads: Props['threads']) {
  if (ask.state === 'complete' || !ask.threads?.length) return false;
  return ask.threads.every((id) => {
    const line = threads.get(id);
    // A worker missing from this read could be making progress on another computer. One in Quiet counts nowhere.
    return line?.place.group === 'stuck' && !line.entry.quiet_at;
  });
}

/**
 * One ask, ending with the agent of the first thread working on it. Its tooltip is the whole name
 * and those threads, then the coordinator's details of it, which a screen reader hears as the row's description. A
 * row whose whole name shows, with neither, has none (the person, 2026-12-15: one saying the same is redundant).
 */
const AskRow = memo(function AskRow({ coordinator, ask, threads, stuck, selected, onPress, place }: Pick<Props, 'coordinator' | 'threads'> & { ask: InboxCoordinatorAsk; stuck: boolean; selected: boolean; onPress: (ask: InboxCoordinatorAsk) => void; place: RowPlace }) {
  const row = useRef<HTMLButtonElement>(null);
  const { text, read } = useAskDetails(coordinator, ask, row);
  const describedBy = useId();
  const workers = (ask.threads ?? []).flatMap((id) => threads.get(id) ?? []);
  const host = workers[0]?.thread.agent?.app ?? workers[0]?.thread.agent?.host;
  const names = workers.map((w) => titleOf(w.row)).join(', ');
  const title = names ? `${ask.name} · ${names}` : ask.name;
  return (
    <li ref={place.ref} aria-posinset={place.at} aria-setsize={place.of}>
      {/* Only when it says more than the row does: details, the threads' names, or a name that is cut. */}
      <Tip align="start" wide={false} when={(el) => Boolean(ask.details_at || names) || isTextCut(el.querySelector('.ib-co-askrow-name'))}
        content={<div className="ib-co-asktip" data-co-asktip="" dir="auto"><div className="ib-co-asktip-name">{title}</div>{text && <div className="ib-co-asktip-text">{text}</div>}</div>}>
        <button ref={row} type="button" className="ib-co-askrow" data-co-ask={ask.key} data-state={ask.state} data-stuck={stuck || undefined}
          data-selected={selected || undefined} aria-describedby={text ? describedBy : undefined}
          onPointerEnter={read} onFocus={read} onClick={() => onPress(ask)}>
          <StepIcon status={icons[ask.state]} />
          <span className="ib-co-askrow-name" dir="auto">{ask.name}</span>
          <span className="ib-sr">{`, ${labels[ask.state]}`}{names ? `, ${names}` : ''}</span>
          {stuck && <span className="ib-co-ask-stuck"><span className="ib-sr">All workers </span>Stuck</span>}
          <span className="ib-co-agent">{host && <HostMark host={host} place={placeOf(workers[0]?.thread.agent)} />}</span>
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
export function CoordinatorAsks({ coordinator, asks, threads, onJump }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  const [open, setOpen] = useState(true);
  // A message id is `msg_<ulid>`: its order is the order the messages were written. Requests of one message keep log order.
  const listed = useMemo(() => {
    const done = (ask: InboxCoordinatorAsk) => Number(ask.state === 'complete');
    return [...asks].sort((a, b) => done(a) - done(b) || (a.message_id < b.message_id ? 1 : a.message_id > b.message_id ? -1 : 0));
  }, [asks]);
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
      </h3>
      {/* The window's tooltips close as the pointer leaves the row; these stay while it is on them, so long details scroll. */}
      <TooltipProvider delayDuration={TIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}>
        {open && (
          <ul>
            <VisibleRows items={listed} idOf={keyOf}>
              {(ask, place) => <AskRow coordinator={coordinator} ask={ask} stuck={allStuck(ask, threads)} threads={threads} selected={selected?.key === ask.key} onPress={press} place={place} />}
            </VisibleRows>
          </ul>
        )}
      </TooltipProvider>
    </section>
  );
}
