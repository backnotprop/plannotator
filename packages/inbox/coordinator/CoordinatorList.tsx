/**
 * The coordinator screen's list of its threads (docs/agent-guides/inbox-coordinator.md; the owner's pick, mock B):
 * groups with light headings and counts, one 32 px line per thread (its state icon, name, the coordinator's status
 * line, a tiny agent mark, its step count), a quiet second line only for a thread that needs the person or is stuck.
 * Project, computer, PR and time only in the tooltip. Pointing at a line steps its background and its line in the chat
 * (coordinatorFocus.ts); the coordinator's fresh point scrolls a line into view and fills it briefly. The step count
 * (or, with no steps, a small chevron) is a button that opens the row in place to its peek (CoordinatorPeek.tsx), one
 * row at a time; Escape inside closes it. Only a row with a step still to do, or an event other than its start line,
 * has the button. The pointer and focus link is on the row's wrapper, so pointing at the count (drawn over the row,
 * not inside its button) keeps the row's hover and its chat line's.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { InboxCoordinator, InboxCoordinatorActivity, InboxCoordinatorCleared } from '../../shared/inbox/coordinator-types';
import { HostMark, Icon } from '../icons';
import { shortTime } from '../format';
import { rowTimeIso } from '../rowDelivery';
import { titleOf } from '../components/rowParts';
import { CoordinatorMark, GROUP_WORDS } from './CoordinatorMark';
import { coordinatorFocus, linkHandlers, POINT_FRESH_MS, POINT_SHOWN_MS, useCoordinatorMarks } from './coordinatorFocus';
import { heldEntries, type CoordinatorLine, type CoordinatorLines } from './useCoordinatorLines';
import { CoordinatorPeek, type CoordinatorFace } from './CoordinatorPeek';
import { peekEvents, peekWorthOpening } from './coordinatorPeekModel';

const NO_ACTIVITY: readonly InboxCoordinatorActivity[] = [];
const NO_CLEARED: readonly InboxCoordinatorCleared[] = [];

/** The tooltip: project, computer, PR and time, the line's quiet facts. */
export function lineTip(line: CoordinatorLine): string {
  return [line.row.project?.name, line.machine, line.place.pr, shortTime(rowTimeIso(line.row))].filter(Boolean).join(' · ');
}

interface PeekProps {
  /** This row's peek is the open one. */
  peekOpen: boolean;
  onPeek: (thread: string | null) => void;
  activity: readonly InboxCoordinatorActivity[];
  /** The summary lines the person cleared: an activity line with the same words is not shown again. */
  cleared: readonly InboxCoordinatorCleared[];
  face: CoordinatorFace | null;
}

function Row({ line, onOpen, peekOpen, onPeek, activity, cleared, face }: { line: CoordinatorLine; onOpen: (thread: string) => void } & PeekProps) {
  const marks = useCoordinatorMarks(line.id);
  const status = line.entry.status_line?.text ?? null;
  const second = line.place.group === 'needs_you' || line.place.group === 'stuck' ? line.place.why : null;
  const agent = line.thread.agent;
  const count = line.place.steps ? `${line.place.steps.done}/${line.place.steps.total}` : '';
  const events = useMemo(() => peekEvents(line.thread, line.entry, activity, [status, second], cleared), [line.thread, line.entry, activity, status, second, cleared]);
  // Something to show: a step still to do (the count says so before any read), or something that happened besides its start.
  const peekable = peekWorthOpening(!!line.place.steps && line.place.steps.done < line.place.steps.total, events);
  const peekId = `ib-co-peek-${useId()}`;
  const toggle = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  // The count going away while it has focus (the row lost its steps and events): focus goes to the row, not the page.
  // Read while rendering, before the button leaves the page.
  const lostFocus = !peekable && !!toggle.current && typeof document !== 'undefined' && document.activeElement === toggle.current;
  useLayoutEffect(() => {
    if (lostFocus) main.current?.focus();
  }, [lostFocus]);
  const closeEmpty = useCallback(() => onPeek(null), [onPeek]);
  const title = titleOf(line.row);
  return (
    <li
      className="ib-co-li"
      data-co-open={peekOpen ? '' : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !peekOpen) return;
        e.stopPropagation();
        onPeek(null);
        toggle.current?.focus();
      }}
      {...linkHandlers(line.id)}
    >
      <button ref={main} type="button" className="ib-co-row" data-co-row={line.id} data-co-group={line.place.group} title={lineTip(line)} onClick={() => onOpen(line.id)} {...marks}>
        <span className="ib-co-l1">
          <CoordinatorMark mark={line.place.mark} seed={line.id} />
          <span className="ib-co-name" dir="auto">
            {title}
          </span>
          {status && (
            <span className="ib-co-status" dir="auto">
              {status}
            </span>
          )}
          {/* Two fixed columns at the row's end, so every agent mark and every count sits on one edge. */}
          <span className="ib-co-agent">{agent?.host && <HostMark host={agent.host} />}</span>
          {/* With a peek, the count is drawn by its own button over this column; the row keeps it for a screen reader. */}
          <span className="ib-co-steps">{peekable ? count && <span className="ib-sr">{count}</span> : count}</span>
        </span>
        {second && second !== status && (
          <span className="ib-co-l2" dir="auto">
            {second}
          </span>
        )}
      </button>
      {peekable && (
        <button
          ref={toggle}
          type="button"
          className="ib-co-count"
          aria-label={`Show steps and recent activity for ${title}`}
          aria-expanded={peekOpen}
          aria-controls={peekOpen ? peekId : undefined}
          data-co-count={line.id}
          onClick={() => onPeek(peekOpen ? null : line.id)}
        >
          {count ? <span aria-hidden="true">{count}</span> : <Icon name={peekOpen ? 'chevU' : 'chevD'} size={12} />}
        </button>
      )}
      {peekOpen && peekable && <CoordinatorPeek id={peekId} threadId={line.id} count={count} events={events} face={face} onEmpty={closeEmpty} />}
    </li>
  );
}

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
    row?.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    coordinatorFocus.point(thread);
    const timer = setTimeout(() => coordinatorFocus.unpoint(thread), POINT_SHOWN_MS);
    return () => {
      clearTimeout(timer);
      coordinatorFocus.unpoint(thread);
    };
  }, [at, thread, root]);
}

export function CoordinatorList({ coordinator, lines, onOpen, face = null }: { coordinator: InboxCoordinator; lines: CoordinatorLines; onOpen: (thread: string) => void; face?: CoordinatorFace | null }) {
  const root = useRef<HTMLElement>(null);
  usePointed(coordinator, root);
  // One peek open at a time: opening another closes the first.
  const [peek, setPeek] = useState<string | null>(null);
  const activity = coordinator.activity ?? NO_ACTIVITY;
  const cleared = coordinator.cleared ?? NO_CLEARED;
  return (
    <aside ref={root} className="ib-co-side" aria-label="Threads" data-coordinator-list="">
      <div className="ib-co-sidehead">
        <h2>Threads</h2>
        <span className="ib-co-n">{lines.lines.length}</span>
      </div>
      <div className="ib-co-scroll">
        {/* Holding none: one quiet line, as a Board lane with no cards says so (`ib-lane-empty`). */}
        {heldEntries(coordinator).length === 0 && (
          <p className="ib-co-empty" data-co-empty="">
            Threads this coordinator starts or takes on show here.
          </p>
        )}
        {lines.groups.map(({ group, lines: inGroup }) => (
          <section key={group} className="ib-co-group" aria-label={GROUP_WORDS[group]} data-co-group-of={group}>
            <h3 className="ib-co-gh">
              {GROUP_WORDS[group]} <span className="ib-co-n">{inGroup.length}</span>
            </h3>
            <ul>
              {inGroup.map((line) => (
                <Row key={line.id} line={line} onOpen={onOpen} peekOpen={peek === line.id} onPeek={setPeek} activity={activity} cleared={cleared} face={face} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </aside>
  );
}
