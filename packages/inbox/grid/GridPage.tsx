/**
 * Grid (approval "inbox-agent-grid", round 3; deprecated, off by default: Settings → Capabilities → Deprecated):
 * one page of every agent's work, this computer's and every linked computer's, grouped Needs you, Moving, Not moving,
 * Stale, Landed, Not started and Dropped, with a first line of plain counts and the Since line. The header's funnel
 * narrows the lines (gridFilter.ts, this window's state only); a line's Hide takes it off Grid for good (gridHide.ts),
 * and "Hidden N" at the foot lists those with Unhide. Round 4: a stale line can be nudged (gridNudge.ts), and a line
 * that changes group slides there (gridMotion.ts). Lines are picked as the list's rows are, with Nudge and Hide on the
 * picks' bar (gridPicks.tsx).
 *
 * Off, nothing of it runs: no row in the sidebar, no read, no write, no timer; a `#grid` address goes to the Inbox.
 * On, it draws from the list the window already holds and the agents it already knows: no read of its own (the PRs'
 * times, checks and review ride the list's rows). It draws again when the list or the agents change, and once a
 * minute while the tab shows (the lengths move with the clock). Each thread's line is worked out again only
 * when what Grid reads of it changed (shared/inbox/grid.ts `createGridModel`), and a line that did not change keeps
 * its drawing.
 *
 * A sitting compares with the looks it found when it began (the first look read for each thread), so what it shows
 * bold stays bold while the person reads it; a sitting begins when the page opens, or when the tab shows again after
 * five minutes away. What it shows is sent as seen (gridSeen.ts).
 */
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { countUsage } from '../usageApi';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { agentClockTime, clockTime } from '@plannotator/core/inbox-format';
import type { OutboxView } from '../api';
import { createGridModel, GRID_GROUPS, GRID_HOUR, gridLandedWord, type GridGroup, type GridLine } from '../../shared/inbox/grid';
import { useListModel } from '../data/queries/list';
import { useInboxAgents } from '../agentsList';
import { useSessionLabels } from '../sessionLabels';
import { machinesModel } from '../machines';
import { writeRoute } from '../app/writeRoute';
import { tabShown } from '../data/shownPoll';
import { PhoneSidebarTrigger } from '../shell/sidebar';
import { useTouchScreen } from '../phone';
import { gridClockOf, gridRows, gridThreads } from './gridInput';
import { useGridSeen } from './gridSeen';
import { gridShown, useGridOn } from './gridOn';
import { useGridHidden } from './gridHide';
import { gridLineMatches, gridPickCount, NO_GRID_FILTER, type GridFilter } from './gridFilter';
import { GridFilterButton } from './GridFilterButton';
import { GridLineView, type GridClock } from './GridLine';
import { useGridMotion } from './gridMotion';
import { gridNudgeOf, gridNudgePress, useGridNudge } from './gridNudge';
import { GridPickBar, GridPickSheet, useGridPicks } from './gridPicks';
import type { BulkWrites } from '../bulkWrites';
import type { PickPress } from '../rowPicks';

export { useGridOn };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hm = (ms: number) => clockTime(ms);
const day = (ms: number) => DAYS[new Date(ms).getDay()]!;
/** More than this many lines in Landed, Not started or Dropped: the rest behind "N more". */
const CAP: Partial<Record<GridGroup, number>> = { land: 5, plan: 3, drop: 5 };
/** Away this long, the tab starts a new sitting when it shows again. */
const SITTING_GAP_MS = 5 * 60_000;

/** The minute: the page's clock moves once a minute while the tab shows. `sitting` moves when a new sitting begins. */
function useClock(): { now: number; sitting: number } {
  const [now, setNow] = useState(() => Date.now());
  const [sitting, setSitting] = useState(0);
  useEffect(() => {
    let hiddenAt: number | null = null;
    const tick = () => tabShown() && setNow(Date.now());
    const timer = setInterval(tick, 60_000);
    const shown = () => {
      if (!tabShown()) {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt !== null && Date.now() - hiddenAt >= SITTING_GAP_MS) setSitting((n) => n + 1);
      hiddenAt = null;
      tick();
    };
    document.addEventListener('visibilitychange', shown);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
    };
  }, []);
  return { now, sitting };
}

/**
 * `outbox`: the writes this Inbox holds for other machines (App's), so a held nudge reads as nudged in every window.
 * `bulk`: the list's picks' writes (bulkWrites.ts), whose toast and Undo the picks' Nudge uses; absent, no Nudge there.
 */
export function GridRoute({ on, settingsKnown, phone, outbox, bulk, onOpen }: { on: boolean; settingsKnown: boolean; phone: boolean; outbox?: ReadonlyMap<string, OutboxView>; bulk?: Pick<BulkWrites, 'nudge'>; onOpen: (thread: string) => void }) {
  useEffect(() => {
    if (settingsKnown && !on) writeRoute({ page: 'inbox', project: null, thread: null }, { replace: true });
  }, [settingsKnown, on]);
  if (!on) return <section className="ib-dpage" aria-busy={!settingsKnown || undefined} data-grid-waiting="" />;
  return <GridPage phone={phone} outbox={outbox} bulk={bulk} onOpen={onOpen} />;
}

function GridPage({ phone, outbox, bulk, onOpen }: { phone: boolean; outbox?: ReadonlyMap<string, OutboxView>; bulk?: Pick<BulkWrites, 'nudge'>; onOpen: (thread: string) => void }) {
  // The anonymous usage totals: Grid was opened (usageApi.ts).
  useEffect(() => countUsage('inbox.grid.opened'), []);
  const list = useListModel(useQueryClient());
  const groups = useInboxAgents();
  const labels = useSessionLabels();
  const { now, sitting } = useClock();
  useEffect(() => {
    gridShown(true);
    return () => gridShown(false);
  }, []);
  // The looks this sitting compares with: the first read for each thread.
  const looks = useMemo(() => new Map<string, InboxListRow['grid_seen'] | undefined>(), [sitting]);
  const seenOf = useCallback(
    (row: InboxListRow) => {
      if (!looks.has(row.thread_id)) looks.set(row.thread_id, row.grid_seen);
      return looks.get(row.thread_id);
    },
    [looks],
  );
  const derive = useMemo(() => createGridModel(), []);
  const [tapped, setTapped] = useState<string | null>(null);
  const [more, setMore] = useState<ReadonlySet<GridGroup>>(() => new Set());
  const [earlierOpen, setEarlierOpen] = useState(false);
  // The filter Earlier was closed under, after it opened by itself: the person's click wins until the filter changes.
  const [earlierClosedFor, setEarlierClosedFor] = useState<GridFilter | null>(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const [filter, setFilter] = useState<GridFilter>(NO_GRID_FILTER);
  const sections = list?.sections ?? null;
  const machines = useMemo(() => machinesModel(list?.machines), [list?.machines]);
  const clockOf = useCallback((machine: string | null) => gridClockOf(machine, machines), [machines]);
  const rows = useMemo(() => (sections ? gridRows(sections) : null), [sections]);
  const { hiddenOf, setHidden } = useGridHidden(rows, clockOf);
  const model = useMemo(
    () => (sections && rows ? derive(gridThreads({ sections, rows, groups, machines, labels, seenOf, hiddenOf, outbox }), now) : null),
    [derive, sections, rows, groups, machines, labels, seenOf, hiddenOf, outbox, now],
  );
  // A touch screen (a finger, no pointing): nothing shows on hover, so a tap opens a line's readout, as on a phone.
  const tap = useTouchScreen() || phone;
  const seen = useGridSeen(model, clockOf);
  // The window's open is a new function on each of its draws: the lines keep one, so they draw only when they change.
  const opener = useRef(onOpen);
  opener.current = onOpen;
  const open = useCallback((thread: string) => opener.current(thread), []);
  const clock = useMemo<GridClock>(() => ({ now, at: (ms) => (now - ms >= 20 * GRID_HOUR ? `${day(ms)} ` : '') + hm(ms) }), [now]);
  const onTap = useCallback((id: string) => setTapped((was) => (was === id ? null : id)), []);
  const page = useRef<HTMLElement>(null);
  // A line that changes group slides there from where the last draw left it (gridMotion.ts).
  useGridMotion(page, model);
  // Nudge (gridNudge.ts): one press, the reply in the work's own thread.
  // The nudge's words go to the agent: its times in the agent's fixed en-US form, not the person's locale the page shows.
  const nudgeAt = useCallback((ms: number) => (now - ms >= 20 * GRID_HOUR ? `${day(ms)} ` : '') + agentClockTime(ms), [now]);
  const nudge = useGridNudge(nudgeAt, clockOf);
  const onHide = useCallback(
    (line: GridLine) => {
      // From the keyboard, focus goes on to the next line (or the page's heading), as the line it was on leaves. From
      // a pointer it goes nowhere: a click does not put the next line in focus.
      const here = page.current?.querySelector<HTMLElement>(`[data-grid-line="${line.id}"]`);
      const lines = [...(page.current?.querySelectorAll<HTMLElement>('[data-grid-line]') ?? [])];
      const at = here ? lines.indexOf(here) : -1;
      const next = (at >= 0 ? (lines[at + 1] ?? lines[at - 1]) : null)?.querySelector<HTMLElement>('.ib-grid-name') ?? page.current?.querySelector<HTMLElement>('h1');
      const focused = document.activeElement;
      const keyboard = !!here && !!focused && here.contains(focused) && focused.matches(':focus-visible');
      setHidden(line.id, line.machine, !line.hidden);
      if (keyboard) requestAnimationFrame(() => next?.isConnected && next.focus({ preventScroll: true }));
      else if (here?.contains(focused)) (focused as HTMLElement).blur();
    },
    [setHidden],
  );
  // The filter narrows the groups and Earlier; the counts line stays the whole page's.
  const filtered = gridPickCount(filter) > 0;
  const kept = (lines: GridLine[]) => (filtered ? lines.filter((line) => gridLineMatches(line, filter)) : lines);
  const allLines = useMemo(() => (model ? [...model.groups.flatMap((g) => g.lines), ...model.earlier] : []), [model]);
  const shownGroups = model ? model.groups.map((g) => ({ id: g.id, lines: kept(g.lines) })).filter((g) => g.lines.length > 0) : [];
  const shownEarlier = model ? kept(model.earlier) : [];
  // The menu's counts take in Earlier: when only Earlier holds what the filter keeps, it opens, so the page shows
  // what the count says.
  const earlierShown = earlierOpen || (filtered && shownGroups.length === 0 && shownEarlier.length > 0 && earlierClosedFor !== filter);
  const earlierDoor = () => {
    setEarlierOpen(!earlierShown);
    setEarlierClosedFor(earlierShown ? filter : null);
  };
  // Picking (gridPicks.tsx): the lines drawn now, in order; a line no longer drawn leaves the picks.
  const cutOf = (id: GridGroup, lines: GridLine[]) => {
    const cap = CAP[id];
    return cap !== undefined && lines.length > cap + 1 && !more.has(id) ? cap : lines.length;
  };
  const drawnKey = [...shownGroups.flatMap((g) => g.lines.slice(0, cutOf(g.id, g.lines))), ...(earlierShown ? shownEarlier : [])].map((line) => line.id).join('\n');
  const drawn = useMemo(() => (drawnKey ? drawnKey.split('\n') : []), [drawnKey]);
  const picks = useGridPicks(drawn);
  const picksRef = useRef(picks);
  picksRef.current = picks;
  const onPick = useCallback((line: GridLine, how: PickPress) => picksRef.current.press(line.id, how), []);
  const onHold = useCallback((line: GridLine) => picksRef.current.start(line.id), []);
  const pickedLines = allLines.filter((line) => picks.picked.has(line.id));
  // Nudge takes the picked lines that offer their own, not already sent from this window in this stretch.
  const nudgeLines = pickedLines.filter((line) => {
    const action = gridNudgeOf(line);
    const went = nudge.sent.get(line.id);
    return !!action && !(went && !went.failed && went.press === gridNudgePress(action));
  });
  const nudgePicked = () => bulk && void nudge.nudgeMany(nudgeLines, bulk);
  const hidePicked = () => {
    for (const line of pickedLines) setHidden(line.id, line.machine, true);
    picks.leave();
  };
  const pickBar = { picks, nudges: bulk ? nudgeLines.length : 0, onNudge: nudgePicked, onHide: hidePicked };
  const landedLines = model?.groups.find((g) => g.id === 'land')?.lines ?? [];
  const landedWord = gridLandedWord(
    landedLines.map((l) => l.merged!),
    now,
    -new Date(now).getTimezoneOffset(),
  );
  const landed = landedWord ? `landed ${landedWord}` : 'landed';

  const counts = model
    ? GRID_GROUPS.filter((g) => g.id !== 'plan' && model.counts[g.id] > 0).map((g) => ({
        id: g.id,
        words: g.id === 'you' ? `${model.counts.you} ${model.counts.you === 1 ? 'needs' : 'need'} you` : `${model.counts[g.id]} ${g.id === 'land' ? landed : g.count}`,
      }))
    : [];
  const since = model?.since;
  const sinceWords = since ? [since.merged ? `${since.merged} merged` : '', since.dropped ? `${since.dropped} dropped` : ''].filter(Boolean).join(' · ') : '';
  const computerOf = (line: GridLine) => (line.machine ? (machines.names.get(line.machine) ?? null) : machines.all.length > 0 ? (machines.all.find((m) => m.self)?.name ?? null) : null);
  const lineOf = (line: GridLine) => (
    <GridLineView
      key={line.id}
      line={line}
      clock={clock}
      phone={phone}
      tap={tap}
      computer={computerOf(line)}
      open={tapped === line.id}
      onOpen={open}
      onTap={onTap}
      onHide={onHide}
      observe={line.hidden ? undefined : seen.line}
      sent={nudge.sent.get(line.id) ?? null}
      onNudge={nudge.nudge}
      picking={picks.on}
      picked={picks.picked.has(line.id)}
      onPick={line.hidden ? undefined : onPick}
      onHold={line.hidden ? undefined : onHold}
    />
  );

  return (
    <section ref={page} className="ib-dpage ib-grid" aria-label="Grid" data-grid-page="" data-phone={phone ? '' : undefined} data-tap={tap ? '' : undefined} data-picking={picks.on ? '' : undefined}>
      {picks.on ? (
        <GridPickBar {...pickBar} drawn={drawn} phone={phone} />
      ) : (
        <div className="ib-dh ib-grid-h">
          <PhoneSidebarTrigger />
          <h1 tabIndex={-1}>Grid</h1>
          {!phone && <GridCounts counts={counts} />}
          <span className="ib-grid-clock">{`${day(now)} ${hm(now)}`}</span>
          {model && <GridFilterButton lines={allLines} filter={filter} onChange={setFilter} phone={phone} />}
        </div>
      )}
      {phone && <GridCounts counts={counts} />}
      {since && sinceWords && (
        <div className="ib-grid-ax">
          <span className="ib-grid-since" data-grid-since="" ref={seen.since}>
            <i className="ib-grid-new" />
            <span>Since {clock.at(since.at)}</span>
            <span className="ib-grid-since-w">{sinceWords}</span>
          </span>
        </div>
      )}
      <div className="ib-grid-list" role="list" aria-label="Work">
        {shownGroups.map(({ id, lines }) => {
          const heading = GRID_GROUPS.find((g) => g.id === id)!;
          const cut = cutOf(id, lines);
          return (
            <div key={id} role="presentation" className="ib-grid-group" data-grid-group={id}>
              <h2 className="ib-grid-gh" data-you={id === 'you' ? '' : undefined} data-stale={id === 'stale' ? '' : undefined}>
                {id === 'land' && landedWord ? `Landed ${landedWord}` : heading.heading}
                <span className="ib-grid-n">{lines.length}</span>
              </h2>
              {lines.slice(0, cut).map(lineOf)}
              {cut < lines.length && (
                <button type="button" className="ib-grid-door" data-fold-row="" onClick={() => setMore((was) => new Set([...was, id]))}>
                  {lines.length - cut} more <FoldChev />
                </button>
              )}
            </div>
          );
        })}
        {model && !filtered && model.groups.length === 0 && <p className="ib-grid-empty">No agent work in flight.</p>}
        {model && filtered && shownGroups.length === 0 && shownEarlier.length === 0 && (
          <div className="ib-grid-empty ib-lflt-empty" data-grid-filter-empty="">
            <b>No threads match</b>
            <button type="button" className="ib-btn" onClick={() => setFilter(NO_GRID_FILTER)}>
              Clear filters
            </button>
          </div>
        )}
      </div>
      {shownEarlier.length > 0 && (
        <div className="ib-grid-earlier" data-grid-earlier="">
          <button type="button" className="ib-grid-door" data-fold-row="" aria-expanded={earlierShown} onClick={earlierDoor}>
            Earlier <FoldChev open={earlierShown} />
          </button>
          {earlierShown && (
            <div className="ib-grid-list" role="list" aria-label="Earlier">
              {shownEarlier.map(lineOf)}
            </div>
          )}
        </div>
      )}
      {model && model.hidden.length > 0 && (
        // What the person hid (gridHide.ts): only counted here, each with Unhide once opened. Never seen, never filtered.
        <div className="ib-grid-earlier" data-grid-hidden="">
          <button type="button" className="ib-grid-door" data-fold-row="" aria-expanded={hiddenOpen} onClick={() => setHiddenOpen((was) => !was)}>
            Hidden {model.hidden.length} <FoldChev open={hiddenOpen} />
          </button>
          {hiddenOpen && (
            <div className="ib-grid-list" role="list" aria-label="Hidden">
              {model.hidden.map(lineOf)}
            </div>
          )}
        </div>
      )}
      {picks.on && phone && <GridPickSheet {...pickBar} />}
    </section>
  );
}

function GridCounts({ counts }: { counts: { id: GridGroup; words: string }[] }) {
  if (counts.length === 0) return null;
  return (
    <p className="ib-grid-ans" data-grid-counts="">
      {counts.map((c) => (
        // Every count brings its dot; the first of each row is cut off (grid.css), so a wrapped row starts with words.
        <span key={c.id} className="ib-grid-a" data-you={c.id === 'you' ? '' : undefined} data-stale={c.id === 'stale' ? '' : undefined}>
          <i className="ib-grid-dot" aria-hidden="true">
            ·
          </i>
          {c.words}
        </span>
      ))}
    </p>
  );
}
