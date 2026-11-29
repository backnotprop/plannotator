/**
 * One line of Grid (approval "inbox-agent-grid", round 3; the bars taken out 2026-11-29): the work's name, its PR's
 * state (the list row's own mark) and number, its agent, and how long it has been where it is ("Needs you 32 min",
 * "Quiet 3 h"). What it asks the person sits under the name in amber. Pointing at the line (focus too) shows its
 * readout, every piece of its life with its clock time, under it, and Hide at its right end (the list rows' hover
 * action); on a phone a tap opens the readout under the line, with Open thread and Hide.
 *
 * Nothing here measures: the readout is the line's own child, shown by CSS on hover and focus.
 */
import { memo, useId, type ReactNode } from 'react';
import { GRID_GROUPS, GRID_PIECE_NAMES, gridExact, gridSpoken, gridWaited, type GridLine as Line, type GridPiece } from '../../shared/inbox/grid';
import { HostMark, Icon } from '../icons';
import { RefMarkIcon } from '../board/RefMark';
import { PullsMarkIcon } from '../threadPulls/ThreadPulls';
import { pullsMarkWords } from '../threadPulls/model';

export interface GridClock {
  now: number;
  /** The time as a line says it ("11:42 PM", "Mon 11:42 PM" when a day or more back). */
  at: (ms: number) => string;
}

/** The readout: every piece with its clock time, then the agent and its computer. */
function Readout({ line, clock, computer }: { line: Line; clock: GridClock; computer: string | null }) {
  const rows: { at: number; mark: ReactNode; what: string; how: string }[] = line.pieces.map((p: GridPiece, i) => ({
    at: p.from,
    mark: null,
    what: p.kind === 'pr' && line.pr ? `PR ${line.pr}` : GRID_PIECE_NAMES[p.kind],
    how: gridExact(p.to - p.from) + (p.kind === 'wait' && line.ask ? ` · ${line.ask}` : i === line.pieces.length - 1 && p.kind !== 'wait' && line.detail ? ` · ${line.detail.words}` : ''),
  }));
  if (line.planned !== null) rows.push({ at: line.planned, mark: null, what: 'Planned', how: '' });
  if (line.merged !== null) rows.push({ at: line.merged, mark: <RefMarkIcon kind="pr" state="merged" size={12} />, what: 'Merged', how: line.pr ?? '' });
  if (line.dropped) rows.push({ at: line.dropped.at, mark: <Icon name="x" />, what: 'Dropped', how: line.dropped.why });
  return (
    <>
      {rows.map((r, i) => (
        <span key={i} className="ib-grid-ro">
          <span className="ib-grid-ro-at">{clock.at(r.at)}</span>
          <span className="ib-grid-ro-w">
            {r.mark}
            {r.what}
          </span>
          <span className="ib-grid-ro-d">{r.how}</span>
        </span>
      ))}
      {line.steps && line.steps.total > 0 && (
        // The checklist (approval "inbox-agent-grid": steps may show): how far, and the step in progress.
        <span className="ib-grid-ro" data-grid-steps="">
          <span className="ib-grid-ro-at">{clock.at(Date.parse(line.steps.at))}</span>
          <span className="ib-grid-ro-w">{`Steps ${line.steps.done} of ${line.steps.total}`}</span>
          <span className="ib-grid-ro-d">{line.steps.doing ?? ''}</span>
        </span>
      )}
      <span className="ib-grid-ro ib-grid-ro-by">{[line.agent?.name, computer].filter(Boolean).join(' · ')}</span>
    </>
  );
}

/** The line's PRs as the list row draws them: the state mark (the count over its corner for several), then the number. */
function Pr({ line, phone }: { line: Line; phone: boolean }) {
  if (!line.pull) return <span className="ib-grid-pr" />;
  return (
    <span className="ib-grid-pr" data-grid-pr={line.pull.state}>
      <PullsMarkIcon summary={{ count: line.pull.count, headline: { key: line.id, state: line.pull.state } }} size={14} />
      {line.pr && !phone && <span className="ib-grid-pn">{line.pr}</span>}
    </span>
  );
}

/** How long it has been where it is; an open PR's checks or review after it, and a drop's reason. */
function Waited({ line, clock }: { line: Line; clock: GridClock }) {
  const w = gridWaited(line, clock.now);
  const after = line.dropped ? { words: line.dropped.why, bad: false } : line.group !== 'you' ? line.detail : null;
  return (
    <span className="ib-grid-w" data-grid-waited="" data-group={line.group}>
      <b>{w.word}</b> {w.length}
      {w.ago ? ' ago' : ''}
      {after && (
        <>
          {' · '}
          <span data-bad={after.bad ? '' : undefined}>{after.words}</span>
        </>
      )}
    </span>
  );
}

export interface GridLineProps {
  line: Line;
  clock: GridClock;
  phone: boolean;
  /** The line's computer by name, for the readout; null for this computer's own (or nothing linked). */
  computer: string | null;
  /** Phone: the readout is open under the line. */
  open: boolean;
  onOpen: (thread: string) => void;
  onTap: (id: string) => void;
  /** Hide (or, for a hidden line, Unhide). */
  onHide: (line: Line) => void;
  /** Watches the line on screen (gridSeen.ts): what the person was shown counts as seen. */
  observe?: (el: HTMLElement | null) => (() => void) | void;
}

/** The line as a screen reader says it: its name, its group, its PR, and how long ("Needs you 32 minutes"). */
export function gridLineSpoken(line: Line, clock: GridClock): string {
  const group = GRID_GROUPS.find((g) => g.id === line.group)!.heading;
  const w = gridWaited(line, clock.now);
  const pull = line.pull ? pullsMarkWords({ count: line.pull.count, headline: { key: line.id, state: line.pull.state } }, line.pr) : null;
  const state = [`${w.word} ${gridSpoken(w.length)}${w.ago ? ' ago' : ''}`, line.dropped?.why ?? (line.group !== 'you' ? line.detail?.words : undefined)].filter(Boolean).join(', ');
  // "Needs you 32 minutes" says its group already.
  return [line.name, w.word === group ? null : group, pull, state, line.ask].filter(Boolean).join('. ');
}

export const GridLineView = memo(function GridLineView({ line, clock, phone, computer, open, onOpen, onTap, onHide, observe }: GridLineProps) {
  const readoutId = useId();
  const thread = line.actions.find((a) => a.kind === 'open')?.thread ?? line.id;
  const hide = line.hidden ? 'Unhide' : 'Hide';
  const who = line.agent && (
    <span className="ib-grid-who">
      <span className="ib-grid-mk">
        <HostMark host={line.agent.host} />
      </span>
      <span className="ib-grid-nm">{line.agent.name}</span>
    </span>
  );
  const hideButton = (className: string) => (
    <button
      type="button"
      className={className}
      data-grid-hide={line.hidden ? 'unhide' : 'hide'}
      aria-label={`${hide} ${line.name}`}
      onClick={(event) => {
        event.stopPropagation();
        onHide(line);
      }}
    >
      <Icon name={line.hidden ? 'eye' : 'eyeOff'} size={15} />
      {hide}
    </button>
  );
  return (
    <div role="listitem" ref={observe} className="ib-grid-ln" data-grid-line={line.id} data-group={line.group} data-fresh={line.fresh ? '' : undefined} data-open={open ? '' : undefined}>
      {/* Its name says the states in words; the readout (every piece with its time) describes it. */}
      <button
        type="button"
        className="ib-grid-name"
        onClick={() => (phone ? onTap(line.id) : onOpen(thread))}
        aria-expanded={phone ? open : undefined}
        aria-label={gridLineSpoken(line, clock)}
        aria-describedby={phone ? (open ? readoutId : undefined) : readoutId}
      >
        <span className="ib-grid-t" title={line.name}>
          {line.name}
        </span>
      </button>
      <Pr line={line} phone={phone} />
      {phone ? (
        <span className="ib-grid-sub" aria-hidden="true">
          {who}
          {who && <i className="ib-grid-dot">·</i>}
          <Waited line={line} clock={clock} />
        </span>
      ) : (
        <>
          {who ?? <span />}
          <span aria-hidden="true">
            <Waited line={line} clock={clock} />
          </span>
        </>
      )}
      {line.ask && (
        <span className="ib-grid-q" aria-hidden="true">
          {line.ask}
        </span>
      )}
      {phone ? (
        open && (
          <span className="ib-grid-exp" data-grid-readout="" id={readoutId}>
            <Readout line={line} clock={clock} computer={computer} />
            <span className="ib-grid-ro ib-grid-ro-acts">
              <button type="button" className="ib-grid-ro-open" onClick={() => onOpen(thread)}>
                Open thread <Icon name="chevR" />
              </button>
              {hideButton('ib-grid-ro-open ib-grid-ro-hide')}
            </span>
          </span>
        )
      ) : (
        <>
          <span className="ib-grid-pop" data-grid-readout="" id={readoutId}>
            <Readout line={line} clock={clock} computer={computer} />
          </span>
          {hideButton('ib-ract ib-grid-hide')}
        </>
      )}
    </div>
  );
});
