/**
 * The coordinator screen's list of its threads (docs/agent-guides/inbox-coordinator.md; the owner's pick, mock B):
 * groups with light headings and counts, one 32 px line per thread (its state icon, name, the coordinator's status
 * line, a tiny agent mark, its step count), a quiet second line only for a thread that needs the person or is stuck.
 * Project, computer, PR and time only in the tooltip. Pointing at a line steps its background and its line in the chat
 * (coordinatorFocus.ts); the coordinator's fresh point scrolls a line into view and fills it briefly.
 */
import { useEffect, useRef } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { HostMark } from '../icons';
import { shortTime } from '../format';
import { rowTimeIso } from '../rowDelivery';
import { titleOf } from '../components/rowParts';
import { CoordinatorMark, GROUP_WORDS } from './CoordinatorMark';
import { coordinatorFocus, linkHandlers, POINT_FRESH_MS, POINT_SHOWN_MS, useCoordinatorMarks } from './coordinatorFocus';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';

/** The tooltip: project, computer, PR and time, the line's quiet facts. */
export function lineTip(line: CoordinatorLine): string {
  return [line.row.project?.name, line.machine, line.place.pr, shortTime(rowTimeIso(line.row))].filter(Boolean).join(' · ');
}

function Row({ line, onOpen }: { line: CoordinatorLine; onOpen: (thread: string) => void }) {
  const marks = useCoordinatorMarks(line.id);
  const status = line.entry.status_line?.text ?? null;
  const second = line.place.group === 'needs_you' || line.place.group === 'stuck' ? line.place.why : null;
  const agent = line.thread.agent;
  return (
    <li>
      <button type="button" className="ib-co-row" data-co-row={line.id} data-co-group={line.place.group} title={lineTip(line)} onClick={() => onOpen(line.id)} {...linkHandlers(line.id)} {...marks}>
        <span className="ib-co-l1">
          <CoordinatorMark mark={line.place.mark} seed={line.id} />
          <span className="ib-co-name" dir="auto">
            {titleOf(line.row)}
          </span>
          {status && (
            <span className="ib-co-status" dir="auto">
              {status}
            </span>
          )}
          {/* Two fixed columns at the row's end, so every agent mark and every count sits on one edge. */}
          <span className="ib-co-agent">{agent?.host && <HostMark host={agent.host} />}</span>
          <span className="ib-co-steps">{line.place.steps ? `${line.place.steps.done}/${line.place.steps.total}` : ''}</span>
        </span>
        {second && second !== status && (
          <span className="ib-co-l2" dir="auto">
            {second}
          </span>
        )}
      </button>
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

export function CoordinatorList({ coordinator, lines, onOpen }: { coordinator: InboxCoordinator; lines: CoordinatorLines; onOpen: (thread: string) => void }) {
  const root = useRef<HTMLElement>(null);
  usePointed(coordinator, root);
  return (
    <aside ref={root} className="ib-co-side" aria-label="Threads" data-coordinator-list="">
      <div className="ib-co-sidehead">
        <h2>Threads</h2>
        <span className="ib-co-n">{lines.lines.length}</span>
      </div>
      <div className="ib-co-scroll">
        {lines.groups.map(({ group, lines: inGroup }) => (
          <section key={group} className="ib-co-group" aria-label={GROUP_WORDS[group]} data-co-group-of={group}>
            <h3 className="ib-co-gh">
              {GROUP_WORDS[group]} <span className="ib-co-n">{inGroup.length}</span>
            </h3>
            <ul>
              {inGroup.map((line) => (
                <Row key={line.id} line={line} onOpen={onOpen} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </aside>
  );
}
