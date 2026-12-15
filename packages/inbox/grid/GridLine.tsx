/**
 * One line of Grid (approval "inbox-agent-grid", round 3; the bars taken out 2026-11-29): the work's name, its PR's
 * state (the list row's own mark) and number, its agent, and how long it has been where it is ("Needs you 32 min",
 * "Not moving 3 h"). What it asks the person sits under the name in amber, two lines at most. Pointing at the line
 * (focus too) shows Hide at its right end (the list rows' hover action); the line's tooltip has the readout, every
 * piece of its life with its clock time. On a phone or a touch screen a tap opens the readout under the line, with
 * Open thread and Hide.
 *
 * Round 4: a stale line offers Nudge right after its name on pointing or focus (in what a tap opens, beside Open
 * thread), and says "Nudged just now" under the name once it went (gridNudge.ts).
 *
 * Picking (gridPicks.tsx): a box at the line's left on pointing or focus, and on every line while picking, when a click
 * or tap picks the line instead of opening it; a phone draws the list's mark in its place. Nudge and Hide stand down
 * while picking (the bar has them).
 *
 * Nothing here measures.
 */
import { memo, useId, useRef, type ReactNode } from 'react';
import { GRID_GROUPS, GRID_PIECE_NAMES, gridExact, gridRounded, gridSpoken, gridWaited, type GridLine as Line, type GridPiece } from '../../shared/inbox/grid';
import { placeOf } from '../agents/places';
import { HostMark, Icon } from '../icons';
import { RefMarkIcon } from '../board/RefMark';
import { PullsMarkIcon } from '../threadPulls/ThreadPulls';
import { pullsMarkWords } from '../threadPulls/model';
import { gridBreakable } from './gridBreak';
import { gridNudgeCurrent, gridNudgeOf, gridNudgePress, type GridNudgeSent } from './gridNudge';
import { PickBox, PickMark } from '../components/PickBar';
import type { PickPress } from '../rowPicks';
import { useGridHold } from './gridPicks';

export interface GridClock {
  now: number;
  /** The time as a line says it ("11:42 PM", "Mon 11:42 PM" when a day or more back). */
  at: (ms: number) => string;
}

type ReadoutRow = { at: number; mark: ReactNode; what: string; how: string };
/** A nudge the line shows: when, and the outbox's words while it is held for its computer. */
type Nudged = { at: number; held: string | null } | null;

/** The readout's rows, in time order: every piece with its clock time, a plan, a nudge, a landing or a drop. */
function readoutRows(line: Line, nudged: Nudged): ReadoutRow[] {
  // A stale line's times to the minute (what its nudge says); every other line's as before.
  const exact = line.group === 'stale';
  const rows: ReadoutRow[] = line.pieces.map((p: GridPiece, i) => ({
    at: p.from,
    mark: null,
    what: p.kind === 'pr' && line.pr ? `PR ${line.pr}` : GRID_PIECE_NAMES[p.kind],
    how: gridExact(p.to - p.from, exact) + (p.kind === 'wait' && line.ask ? ` · ${line.ask}` : i === line.pieces.length - 1 && p.kind !== 'wait' && line.detail ? ` · ${line.detail.words}` : ''),
  }));
  if (line.planned !== null) rows.push({ at: line.planned, mark: null, what: 'Planned', how: '' });
  // Nudged: to the agent it went to, in the thread ("tide-ios, in the thread"); a held one says it waits for its computer.
  if (nudged) rows.push({ at: nudged.at, mark: null, what: 'Nudged', how: nudged.held ?? `${line.nudgeTo ?? line.agent?.name ?? 'its agent'}, in the thread` });
  if (line.merged !== null) rows.push({ at: line.merged, mark: <RefMarkIcon kind="pr" state="merged" size={12} />, what: 'Merged', how: line.pr ?? '' });
  if (line.dropped) rows.push({ at: line.dropped.at, mark: <Icon name="x" />, what: 'Dropped', how: line.dropped.why });
  return rows.sort((a, b) => a.at - b.at);
}

/**
 * The readout as a line's tooltip on a computer (the pop-up under the line is gone: it said what the line says and
 * covered the lines below). What only it says stays here: each piece's clock time and the checklist.
 */
export function gridReadoutWords(line: Line, clock: GridClock, nudged: Nudged = null): string {
  const rows = readoutRows(line, nudged).map((r) => [clock.at(r.at), r.what, r.how].filter(Boolean).join('  '));
  if (line.steps && line.steps.total > 0) rows.push([clock.at(Date.parse(line.steps.at)), `Steps ${line.steps.done} of ${line.steps.total}`, line.steps.doing ?? ''].filter(Boolean).join('  '));
  return rows.join('\n');
}

/** The readout (a phone's, or a touch screen's, opened by a tap): every piece with its clock time, then the agent and its computer. */
function Readout({ line, clock, computer, nudged }: { line: Line; clock: GridClock; computer: string | null; nudged: Nudged }) {
  const rows = readoutRows(line, nudged);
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

/**
 * The line's PRs as the list row draws them: the state mark (the count over its corner for several), then the number,
 * never cut. On a phone (and a narrow or zoomed window, which lays out as one) it sits in the agent's row.
 */
function Pr({ line }: { line: Line }) {
  if (!line.pull) return <span className="ib-grid-pr" />;
  return (
    <span className="ib-grid-pr" data-grid-pr={line.pull.state} data-several={line.pull.count > 1 ? '' : undefined}>
      <PullsMarkIcon summary={{ count: line.pull.count, headline: { key: line.id, state: line.pull.state } }} size={14} />
      {line.pr && <span className="ib-grid-pn">{line.pr}</span>}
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
  /**
   * A tap opens the readout under the line, with Open thread and Hide: a phone, and a touch screen wider than one (an
   * iPad), where nothing shows on pointing. Else a click opens the thread and Hide shows on pointing or focus.
   */
  tap: boolean;
  /** The line's computer by name, for the readout; null for this computer's own (or nothing linked). */
  computer: string | null;
  /** Tap: the readout is open under the line. */
  open: boolean;
  onOpen: (thread: string) => void;
  onTap: (id: string) => void;
  /** Hide (or, for a hidden line, Unhide). */
  onHide: (line: Line) => void;
  /** Watches the line on screen (gridSeen.ts): what the person was shown counts as seen. */
  observe?: (el: HTMLElement | null) => (() => void) | void;
  /** The nudge this window sent on the line (gridNudge.ts), and the press. */
  sent?: GridNudgeSent | null;
  onNudge?: (line: Line) => void;
  /** Picking (gridPicks.tsx): every line shows its box, and a click or tap picks. */
  picking?: boolean;
  picked?: boolean;
  /** A press that picks (a box, a click while picking, ⌘ / Ctrl / Shift and a click); absent: the line is not picked (Hidden). */
  onPick?: (line: Line, how: PickPress) => void;
  /** A finger held on the line: picking starts with it. */
  onHold?: (line: Line) => void;
}

/** A click this soon after a press of Nudge is the press's second (a double click or tap), never Open thread. */
const PRESS_GUARD_MS = 700;

/** "Nudged just now", "Nudged 12 min ago". */
const nudgedWords = (at: number, now: number) => (now - at < 60_000 ? 'Nudged just now' : `Nudged ${gridRounded(now - at)} ago`);

/** The line as a screen reader says it: its name, its group, its PR, and how long ("Needs you 32 minutes"). */
export function gridLineSpoken(line: Line, clock: GridClock): string {
  const group = GRID_GROUPS.find((g) => g.id === line.group)!.heading;
  const w = gridWaited(line, clock.now);
  const pull = line.pull ? pullsMarkWords({ count: line.pull.count, headline: { key: line.id, state: line.pull.state } }, line.pr) : null;
  const state = [`${w.word} ${gridSpoken(w.length)}${w.ago ? ' ago' : ''}`, line.dropped?.why ?? (line.group !== 'you' ? line.detail?.words : undefined)].filter(Boolean).join(', ');
  // "Needs you 32 minutes" says its group already.
  return [line.name, w.word === group ? null : group, pull, state, line.ask].filter(Boolean).join('. ');
}

export const GridLineView = memo(function GridLineView({ line, clock, phone, tap, computer, open: tapped, onOpen, onTap, onHide, observe, sent = null, onNudge, picking = false, picked = false, onPick, onHold }: GridLineProps) {
  // While picking, a tap picks: no readout opens.
  const open = tapped && !picking;
  const hold = useGridHold(() => onHold?.(line));
  const readoutId = useId();
  const thread = line.actions.find((a) => a.kind === 'open')?.thread ?? line.id;
  // Nudge (round 4): offered on a stale line until this window's press of the same stretch went (a held nudge, in any
  // window, is the line's own `nudged`: no Nudge is offered then either). A hidden line (the Hidden list) offers none
  // and says nothing of a nudge under its name.
  const stale = line.group === 'stale' && !line.hidden;
  const action = stale ? gridNudgeOf(line) : null;
  // This window's press counts only while it is the line's current one (gridNudgeCurrent).
  const went = sent && !sent.failed && gridNudgeCurrent(sent, line) ? sent : null;
  const canNudge = !picking && !!action && !!onNudge && !(went && went.press === gridNudgePress(action));
  // This window's press shows at once; a held one and the thread's own nudge as the line carries them. Once the press's
  // computer refused it (`line.refused`: a refusal in this stretch, after which no Nudge is offered in it), the line
  // says the refusal, not "Nudged": the outbox's verdict wins over what this window heard when it pressed.
  const mine = went && stale && !line.refused && (!line.nudged || went.at > line.nudged.at) ? went : null;
  // A held nudge says what the outbox says ("Will send when Mini is back", kept up with that computer's state) once the
  // line carries it; the press's own receipt only until then (the window's clock may run ahead of the outbox's time).
  const nudged: Nudged = mine ? { at: mine.at, held: line.nudged?.held ?? mine.held ?? null } : line.nudged ? { at: line.nudged.at, held: line.nudged.held } : null;
  const under = !stale ? null : mine ? nudgedWords(mine.at, clock.now) : line.nudged?.now ? nudgedWords(line.nudged.at, clock.now) : null;
  // A nudge that did not go: why, in the status's grey (a refusal is news, not an error), until the line leaves Stale.
  const failed = sent?.failed && gridNudgeCurrent(sent, line) ? sent.failed : null;
  const notSent = !stale || under ? null : (failed ?? line.refused);
  const nudgeName = action?.agent ?? line.nudgeTo ?? line.agent?.name ?? 'its agent';
  // A double click or a double tap on Nudge: its second click lands where the button was (the name's whole-line hit,
  // or Open thread beside it), and must not open the thread.
  const pressedAt = useRef(0);
  const press = () => {
    pressedAt.current = Date.now();
    onNudge!(line);
  };
  const justPressed = (event: { detail: number }) => event.detail > 1 || Date.now() - pressedAt.current < PRESS_GUARD_MS;
  const openThread = (event: { detail: number }) => {
    if (!justPressed(event)) onOpen(thread);
  };
  const hide = line.hidden ? 'Unhide' : 'Hide';
  // The agent, and the computer it runs on (in the readout: the line has no room to say it).
  const by = [line.agent?.name, computer].filter(Boolean).join(' · ');
  // On a computer: the readout's times, the whole question and the agent with its computer, for a screen reader (the
  // name's description) and as the line's one tooltip, on the name button, whose click target covers the whole line.
  const described = tap ? null : [gridReadoutWords(line, clock, nudged), by].filter(Boolean).join('\n');
  const who = line.agent && (
    <span className="ib-grid-who">
      <span className="ib-grid-mk">
        <HostMark host={line.agent.host} place={placeOf(line.agent)} />
      </span>
      <span className="ib-grid-nm" dir="auto">
        {line.agent.name}
      </span>
    </span>
  );
  const name = (
    <button
      type="button"
      className="ib-grid-name"
      onClick={(event) => {
        // The click a finger's hold ends with (picking started), or a Nudge press's second click: nothing more.
        if (hold.swallow() || justPressed(event)) return;
        if (onPick && (picking || event.metaKey || event.ctrlKey || event.shiftKey)) {
          onPick(line, event.shiftKey ? 'range' : 'toggle');
          return;
        }
        if (tap) onTap(line.id);
        else onOpen(thread);
      }}
      aria-expanded={tap && !picking ? open : undefined}
      aria-pressed={picking && onPick ? picked : undefined}
      aria-label={gridLineSpoken(line, clock)}
      aria-describedby={tap ? (open ? readoutId : undefined) : readoutId}
      title={described === null ? undefined : [line.name, described].filter(Boolean).join('\n')}
    >
      <span className="ib-grid-t" dir="auto">
        {line.name}
      </span>
    </button>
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
    <div
      role="listitem"
      ref={observe}
      className="ib-grid-ln"
      data-grid-line={line.id}
      data-group={line.group}
      data-fresh={line.fresh ? '' : undefined}
      data-open={open ? '' : undefined}
      data-picked={picking && picked ? '' : undefined}
      {...(onHold ? { onPointerDown: hold.onPointerDown, onPointerMove: hold.onPointerMove, onPointerUp: hold.onPointerUp, onPointerCancel: hold.onPointerCancel, onContextMenu: hold.onContextMenu } : {})}
    >
      {/* The list's row box: the pointer's; the name (aria-pressed) is the keyboard's, one Tab stop and one state. */}
      {onPick && (phone ? picking && <PickMark on={picked} /> : <PickBox row state={picked && picking ? 'all' : 'none'} label={`Select ${line.name}`} onPick={(event) => onPick(line, event.shiftKey ? 'range' : 'toggle')} />)}
      {/* Its name says the states in words; the readout (every piece with its time) describes it. */}
      {tap ? name : (
        // Nudge sits right after the name, shown on pointing or focus (CSS); its room is kept while hidden, so pointing
        // never moves where a long name is cut. One press sends it, nothing to confirm.
        <span className="ib-grid-nw">
          {name}
          {canNudge && (
            <button type="button" className="ib-grid-nudge" data-grid-nudge="" aria-label={`Nudge ${nudgeName}`} onClick={press}>
              Nudge
            </button>
          )}
        </span>
      )}
      {phone ? (
        <span className="ib-grid-sub" aria-hidden="true">
          {who}
          {who && <i className="ib-grid-dot">·</i>}
          {line.pull && (
            <>
              <Pr line={line} />
              <i className="ib-grid-dot">·</i>
            </>
          )}
          <Waited line={line} clock={clock} />
        </span>
      ) : (
        <>
          <Pr line={line} />
          {who ?? <span />}
          <span aria-hidden="true" className="ib-grid-wc">
            <Waited line={line} clock={clock} />
          </span>
        </>
      )}
      {line.ask && (
        // Two lines at most; the whole question in the line's tooltip, and in full when a tap opens the line. Its
        // direction comes from its own words (grid.css), its edge from the page's, like every other line's.
        <span className="ib-grid-q" aria-hidden="true">
          {gridBreakable(line.ask)}
        </span>
      )}
      {(under || notSent) && (
        <span className="ib-grid-ng" data-grid-nudged="" data-not-sent={notSent ? '' : undefined} role="status">
          {under ?? notSent}
        </span>
      )}
      {tap ? (
        open && (
          <span className="ib-grid-exp" data-grid-readout="" id={readoutId}>
            <Readout line={line} clock={clock} computer={computer} nudged={nudged} />
            <span className="ib-grid-ro ib-grid-ro-acts">
              {canNudge && (
                // A stale line: Nudge beside Open thread and Hide, on one row.
                <button type="button" className="ib-grid-ro-open" data-grid-nudge="" onClick={press}>
                  {`Nudge ${nudgeName}`}
                </button>
              )}
              <button type="button" className="ib-grid-ro-open" onClick={openThread}>
                Open thread <Icon name="chevR" />
              </button>
              {hideButton('ib-grid-ro-open ib-grid-ro-hide')}
              {onHold && (
                // Picking starts here too, not by a held finger alone (the list's sheet's Select).
                <button type="button" className="ib-grid-ro-open" data-grid-select="" onClick={() => onHold(line)}>
                  Select
                </button>
              )}
            </span>
          </span>
        )
      ) : (
        <>
          {/* For a screen reader: what the readout says (the times), with the agent and its computer. */}
          <span id={readoutId} hidden>
            {described}
          </span>
          {!picking && hideButton('ib-ract ib-grid-hide')}
        </>
      )}
    </div>
  );
});
