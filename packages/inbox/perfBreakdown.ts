/**
 * Where a slow moment's time went, for the Inbox's debug log (only while it is on; perfMarks.ts starts and stops this
 * with its own listeners, so with debug off nothing here is registered and nothing runs).
 *
 * While on, it keeps three short rings: the window's recorded `/api/inbox/` requests (debugLog.ts `watchDebugRequests`:
 * start, first byte, end, size, how many others were out, the JSON parse), its long frames (Chrome's
 * `long-animation-frame` timing, else `longtask`), and when records were heard. A slow moment (perfMarks.ts: the
 * first list, a refresh after a record, a thread open, a Send) asks `writeSlowMoment` for its line: the phases, the reads inside it, the
 * long frames that overlap it with the names of our own functions they ran, and the page's shape then. A long frame of
 * STALL_MS or more while the tab is shown writes a `stall` line, at most one per STALL_EVERY_MS.
 *
 * What may enter: numbers, fixed words, route labels with ids written as `id`, and function names from scripts this
 * Inbox served (another origin's, an extension's, are dropped). Never words, titles, names, paths or ids; the server
 * checks each field again (packages/shared/inbox/debug-log.ts `cleanWindowRecord`).
 */
import { inboxUrl } from './inboxUrl';
import { debugLogOn, debugMemory, debugNote, openRoute, watchDebugRequests, type DebugRequestWatch } from './debugLog';
import { DEBUG_SCRIPT, debugRouteLabel, INBOX_DEBUG_TOP, INBOX_DEBUG_PATH } from '../shared/inbox/debug-log';
import { routeOf } from './app/route';
import { shiftFields, startShifts } from './perfShifts';

/** A long frame at least this long, while the tab is shown, is a `stall` line. */
export const STALL_MS = 200;
/** At most one `stall` line this often. */
export const STALL_EVERY_MS = 5000;
/** The records heard this long before a moment are its `recs2s`. */
const RECENT_RECORDS_MS = 2000;
const KEEP_READS = 80;
const KEEP_FRAMES = 60;
const KEEP_HEARD = 100;

interface Read {
  label: string;
  start: number;
  par: number;
  head?: number;
  end?: number;
  bytes?: number;
  parse?: number;
}
interface Script {
  f: string;
  k?: string;
  file?: string;
  /** Where the function starts in its script (Chrome's `sourceCharPosition`): with that build's bundle, a minified name's place. */
  pos?: number;
  ms: number;
}
interface Frame {
  start: number;
  ms: number;
  block: number;
  script: number;
  layout: number;
  forced: number;
  fns: Script[];
}

const reads: Read[] = [];
const frames: Frame[] = [];
const heard: number[] = [];
/** The main-thread time this module itself has spent, in ms: a line's `self_us` is its share. */
let spent = 0;
let lastStall = -Infinity;
/** When the request watch began. */
let watchedFrom = 0;
let observer: PerformanceObserver | null = null;
let stopWatching: (() => void) | null = null;
let stopShifts: (() => void) | null = null;

const clock = () => performance.now();
const push = <T>(ring: T[], item: T, keep: number) => {
  ring.push(item);
  if (ring.length > keep) ring.splice(0, ring.length - keep);
};
/** Runs `work`, adding its time to `spent`; never throws into the page. */
function timed<T>(work: () => T): T | undefined {
  const at = clock();
  try {
    return work();
  } catch {
    return undefined;
  } finally {
    spent += clock() - at;
  }
}

function watch(path: string, inFlight: number): DebugRequestWatch | null {
  return (
    timed(() => {
      const read: Read = { label: debugRouteLabel(path), start: clock(), par: inFlight };
      push(reads, read, KEEP_READS);
      return {
        head: () => void (read.head = clock()),
        end: (bytes: number | undefined) => {
          read.end = clock();
          read.bytes = bytes;
        },
        parsed: (ms: number) => void (read.parse = (read.parse ?? 0) + ms),
      };
    }) ?? null
  );
}

const INVOKER_KINDS = new Set(['classic-script', 'module-script', 'event-listener', 'user-callback', 'resolve-promise', 'reject-promise']);
const FUNCTION_NAME = /^[A-Za-z_$][\w$]{0,47}$/;
type LoafScript = { duration: number; sourceURL?: string; sourceFunctionName?: string; sourceCharPosition?: number; invokerType?: string; forcedStyleAndLayoutDuration?: number };
type Loaf = PerformanceEntry & { blockingDuration?: number; styleAndLayoutStart?: number; scripts?: LoafScript[] };

/**
 * The file of a script from the Inbox's own build, under `/assets/`; null for any other. An extension's, another
 * site's, and a page an agent sent (this origin too, under `/api/`) are never named.
 */
function ourFile(url: string | undefined): string | null {
  const assets = typeof location === 'undefined' ? null : `${location.origin}/assets/`;
  const file = assets && url?.startsWith(assets) ? url.slice(assets.length) : '';
  return DEBUG_SCRIPT.test(file) ? file : null;
}

/** A long frame as the rings keep it. */
export function frameOf(entry: Loaf): Frame {
  const scripts = entry.scripts ?? [];
  const end = entry.startTime + entry.duration;
  const fns = scripts
    .flatMap((script) => {
      const file = ourFile(script.sourceURL);
      return file ? [{ script, file }] : [];
    })
    .map(({ script, file }) => ({
      file,
      f: FUNCTION_NAME.test(script.sourceFunctionName ?? '') ? script.sourceFunctionName! : 'anonymous',
      k: INVOKER_KINDS.has(script.invokerType ?? '') ? script.invokerType : undefined,
      ms: script.duration,
      pos: typeof script.sourceCharPosition === 'number' && script.sourceCharPosition >= 0 ? script.sourceCharPosition : undefined,
    }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, INBOX_DEBUG_TOP);
  return {
    start: entry.startTime,
    ms: entry.duration,
    block: entry.blockingDuration ?? Math.max(0, entry.duration - 50),
    script: scripts.reduce((sum, script) => sum + script.duration, 0),
    layout: entry.styleAndLayoutStart ? Math.max(0, end - entry.styleAndLayoutStart) : 0,
    forced: scripts.reduce((sum, script) => sum + (script.forcedStyleAndLayoutDuration ?? 0), 0),
    fns,
  };
}

const shown = () => typeof document === 'undefined' || document.visibilityState === 'visible';

function heardFrames(entries: PerformanceEntryList): void {
  for (const entry of entries) {
    const frame = frameOf(entry as Loaf);
    push(frames, frame, KEEP_FRAMES);
    if (frame.ms < STALL_MS || !shown() || frame.start + frame.ms - lastStall < STALL_EVERY_MS) continue;
    lastStall = frame.start + frame.ms;
    const fields = { ms: Math.round(frame.ms), block: frame.block, lf_script: frame.script, lf_layout: frame.layout, lf_forced: frame.forced, fns: rounded(frame.fns), ...pageShape(frame.start) };
    debugNote('stall', fields);
  }
}

/** Starts the rings and the long-frame observer (perfMarks.ts, debug on). Returns the teardown. */
export function startBreakdown(): () => void {
  watchedFrom = clock();
  stopWatching = watchDebugRequests(watch);
  const types = typeof PerformanceObserver === 'undefined' ? [] : (PerformanceObserver.supportedEntryTypes ?? []);
  const type = types.includes('long-animation-frame') ? 'long-animation-frame' : types.includes('longtask') ? 'longtask' : null;
  if (type) {
    try {
      observer = new PerformanceObserver((list) => void timed(() => heardFrames(list.getEntries())));
      observer.observe({ type, buffered: false });
    } catch {
      observer = null;
    }
  }
  stopShifts = startShifts({
    timed: (work) => void timed(work),
    around: (start, end) => ({ ...frameFields(start, end), ...pagePlace(), recs2s: recordsBefore(start) }),
  });
  return stopBreakdown;
}

function stopBreakdown(): void {
  stopShifts?.();
  stopShifts = null;
  stopWatching?.();
  stopWatching = null;
  observer?.disconnect();
  observer = null;
  reads.length = 0;
  frames.length = 0;
  heard.length = 0;
  lastStall = -Infinity;
}

/** A record was heard (App.tsx through perfMarks.ts `perfRecordHeard`): `recs2s` counts them. */
export function noteRecordHeard(at: number): void {
  if (observer || stopWatching) push(heard, at, KEEP_HEARD);
}

const PAGE_WORDS = new Set(['inbox', 'settings', 'whats-new', 'drafts', 'tour', 'board', 'reviews', 'prs', 'artifacts', 'scheduled', 'grid']);
const recordsBefore = (at: number) => heard.filter((t) => t <= at && at - t <= RECENT_RECORDS_MS).length;
/** The page the address names, and how its file is open. */
function pagePlace(): Record<string, unknown> {
  const hash = typeof location === 'undefined' ? '' : location.hash;
  let pg: string | undefined;
  try {
    const page = routeOf(hash).page;
    pg = PAGE_WORDS.has(page) ? page : undefined;
  } catch {
    pg = undefined;
  }
  return { pg, view: openRoute(hash).view };
}
/** The page's shape at `at`: what is mounted and open, never what it says. */
function pageShape(at: number): Record<string, unknown> {
  const doc = typeof document === 'undefined' ? null : document;
  const msgs = doc ? doc.getElementsByClassName('ib-message').length : undefined;
  const folded = doc ? doc.getElementsByClassName('ib-message ib-folded').length : 0;
  return {
    ...pagePlace(),
    panes: doc ? doc.querySelectorAll('section.ib-pane').length : undefined,
    msgs,
    msgs_open: msgs === undefined ? undefined : msgs - folded,
    vis: shown(),
    recs2s: recordsBefore(at),
    inflight: reads.filter((read) => read.start < at && (read.end === undefined || read.end > at)).length,
    ...debugMemory(),
  };
}

const rounded = (fns: Script[]) => fns.map((fn) => ({ ...fn, ms: Math.round(fn.ms) }));

/** The moment from `start` to `end`: when its data was in hand (`landed`), and when the next frame began (`frame`). */
export interface MomentSpan {
  start: number;
  end: number;
  landed?: number;
  frame?: number;
  /** `breakdownSpent()` at the start. */
  spent?: number;
}

/** The long frames that overlap a stretch of time, and our longest scripts in them. */
function frameFields(start: number, end: number): Record<string, unknown> {
  const overlapping = frames.filter((frame) => frame.start <= end && frame.start + frame.ms > start);
  if (overlapping.length === 0) return { lf: 0 };
  const fns = new Map<string, Script>();
  for (const fn of overlapping.flatMap((frame) => frame.fns)) {
    const key = `${fn.file ?? ''}:${fn.f}:${fn.k ?? ''}:${fn.pos ?? ''}`;
    const had = fns.get(key);
    fns.set(key, had ? { ...had, ms: had.ms + fn.ms } : { ...fn });
  }
  const sum = (pick: (frame: Frame) => number) => overlapping.reduce((total, frame) => total + pick(frame), 0);
  return {
    lf: overlapping.length,
    lf_max: Math.max(...overlapping.map((frame) => frame.ms)),
    lf_block: sum((frame) => frame.block),
    lf_script: sum((frame) => frame.script),
    lf_layout: sum((frame) => frame.layout),
    lf_forced: sum((frame) => frame.forced),
    fns: rounded([...fns.values()].sort((a, b) => b.ms - a.ms).slice(0, INBOX_DEBUG_TOP)),
  };
}

/**
 * The reads that began before the watch, from the browser's own resource timing: the page's head starts the first list
 * and settings reads (build/inbox-first-list.ts), which no recorder sees and first-list waits for.
 */
function readsBeforeWatch(from: number): Read[] {
  if (from >= watchedFrom) return [];
  const ours = `${location.origin}${inboxUrl('/')}`;
  const log = `${location.origin}${INBOX_DEBUG_PATH}`;
  const early = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((entry) => entry.startTime >= from && entry.startTime < watchedFrom && entry.name.startsWith(ours) && entry.name !== log);
  return early.map((entry, at) => ({
    label: debugRouteLabel(entry.name.slice(location.origin.length)),
    start: entry.startTime,
    par: early.slice(0, at).filter((other) => other.responseEnd > entry.startTime).length,
    head: entry.responseStart || undefined,
    end: entry.responseEnd,
    bytes: entry.decodedBodySize,
  }));
}

/** The breakdown of one moment, from the rings. Every value a whole number of ms or a count, or a fixed word. */
export function momentFields(span: MomentSpan): Record<string, unknown> {
  const inside = [...readsBeforeWatch(span.start), ...reads.filter((read) => read.start >= span.start && read.start <= span.end)];
  const ended = inside.filter((read) => read.end !== undefined);
  const firstStart = inside.length > 0 ? Math.min(...inside.map((read) => read.start)) : undefined;
  const lastEnd = ended.length > 0 ? Math.max(...ended.map((read) => read.end!)) : undefined;
  const parse = inside.reduce((sum, read) => sum + (read.parse ?? 0), 0);
  // The data in hand: from the last parse's end (its body in, plus its parse) to the moment's own landing.
  const lastParsed = ended.length > 0 ? Math.max(...ended.map((read) => read.end! + (read.parse ?? 0))) : undefined;
  const ms = (from: number | undefined, to: number | undefined) => (from === undefined || to === undefined ? undefined : Math.max(0, to - from));
  return {
    land: ms(span.start, span.landed),
    apply: span.landed !== undefined && lastParsed !== undefined && lastParsed <= span.landed ? ms(lastParsed, span.landed) : undefined,
    render: ms(span.landed, span.frame),
    paint: ms(span.frame ?? span.landed, span.end),
    wait: ms(span.start, firstStart),
    net: ms(firstStart, lastEnd),
    parse: inside.length > 0 ? parse : undefined,
    nreads: inside.length,
    kb: ended.length > 0 ? ended.reduce((sum, read) => sum + (read.bytes ?? 0), 0) / 1024 : undefined,
    reads: inside.slice(0, INBOX_DEBUG_TOP).map((read) => ({ r: read.label, ms: ms(read.start, read.end), ttfb: ms(read.start, read.head), b: read.bytes, par: read.par, parse: read.parse })),
    ...frameFields(span.start, span.end),
    ...shiftFields(span.start, span.end),
    ...pageShape(span.start),
  };
}

/**
 * A slow moment's one line: `slow_ui` with `what`, `ms` and `n` as before, and its breakdown. Written a moment after
 * the frame was drawn, so the long frame that drew it has been reported (its entry comes after the frame ends).
 */
export function writeSlowMoment(what: string, span: MomentSpan, extra: Record<string, unknown> = {}): void {
  if (!debugLogOn()) return;
  setTimeout(() => {
    let fields: Record<string, unknown> | undefined;
    timed(() => {
      const late = observer?.takeRecords();
      if (late && late.length > 0) heardFrames(late);
      fields = { what, ms: Math.round(span.end - span.start), ...extra, ...momentFields(span) };
    });
    // This module's own main-thread time from the moment's start through this line, in µs (`breakdownSpent`).
    if (fields) debugNote('slow_ui', { ...fields, self_us: span.spent === undefined ? undefined : Math.round((spent - span.spent) * 1000) });
    // The breakdown failed: the line still goes, in its plain form from before the breakdown.
    else debugNote('slow_ui', { what, ms: Math.round(span.end - span.start), n: extra.n, ...timed(debugMemory) });
  }, 0);
}

/** This module's main-thread time so far (ms): a moment keeps it at its start, and its line says what it grew by. */
export function breakdownSpent(): number {
  return spent;
}
