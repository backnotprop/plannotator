import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxCoordinator, InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { statusLineOf } from '../../shared/inbox/coordinator';
import { agentAppWords, AgentPlaceName, agentPlaceWords, PlacedHostMark } from '../agents/AgentPlace';
import type { MachinePlace } from './machinePlaces';
import { AgentCards } from '../agents/AgentCard';
import { rowAgentSession } from '../agentsView/model';
import { RowTip } from '../components/RowTip';
import { useKeyboardOn } from '../components/keyboardOn';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { rowTimeIso } from '../rowDelivery';
import { SimilarName, similarNames, type NameParts } from '../similarNames';
import { titleOf } from '../components/rowParts';
import { CoordinatorAsks } from './CoordinatorAsks';
import type { GoalAnswer } from './goalAnswers';
import { CoordinatorHidden, type HiddenItem } from './CoordinatorHidden';
import { hiddenRows, shownLines } from './hiddenRows';
import { RowHide } from './RowHide';
import { useHide } from './useHide';
import { CoordinatorMark, GROUP_WORDS } from './CoordinatorMark';
import { coordinatorFocus, POINT_FRESH_MS, POINT_SHOWN_MS, useCoordinatorMarks } from './coordinatorFocus';
import { useRowSteps } from './coordinatorStepChanges';
import { heldEntries, panelGroups, type CoordinatorLine, type CoordinatorLines } from './useCoordinatorLines';
import { CoordinatorPeek, OpenThread, PeekHide } from './CoordinatorPeek';
import { RowGo } from './RowGo';
import { reasonOf } from './rowReason';
import { VisibleRows, type RowPlace } from './VisibleRows';
import { inboxWaitingWords } from '@plannotator/core/inbox-waiting';
import { useRelativeClock } from '../relativeTime';
import { SubagentRow, type SubagentLine } from '../parts/SubagentRow';
import type { PanelSubagents } from './panelSubagents';

const NO_ASKS: readonly InboxCoordinatorAsk[] = [];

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

/** Full screen, the list beside the open thread: a press opens the thread itself, and its row shows it is the open one. */
const Direct = createContext<string | undefined>(undefined);

function LineAgentCard({ line }: { line: CoordinatorLine }) {
  const agent = line.thread.agent!;
  const session = rowAgentSession(line.row)?.session ?? null;
  return <AgentCards who={[{ key: agent.key, name: agent.name, host: agent.host, cloud: agent.cloud, runsIn: agent.runsIn, app: agent.app, session, machine: line.machineId ?? null, computer: line.machine, away: line.machineAway, project: line.row.project?.name ?? null }]} />;
}

function CoordinatorAgentMark({ line }: { line: CoordinatorLine }) {
  const ref = useRef<HTMLSpanElement>(null);
  const keyboard = useKeyboardOn(ref);
  const agent = line.thread.agent;
  const mark = (
    <span ref={ref} className="ib-co-agent" title="">
      <PlacedHostMark agent={agent} machine={line.machine} />
    </span>
  );
  if (!agent) return mark;
  return (
    <RowTip lazy content={<LineAgentCard line={line} />} align="end" open={keyboard || undefined}>
      {mark}
    </RowTip>
  );
}

const Row = memo(function Row({ line, parts, onOpen, history, peekOpen, onPeek, onHide, place }: { line: CoordinatorLine; parts?: NameParts; onOpen: (thread: string) => void; onHide?: (thread: string) => void; place: RowPlace } & PeekProps) {
  const marks = useCoordinatorMarks(line.id);
  const status = statusLineOf(line.entry)?.text ?? null;
  const agent = line.thread.agent;
  const count = line.place.steps ? `${line.place.steps.done}/${line.place.steps.total}` : '';
  const progress = useRowSteps(line.id, count, peekOpen);
  const peekId = `ib-co-peek-${useId()}`;
  const main = useRef<HTMLButtonElement>(null);
  const title = titleOf(line.row);
  const waiting = useWaitingLine(line.row);
  const reason = reasonOf(line);
  const detail = reason ?? waiting;
  const direct = useContext(Direct);
  return (
    <li
      ref={place.ref}
      aria-posinset={place.at}
      aria-setsize={place.of}
      className="ib-co-li"
      data-co-open={peekOpen ? '' : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !peekOpen) return;
        e.stopPropagation();
        onPeek(null);
        main.current?.focus();
      }}
    >
      <button
        ref={main}
        type="button"
        className="ib-co-row"
        data-co-row={line.id}
        data-co-group={line.place.group}
        title={parts ? [title, lineTip(line)].join(' · ') : lineTip(line)}
        aria-expanded={direct === undefined ? peekOpen : undefined}
        aria-controls={peekOpen ? peekId : undefined}
        aria-current={direct === line.id ? 'true' : undefined}
        data-selected={direct === line.id ? '' : undefined}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          if (direct !== undefined) return onOpen(line.id);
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
          {/* The room the Open thread arrow takes, right after the words (the person, 2026-12-17); it lies over this. */}
          <span className="ib-co-goslot" aria-hidden="true" />
          {line.row.snoozed && <span className="ib-co-snoozed" aria-label="Snoozed in Inbox"><Icon name="clock" size={13} /></span>}
          <AgentPlaceName agent={agent} machine={line.machine} />
          {/* Two fixed columns at the row's end, so every agent mark and every count sits on one edge. */}
          <CoordinatorAgentMark line={line} />
          <span className="ib-co-steps">{progress.count}</span>
        </span>
        {detail && <span className="ib-sr" data-co-waiting={!reason ? '' : undefined} dir="auto">{detail}</span>}
      </button>
      {/* Straight to the thread, past the row's details (the person, 2026-12-17). */}
      <span className="ib-co-gos">
        <RowGo title="Open thread" label={`Open thread: ${title}`} onPress={() => onOpen(line.id)} />
        {onHide && <RowHide name={title} onPress={() => onHide(line.id)} />}
      </span>
      {peekOpen && (
        <PeekHide.Provider value={onHide ? () => onHide(line.id) : null}>
          <CoordinatorPeek
            id={peekId}
            threadId={line.id}
            progress={progress}
          >
            {detail && <div className="ib-co-reason" dir="auto">{detail}</div>}
            {!history && <div className="ib-co-actions"><OpenThread line={line} onOpen={() => onOpen(line.id)} /></div>}
            {history?.(line)}
          </CoordinatorPeek>
        </PeekHide.Provider>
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
  /** Where each completed ask was answered, and the way to a message, for the Goals & asks rows. */
  askAnswers?: ReadonlyMap<string, GoalAnswer>;
  onShowMessage?: (at: GoalAnswer) => void;
  /** A worker’s question or file lives in the conversation, outside the goal tabs. */
  onJumpToMessage?: (message: string) => void;
  history?: PeekProps['history'];
  /** Above the threads: the artifacts strip. */
  strip?: ReactNode;
  /** Full screen: rows open their thread, and this one is open ('' for none). */
  direct?: string;
}

const NO_ANSWERS: ReadonlyMap<string, GoalAnswer> = new Map();

export function CoordinatorList({ strip, direct, review, showWorkers, selectedPlace, coordinator, lines, subagents, onOpen, onJumpToAsk, askAnswers = NO_ANSWERS, onShowMessage, onJumpToMessage, history }: ListProps) {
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
  const directOn = direct !== undefined;
  useEffect(() => { if (directOn) setPeek(null); }, [directOn]);
  const hide = useHide(coordinator.id);
  const canHide = !!coordinator.hidden;
  const hidden = useMemo(() => hiddenRows(coordinator.hidden), [coordinator.hidden]);
  const shown = useMemo(() => shownLines(lines.lines, coordinator.hidden), [lines.lines, coordinator.hidden]);
  const hideThread = useCallback((id: string) => {
    onPeek(null);
    hide('thread', id, true);
  }, [hide, onPeek]);
  const hideAsk = useCallback((key: string) => hide('ask', key, true), [hide]);
  const [highlight, setHighlight] = useState(false);
  const subs = subagents?.lines;
  useEffect(() => {
    if (!showWorkers) return;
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
      return panelGroups<Worker>([...here(shown), ...subs]);
    }
    if (shown !== lines.lines) return panelGroups(here(shown));
    return selectedPlace ? lines.groups.flatMap(({ group, lines }) => (here(lines).length ? [{ group, lines: here(lines) }] : [])) : lines.groups;
  }, [lines, shown, subs, selectedPlace]);
  const names = useMemo(() => similarNames(lines.lines.map(({ id, row }) =>
    ({ id, name: titleOf(row), project: row.project?.name }))), [lines.lines]);
  const asks = coordinator.asks ?? NO_ASKS;
  const shownAsks = useMemo(() => (hidden.asks.size ? asks.filter((ask) => !hidden.asks.has(ask.key)) : asks), [asks, hidden]);
  const hiddenItems = useMemo(() => [...(coordinator.hidden ?? [])].reverse().flatMap((h): HiddenItem[] => {
    const id = `${h.kind}:${h.id}`;
    if (h.kind === 'part') return [];
    if (h.kind === 'thread') {
      const line = lines.byId.get(h.id);
      return line && (!selectedPlace || selectedPlace.threads.has(h.id)) ? [{ id, line }] : [];
    }
    const ask = !selectedPlace && onJumpToAsk ? asks.find((a) => a.key === h.id) : undefined;
    return ask ? [{ id, ask }] : [];
  }), [coordinator.hidden, lines.byId, selectedPlace, asks, onJumpToAsk]);
  return (
    <aside ref={root} className="ib-co-side" aria-label="Threads" data-coordinator-list="" data-sub-highlight={highlight || undefined}>
      <div className="ib-co-sidehead">
        <h2>Threads</h2>
        <span className="ib-co-n">{shown.length + (subs?.length ?? 0)}</span>
      </div>
      <div className="ib-co-scroll"><Direct.Provider value={direct}><div className="ib-co-rows">
        {strip}
        {/* Holding none: one quiet line, as a Board lane with no cards says so (`ib-lane-empty`). */}
        {heldEntries(coordinator).length === 0 && !subs?.length && (
          <p className="ib-co-empty" data-co-empty="">
            Threads this coordinator starts or takes on show here.
          </p>
        )}
        {review && !selectedPlace && (review.groups.waiting.length + review.groups.fresh.length > 0) &&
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
          <WorkerGroup key={group} group={group} lines={inGroup} point={coordinator.pointed} revealDone={highlight && !!subs?.some(s => s.place.group === 'done')}>
            <VisibleRows items={inGroup} idOf={idOf} kindOf={kindOf} keep={[peek, coordinator.pointed?.thread_id]}>
              {(line, place) => 'sub' in line
                ? <SubagentRow sign line={line} held={peek === line.id ? subagents!.held : null} place={place} onPeek={onPeekSubagent} onJump={onJumpToMessage ?? NO_JUMP} />
                : <Row line={line} parts={names.get(line.id)} history={history} onOpen={onOpen} peekOpen={peek === line.id} onPeek={onPeek} onHide={canHide ? hideThread : undefined} place={place} />}
            </VisibleRows>
          </WorkerGroup>
        ))}
        {!selectedPlace && onJumpToAsk && shownAsks.length > 0 && <CoordinatorAsks coordinator={coordinator.id} chat={coordinator.thread_id} asks={shownAsks} threads={lines.byId} onJump={onJumpToAsk} answers={askAnswers} onShow={onShowMessage ?? NO_JUMP} onHide={canHide ? hideAsk : undefined} />}
        <CoordinatorHidden items={hiddenItems} onOpen={onOpen} onJump={onJumpToAsk} onUnhide={(kind, id) => hide(kind, id, false)} />
      </div></Direct.Provider></div>
    </aside>
  );
}
