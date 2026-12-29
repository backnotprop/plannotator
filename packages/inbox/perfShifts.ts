/**
 * What moved under the person, for the Inbox's debug log (started and stopped by perfBreakdown.ts, so only while the
 * log is on). Chrome's `layout-shift` entries are gathered into one `shift` line per burst: no shift for BURST_GAP_MS
 * ends it, BURST_MAX_MS cuts it. A browser without them (Safari, Firefox) registers nothing and writes nothing.
 *
 * What moved is said in fixed words only: its tag and the closest of our own places (packages/shared/inbox/debug-log.ts
 * `DEBUG_PLACES`). An agent's page can carry any class or tag, so none is ever read off the element.
 */
import { DEBUG_PLACES, DEBUG_TAGS, INBOX_DEBUG_TOP } from '../shared/inbox/debug-log';
import { debugNote } from './debugLog';

export const BURST_GAP_MS = 1000;
export const BURST_MAX_MS = 5000;
/** Past this many `shift` lines in a minute, bursts are only counted; the next line says how many (`skipped`). */
export const SHIFT_LINES_A_MINUTE = 20;
const KEEP_SHIFTS = 100;
const KEEP_ACTIONS = 8;

export type DebugAction = 'load' | 'route' | 'thread-open' | 'list-back' | 'refresh' | 'send' | 'theme' | 'expand-all' | 'keystroke';

type Rect = Pick<DOMRectReadOnly, 'x' | 'y' | 'width' | 'height'>;
type LayoutShift = PerformanceEntry & { value: number; hadRecentInput: boolean; sources?: readonly { node?: Node | null; previousRect: Rect; currentRect: Rect }[] };
interface Moved {
  tag: string;
  at?: string;
  px: number;
}
interface Shift {
  start: number;
  score: number;
  input: boolean;
  px: number;
}
interface Burst {
  start: number;
  last: number;
  n: number;
  score: number;
  input: number;
  px: number;
  els: Moved[];
}

interface Host {
  /** Runs the work and counts its main-thread time; never throws. */
  timed(work: () => void): void;
  /** What a line says of the page and the long frames between two times. */
  around(start: number, end: number): Record<string, unknown>;
}

const shifts: Shift[] = [];
const actions: { what: DebugAction; at: number }[] = [];
let host: Host | null = null;
let observer: PerformanceObserver | null = null;
let burst: Burst | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let minute = { from: -Infinity, lines: 0 };
let skipped = 0;

/** The person did `what` (perfMarks.ts, past its own gate): a later shift names it. */
export function noteAction(what: DebugAction, at: number): void {
  if (!observer) return;
  actions.push({ what, at });
  if (actions.length > KEEP_ACTIONS) actions.shift();
}

const PLACE_SELECTOR = DEBUG_PLACES.map((place) => (place.startsWith('data-') ? `[${place}]` : `.${place}`));
const ANY_PLACE = PLACE_SELECTOR.join(',');

function movedOf(node: Node | null | undefined, px: number): Moved | null {
  const element = node instanceof Element ? node : node?.parentElement;
  if (!element) return null;
  const tag = element.localName;
  const place = element.closest(ANY_PLACE);
  return { tag: DEBUG_TAGS.has(tag) ? tag : 'other', at: place ? DEBUG_PLACES[PLACE_SELECTOR.findIndex((selector) => place.matches(selector))] : undefined, px };
}

const empty = (rect: Rect) => rect.width === 0 || rect.height === 0;
/** How far its corner went. One that came into view or left it has no place on one side, so no distance. */
const distance = (from: Rect, to: Rect) => (empty(from) || empty(to) ? 0 : Math.round(Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y))));

function heard(entries: PerformanceEntryList): void {
  for (const entry of entries as LayoutShift[]) {
    const moves = (entry.sources ?? []).map((source) => ({ node: source.node, px: distance(source.previousRect, source.currentRect) }));
    const px = Math.max(0, ...moves.map((move) => move.px));
    shifts.push({ start: entry.startTime, score: entry.value, input: entry.hadRecentInput, px });
    if (shifts.length > KEEP_SHIFTS) shifts.shift();
    if (burst && (entry.startTime - burst.last >= BURST_GAP_MS || entry.startTime - burst.start >= BURST_MAX_MS)) write();
    burst ??= { start: entry.startTime, last: entry.startTime, n: 0, score: 0, input: 0, px: 0, els: [] };
    burst.last = entry.startTime;
    burst.n += 1;
    burst.score += entry.value;
    if (entry.hadRecentInput) burst.input += entry.value;
    burst.px = Math.max(burst.px, px);
    for (const move of moves) keepMove(burst.els, move.node, move.px);
    timer ??= setTimeout(settle, BURST_GAP_MS);
  }
}

/** The burst's furthest moves, one per kind of element. */
function keepMove(els: Moved[], node: Node | null | undefined, px: number): void {
  if (els.length === INBOX_DEBUG_TOP && px <= els[els.length - 1]!.px) return;
  const moved = movedOf(node, px);
  if (!moved) return;
  const same = els.find((had) => had.tag === moved.tag && had.at === moved.at);
  if (same) same.px = Math.max(same.px, px);
  else els.push(moved);
  els.sort((a, b) => b.px - a.px);
  els.length = Math.min(els.length, INBOX_DEBUG_TOP);
}

function settle(): void {
  timer = null;
  host?.timed(() => {
    if (!burst) return;
    const quiet = performance.now() - burst.last;
    if (quiet < BURST_GAP_MS) timer = setTimeout(settle, BURST_GAP_MS - quiet);
    else write();
  });
}

function write(): void {
  const done = burst;
  burst = null;
  if (!done || !host) return;
  if (done.start - minute.from >= 60_000) minute = { from: done.start, lines: 0 };
  if (minute.lines >= SHIFT_LINES_A_MINUTE) {
    skipped += 1;
    return;
  }
  minute.lines += 1;
  const action = actions.findLast((one) => one.at <= done.start);
  debugNote('shift', {
    ms: Math.round(done.last - done.start),
    n: done.n,
    score: done.score,
    score_input: done.input || undefined,
    px: done.px,
    els: done.els,
    after: action?.what,
    after_ms: action && done.start - action.at,
    skipped: skipped || undefined,
    ...host.around(done.start, done.last),
  });
  skipped = 0;
}

/** The shifts inside a slow moment, for its line; nothing where the browser reports none. */
export function shiftFields(start: number, end: number): Record<string, unknown> {
  if (!observer) return {};
  const late = observer.takeRecords();
  if (late.length > 0) heard(late);
  const inside = shifts.filter((shift) => shift.start >= start && shift.start <= end);
  const sum = (list: Shift[]) => list.reduce((total, shift) => total + shift.score, 0);
  return {
    shifts: inside.length,
    score: inside.length > 0 ? sum(inside) : undefined,
    score_input: sum(inside.filter((shift) => shift.input)) || undefined,
    px: inside.length > 0 ? Math.max(...inside.map((shift) => shift.px)) : undefined,
  };
}

export function startShifts(given: Host): () => void {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('layout-shift')) return () => {};
  host = given;
  observer = new PerformanceObserver((list) => given.timed(() => heard(list.getEntries())));
  observer.observe({ type: 'layout-shift', buffered: false });
  return () => {
    observer?.disconnect();
    if (timer) clearTimeout(timer);
    host = observer = burst = timer = null;
    shifts.length = actions.length = 0;
    minute = { from: -Infinity, lines: 0 };
    skipped = 0;
  };
}
