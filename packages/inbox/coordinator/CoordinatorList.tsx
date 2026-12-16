import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { InboxCoordinator, InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { agentAppWords, AgentPlaceName, agentPlaceWords, PlacedHostMark } from '../agents/AgentPlace';
import type { MachinePlace } from './machinePlaces';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { rowTimeIso } from '../rowDelivery';
import { SimilarName, similarNames, type NameParts } from '../similarNames';
import { titleOf } from '../components/rowParts';
import { useAskLinks, useLinkRow, type AskLinks } from './askLinks';
import { CoordinatorAsks } from './CoordinatorAsks';
import { CoordinatorMark, GROUP_WORDS } from './CoordinatorMark';
import { coordinatorFocus, linkHandlers, POINT_FRESH_MS, POINT_SHOWN_MS, useCoordinatorMarks } from './coordinatorFocus';
import { useRowSteps } from './coordinatorStepChanges';
import { heldEntries, panelGroups, type CoordinatorLine, type CoordinatorLines } from './useCoordinatorLines';
import { CoordinatorPeek, OpenThread } from './CoordinatorPeek';
import { VisibleRows, type RowPlace } from './VisibleRows';
import { inboxWaitingWords } from '@plannotator/core/inbox-waiting';
import { useRelativeClock } from '../relativeTime';
import { SubagentRow, type SubagentLine } from '../parts/SubagentRow';
import type { PanelSubagents } from './panelSubagents';

const NO_ASKS: readonly InboxCoordinatorAsk[] = [];
const NO_NAMES: readonly string[] = [];

/** The tooltip: project, the agent's app and what it runs in, its place, PR and time, the line's quiet facts. */
export function lineTip(line: CoordinatorLine): string {
  return [line.row.snoozed && 'Snoozed in Inbox', line.row.project?.name, agentAppWords(line.thread.agent), agentPlaceWords({ agent: line.thread.agent, machine: line.machine }), line.place.pr, shortTime(rowTimeIso(line.row))].filter(Boolean).join(' · ');
}

interface PeekProps {
  /** This row's peek is the open one. */
  peekOpen: boolean;
  history?: (line: CoordinatorLine) => React.ReactNode;
  onPeek: (thread: string | null) => void;
}

/** In the open details and the row’s accessible name: why it waits or is stuck, when its status line does not say it. */
function reasonOf(line: CoordinatorLine): string | null {
  const why = line.place.group === 'needs_you' || line.place.group === 'stuck' ? line.place.why : null;
  return why !== (line.entry.status_line?.text ?? null) ? why : null;
}

type Worker = CoordinatorLine | SubagentLine;
const idOf = (line: Worker) => line.id;
const NO_JUMP = () => {};

/**
 * "Waiting on <what> · 8 min" while the thread's agent is at rest but background work it started still runs. On the
 * window's one shared clock (no timer per row), and only while it waits.
 */
function useWaitingLine(row: CoordinatorLine['row']): string | null {
  const now = useRelativeClock(!!row.waiting_on);
  return row.waiting_on ? inboxWaitingWords(row.waiting_on, now).long : null;
}

const Row = memo(function Row({ line, parts, onOpen, history, peekOpen, onPeek, asks, links, place }: { line: CoordinatorLine; parts?: NameParts; onOpen: (thread: string) => void; asks: readonly string[]; links: AskLinks; place: RowPlace } & PeekProps) {
  const marks = useCoordinatorMarks(line.id);
  const status = line.entry.status_line?.text ?? null;
  const agent = line.thread.agent;
  const count = line.place.steps ? `${line.place.steps.done}/${line.place.steps.total}` : '';
  const progress = useRowSteps(line.id, count, peekOpen);
  const peekId = `ib-co-peek-${useId()}`;
  const main = useRef<HTMLButtonElement>(null);
  const link = useLinkRow(links, 'thread', line.id, main);
  const title = titleOf(line.row);
  // A long list takes the row away once it is far out of view; the pointer is not over it then.
  useEffect(() => () => coordinatorFocus.leave(line.id), [line.id]);
  const waiting = useWaitingLine(line.row);
  const reason = reasonOf(line);
  const detail = reason ?? waiting;
  return (
    <li
      ref={place.ref}
      aria-posinset={place.at}
      aria-setsize={place.of}
      className="ib-co-li"
      data-co-link={link}
      data-co-open={peekOpen ? '' : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !peekOpen) return;
        e.stopPropagation();
        onPeek(null);
        main.current?.focus();
      }}
      {...linkHandlers(line.id)}
    >
      <button
        ref={main}
        type="button"
        className="ib-co-row"
        data-co-row={line.id}
        data-co-group={line.place.group}
        title={parts ? [title, lineTip(line)].join(' · ') : lineTip(line)}
        aria-expanded={peekOpen}
        aria-controls={peekOpen ? peekId : undefined}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          onPeek(peekOpen ? null : line.id);
        }}
        {...marks}
      >
        <span className="ib-co-l1">
          <CoordinatorMark mark={line.place.mark} seed={line.id} />
          <span className="ib-co-name" dir="auto">
            <SimilarName name={title} parts={parts} />
          </span>
          {status && (
            <span className="ib-co-status" dir="auto">
              {status}
            </span>
          )}
          {line.row.snoozed && <span className="ib-co-snoozed" aria-label="Snoozed in Inbox"><Icon name="clock" size={13} /></span>}
          {asks.length > 0 && <>
            <span className="ib-co-askn" title={`Goals: ${asks.join(', ')}`} aria-hidden="true">{asks.length}</span>
            <span className="ib-sr">{`, Goals: ${asks.join(', ')}`}</span>
          </>}
          <AgentPlaceName agent={agent} machine={line.machine} />
          {/* Two fixed columns at the row's end, so every agent mark and every count sits on one edge. */}
          <span className="ib-co-agent"><PlacedHostMark agent={agent} machine={line.machine} /></span>
          <span className="ib-co-steps">{progress.count}</span>
        </span>
        {detail && <span className="ib-sr" data-co-waiting={!reason ? '' : undefined} dir="auto">{detail}</span>}
      </button>
      {peekOpen && (
        <CoordinatorPeek
          id={peekId}
          threadId={line.id}
          progress={progress}
        >
          {detail && <div className="ib-co-reason" dir="auto">{detail}</div>}
          {!history && <div className="ib-co-actions"><OpenThread line={line} onOpen={() => onOpen(line.id)} /></div>}
          {history?.(line)}
        </CoordinatorPeek>
      )}
    </li>
  );
});

/** A fresh point (set in the last ten seconds, and not shown yet): its row scrolls into view and fills briefly. */
export function usePointed(coordinator: InboxCoordinator | null, root: React.RefObject<HTMLElement | null>) {
  const shown = useRef<string | null>(null);
  const at = coordinator?.pointed?.at ?? null;
  const thread = coordinator?.pointed?.thread_id ?? null;
  useEffect(() => {
    if (!at || !thread || shown.current === at) return;
    shown.current = at;
    const when = Date.parse(at);
    if (!Number.isFinite(when) || Math.abs(Date.now() - when) > POINT_FRESH_MS) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-co-row="${CSS.escape(thread)}"]`);
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const show = () => row?.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    // In a long list (VisibleRows.tsx) the row is drawn wherever the view is; a frame later the blanks before it are measured.
    const frame = row?.closest('[aria-setsize]') ? requestAnimationFrame(show) : null;
    if (frame === null) show();
    coordinatorFocus.point(thread);
    const timer = setTimeout(() => coordinatorFocus.unpoint(thread), POINT_SHOWN_MS);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      clearTimeout(timer);
      coordinatorFocus.unpoint(thread);
    };
  }, [at, thread, root]);
}

type PanelGroup = { group: CoordinatorLines['groups'][number]['group']; lines: readonly { id: string }[] };

/** Keep long histories out of the DOM while folded. A fresh point opens just the group it is in. */
export function WorkerGroup({ group, lines, children, point, revealDone }: PanelGroup & {
  revealDone?: boolean;
  children: React.ReactNode;
  point?: InboxCoordinator['pointed'];
}) {
  const folds = group === 'done' || group === 'quiet';
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (revealDone) setExpanded(true); }, [revealDone]);
  const [seen, setSeen] = useState<string | null>(null);
  if (folds && point && point.at !== seen && lines.some((l) => l.id === point.thread_id)) {
    setSeen(point.at);
    if (Math.abs(Date.now() - Date.parse(point.at)) <= POINT_FRESH_MS) setExpanded(true);
  }
  const label = GROUP_WORDS[group];
  const title = <>{label} <span className="ib-co-n">{lines.length}</span></>;
  return (
    <section className="ib-co-group" aria-label={label} data-co-group-of={group} data-co-fold={folds || undefined}>
      {folds ? (
        <h3 className="ib-co-gh"><button type="button" className="ib-co-fold" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {/* In the Threads panel the heading reads as the others (the person, 2026-12-14): no chevron before it, a
              small one after the count while pointed at or focused (coordinator.css `.ib-co-fold-ic`). */}
          {title}
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={expanded ? 'chevD' : 'chevR'} size={12} /></span>
        </button></h3>
      ) : <h3 className="ib-co-gh">{title}</h3>}
      {(!folds || expanded) && <ul>{children}</ul>}
    </section>
  );
}

interface ListProps {
  review?: import('./useReview').Review;
  showWorkers?: number;
  coordinator: InboxCoordinator;
  lines: CoordinatorLines;
  /** Its own subagents: workers as its threads are. None while one place's threads are picked that is not the coordinator's. */
  subagents?: PanelSubagents;
  selectedPlace?: MachinePlace;
  onOpen: (thread: string) => void;
  onJumpToAsk?: (message: string, key: string) => void;
  /** A worker’s question or file lives in the conversation, outside the goal tabs. */
  onJumpToMessage?: (message: string) => void;
  jumpToAsks?: React.Ref<() => void>;
  history?: PeekProps['history'];
}

export function CoordinatorList({ review, showWorkers, jumpToAsks, selectedPlace, coordinator, lines, subagents, onOpen, onJumpToAsk, onJumpToMessage, history }: ListProps) {
  const root = useRef<HTMLElement>(null);
  usePointed(coordinator, root);
  // One peek open at a time: opening another closes the first.
  const [peek, setPeek] = useState<string | null>(null);
  const openSubagent = subagents?.setOpen;
  const onPeek = useCallback((thread: string | null) => {
    setPeek(thread);
    openSubagent?.(null);
  }, [openSubagent]);
  const onPeekSubagent = useCallback((id: string | null) => {
    setPeek(id);
    openSubagent?.(id);
  }, [openSubagent]);
  const kindOf = useCallback((line: Worker) => (line.id === peek ? 'open' : 'one'), [peek]);
  const [search, setSearch] = useState('');
  const [highlight, setHighlight] = useState(false);
  const subs = subagents?.lines;
  useEffect(() => {
    if (!showWorkers) return;
    setSearch('');
    setHighlight(true);
    const frame = requestAnimationFrame(() => {
      const scroll = root.current?.querySelector('.ib-co-scroll');
      if (scroll) scroll.scrollTop = 0;
    });
    const timer = setTimeout(() => setHighlight(false), 4000);
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); };
  }, [showWorkers]);
  const groups = useMemo(() => {
    const here = (all: readonly CoordinatorLine[]) => (selectedPlace ? all.filter((line) => selectedPlace.threads.has(line.id)) : all);
    if (subs?.length) {
      const term = search.trim().toLocaleLowerCase();
      const all: Worker[] = [...here(lines.lines), ...subs];
      return panelGroups<Worker>(term ? all.filter(line => ('sub' in line ?
        [line.sub.name, line.of, line.sub.type] : [titleOf(line.row)]).some(word => word?.toLocaleLowerCase().includes(term))) : all);
    }
    return selectedPlace ? lines.groups.flatMap(({ group, lines }) => (here(lines).length ? [{ group, lines: here(lines) }] : [])) : lines.groups;
  }, [lines, subs, selectedPlace, search]);
  const names = useMemo(() => similarNames(lines.lines.map(({ id, row }) =>
    ({ id, name: titleOf(row), project: row.project?.name }))), [lines.lines]);
  const asks = coordinator.asks ?? NO_ASKS;
  const asksOn = useMemo(() => {
    const names = new Map<string, string[]>();
    for (const ask of asks) for (const thread of ask.threads ?? []) {
      const on = names.get(thread);
      if (on) on.push(ask.name);
      else names.set(thread, [ask.name]);
    }
    return names;
  }, [asks]);
  const links = useAskLinks(root, asks);
  return (
    <aside ref={root} className="ib-co-side" aria-label="Threads" data-coordinator-list="" data-sub-highlight={highlight || undefined} {...links.handlers}>
      <div className="ib-co-sidehead">
        <h2>Threads</h2>
        <span className="ib-co-n">{lines.lines.length + (subs?.length ?? 0)}</span>
      </div>
      {!!subs?.length && (subs.length + lines.lines.length > 5 || search) && (
        <input type="search" className="ib-sub-search" placeholder="Find a worker" aria-label="Find a worker" value={search}
          onChange={e => setSearch(e.target.value)} />
      )}
      <div className="ib-co-scroll"><div className="ib-co-rows">
        {search && !groups.length && <p className="ib-co-empty">No matching workers</p>}
        {/* Holding none: one quiet line, as a Board lane with no cards says so (`ib-lane-empty`). */}
        {heldEntries(coordinator).length === 0 && !subs?.length && (
          <p className="ib-co-empty" data-co-empty="">
            Threads this coordinator starts or takes on show here.
          </p>
        )}
        {review && !search && !selectedPlace && (review.groups.waiting.length + review.groups.fresh.length > 0) &&
          <section className="ib-co-group" aria-label="Review" data-co-group-of="review">
            <h3 className="ib-co-gh"><button type="button" className="ib-co-fold" onClick={() => review.show(true, 'wall')}>
              Review <span className="ib-co-n">{review.groups.waiting.length + review.groups.fresh.length}</span>
            </button></h3>
            <ul>{[...review.groups.waiting, ...review.groups.fresh].slice(0, 6).map(item =>
              <li key={item.key}><button type="button" className="ib-review-entry" title={item.list?.why} onClick={() => review.select(item)}>
                <span aria-hidden="true" /><b dir="auto">{item.title}</b>
              </button></li>)}</ul>
          </section>}
        {groups.map(({ group, lines: inGroup }) => (
          <WorkerGroup key={group} group={group} lines={inGroup} point={coordinator.pointed} revealDone={!!search || (highlight && !!subs?.some(s => s.place.group === 'done'))}>
            <VisibleRows items={inGroup} idOf={idOf} kindOf={kindOf} keep={[peek, coordinator.pointed?.thread_id]} listed={links.threadsListed}>
              {(line, place) => 'sub' in line
                ? <SubagentRow sign line={line} held={peek === line.id ? subagents!.held : null} place={place} onPeek={onPeekSubagent} onJump={onJumpToMessage ?? NO_JUMP} />
                : <Row line={line} parts={names.get(line.id)} history={history} onOpen={onOpen} peekOpen={peek === line.id} onPeek={onPeek} asks={asksOn.get(line.id) ?? NO_NAMES} links={links} place={place} />}
            </VisibleRows>
          </WorkerGroup>
        ))}
        {!selectedPlace && onJumpToAsk && asks.length > 0 && <CoordinatorAsks jumpToAsks={jumpToAsks} coordinator={coordinator.id} asks={asks} threads={lines.byId} links={links} onJump={onJumpToAsk} />}
      </div></div>
    </aside>
  );
}
