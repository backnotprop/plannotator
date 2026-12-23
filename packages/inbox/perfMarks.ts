/**
 * The Inbox window's performance marks, only while the Inbox's debug log is on (`PLANNOTATOR_INBOX_DEBUG=1` or
 * `inboxDebug: true`; the window learns it from the answers, debugLog.ts). Then each key interaction leaves one
 * `performance.measure` named `pn:<what>` (Chrome DevTools → Performance shows them under Timings), from the
 * moment it starts to the next frame the browser draws after it, which is what the person waits for.
 *
 *   pn:first-list      page start → the first list drawn
 *   pn:thread-open     a thread's read starts → its messages drawn (detail: messages)
 *   pn:list-back       a thread closed (the route's hashchange) → the list drawn beside no thread
 *   pn:refresh         Refresh pressed → the list the window holds drawn
 *   pn:refresh-read    the same press → the rows its list read brought drawn (detail: rows)
 *   pn:record-refresh  an event from the server → the list and the open thread read again and drawn
 *   pn:theme           the light/dark switch → the next frame (pn:theme-settled: → the main thread is free again)
 *   pn:expand-all      "Expand all messages" → drawn
 *   pn:keystroke       a key in the reply box → the next frame; only noted when ≥ 50 ms
 *   pn:send            a Send pressed → its box cleared → its reply drawn → the main thread free again
 *
 * A slow refresh, refresh-read, record-refresh, thread-open or send writes its `slow_ui` line with a breakdown of where the time went
 * (perfBreakdown.ts); a long frame of 200 ms or more writes a `stall` line.
 * Debug off, every entry point returns after one boolean check: no clock read, no frame callback, no measure,
 * no observer.
 * - An interaction slower than SLOW_UI_MS is also written to the debug log (`slow_ui`), with the page's memory then
 *   (`heap`, `heap_limit`, `imgs`, `nodes`; debugLog.ts `debugMemory`).
 * - `localStorage['plannotator-inbox-perf'] = '1'` (or `#perf=1` once in the address; `#perf=0` turns it off) also shows a small overlay with
 *   the last timings and the long tasks, while debug is on. Nothing is sent anywhere else.
 *
 * Entries are cleared as they are made, so a window open for weeks keeps none: an observer hears each one first.
 */
import { debugLogOn, debugMemory, debugNote, openRoute, whenDebugLogStops } from './debugLog';
import { listRowOrder } from './listRows';
import { breakdownSpent, noteRecordHeard, startBreakdown, writeSlowMoment } from './perfBreakdown';

export type PerfWhat = 'first-list' | 'thread-open' | 'list-back' | 'refresh' | 'refresh-read' | 'record-refresh' | 'theme' | 'theme-settled' | 'expand-all' | 'keystroke' | 'send';
/** The moments whose slow line perfBreakdown.ts writes, with its breakdown, instead of the measure observer. */
const BROKEN_DOWN = new Set<string>(['refresh', 'refresh-read', 'record-refresh', 'thread-open', 'send']);

/** An interaction at least this slow is written to the debug log (when it is on). */
export const SLOW_UI_MS = 100;
const KEYSTROKE_NOTE_MS = 50;
const OVERLAY_KEY = 'plannotator-inbox-perf';

const supported = typeof performance !== 'undefined' && typeof performance.measure === 'function' && typeof window !== 'undefined';
let listening = false;

/** The one check every entry point makes: debug on (and a browser that can measure). The first yes starts the listeners. */
export function perfOn(): boolean {
  if (!supported || !debugLogOn()) return false;
  if (!listening) startListening();
  return true;
}

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
/** Bumped each time the window is hidden: an interaction that started before then holds the hidden time too, so it is dropped. */
let hiddenTimes = 0;

/** When an interaction started, and how many hides the window had had then. Null: not timed (debug off, or hidden). */
export interface PerfStart {
  at: number;
  hides: number;
  /** perfBreakdown.ts's own time then, so a slow line says what the breakdown itself cost. */
  spent?: number;
}
/** An interaction starts now: timed only while debug is on and the window is shown. */
export function perfStart(at?: number): PerfStart | null {
  if (!perfOn() || !visible()) return null;
  return { at: at ?? performance.now(), hides: hiddenTimes, spent: breakdownSpent() };
}
/** A record was heard (App.tsx): the start of its refresh, and one more for the next slow line's `recs2s`. */
export function perfRecordHeard(): PerfStart | null {
  const start = perfStart();
  if (start) noteRecordHeard(start.at);
  return start;
}

/** At most one frame waited on per interaction kind (a burst of events or keys is timed from its first). */
const pending = new Map<PerfWhat, object>();
/** One channel for every wait (a task after the frame's paint), its callbacks in order. */
let channel: MessageChannel | null = null;
const afterPaint: (() => void)[] = [];

/**
 * After the next frame is drawn: a rAF, then a task (the frame's paint happens between them). Nothing while the
 * window is hidden (a hidden window draws no frames), nothing when one is already waited on for `what`, and
 * nothing if the window was hidden at any moment since the interaction started.
 */
function afterNextFrame(what: PerfWhat, start: PerfStart, done: (now: number, frame: number) => void): void {
  if (!visible() || start.hides !== hiddenTimes || pending.has(what)) return;
  const token = {};
  pending.set(what, token);
  requestAnimationFrame(() => {
    const frame = performance.now();
    if (!channel) {
      channel = new MessageChannel();
      channel.port1.onmessage = () => afterPaint.shift()?.();
    }
    afterPaint.push(() => {
      if (pending.get(what) === token) pending.delete(what);
      if (start.hides === hiddenTimes && listening) done(performance.now(), frame);
    });
    channel.port2.postMessage(0);
  });
}

/** Leave a `pn:<what>` measure from `start` (a `performance.now()` time) to now. Called past the gate only. */
function perfMeasure(what: PerfWhat, start: number, detail?: Record<string, number>): void {
  try {
    const end = performance.now();
    performance.measure(`pn:${what}`, { start, end, detail });
    // Heard by the observer below, then dropped: the timeline never grows.
    performance.clearMeasures(`pn:${what}`);
  } catch {
    // Never in the way.
  }
}

/**
 * From `start` (perfStart) to the next frame drawn. Called when the moment's data is in hand (`landed`): a slow
 * moment of `BROKEN_DOWN` writes its line with the breakdown (perfBreakdown.ts), and its first drawn
 * record-refresh is the reply a Send waits for.
 */
export function perfUntilNextFrame(what: PerfWhat, start: PerfStart | null, detail?: Record<string, number>, extra?: Record<string, number>): void {
  if (!start || !perfOn()) return;
  const landed = performance.now();
  afterNextFrame(what, start, (end, frame) => {
    perfMeasure(what, start.at, detail);
    if (BROKEN_DOWN.has(what) && end - start.at >= SLOW_UI_MS) {
      writeSlowMoment(what, { start: start.at, landed, frame, end, spent: start.spent }, { n: detail?.messages ?? detail?.rows, ...extra });
    }
    if (what === 'record-refresh') replyDrawn(end);
  });
}

// ───────── a Send: pressed → cleared → its reply drawn → idle ─────────
/** How long a cleared Send waits for its reply to be drawn before it is timed without one. */
const REPLY_WAIT_MS = 4000;
interface Sending {
  start: PerfStart;
  clear?: number;
  clearFrame?: number;
  reply?: number;
  done?: boolean;
}
let sending: Sending | null = null;

/** The reply's `sending` turned on (Thread.tsx): `send_press` as before, and a Send timed from now. */
export function perfSendPress(thread: string): void {
  debugNote('send_press', { thread });
  if (!perfOn()) return;
  const start = perfStart();
  sending = start ? { start } : null;
}
/** Its `sending` turned off, the box cleared: `send_clear` as before, then its next frame, its reply, and idle. */
export function perfSendClear(thread: string): void {
  debugNote('send_clear', { thread });
  const send = sending;
  if (!send || !perfOn()) return;
  send.clear = performance.now();
  afterNextFrame('send', send.start, (now) => {
    send.clearFrame = now;
    if (send.reply !== undefined) sendSettled(send);
    else setTimeout(() => sendSettled(send), REPLY_WAIT_MS);
  });
}
function replyDrawn(at: number): void {
  const send = sending;
  if (!send || send.reply !== undefined || at < send.start.at) return;
  send.reply = at;
  if (send.clearFrame !== undefined) sendSettled(send);
}
/** The Send's frames are in: the first idle moment after, then its line if it was slow. */
function sendSettled(send: Sending): void {
  if (send.done || sending !== send) return;
  send.done = true;
  const idle = (window as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 0));
  idle(
    () => {
      if (sending === send) sending = null;
      if (send.start.hides !== hiddenTimes || !listening) return;
      const end = performance.now();
      const at = send.start.at;
      perfMeasure('send', at);
      if (end - at < SLOW_UI_MS) return;
      const since = (t: number | undefined) => (t === undefined ? undefined : Math.round(t - at));
      writeSlowMoment('send', { start: at, end, spent: send.start.spent }, { clear: since(send.clear), clear_frame: since(send.clearFrame), reply: since(send.reply), idle: since(end) });
    },
    { timeout: 2000 },
  );
}

/** An interaction that starts now: to the next frame, then (theme only) to the first idle moment after it. */
export function perfInteraction(what: 'theme' | 'expand-all', messages?: number): void {
  const start = perfStart();
  if (!start) return;
  const detail = messages === undefined ? undefined : { messages };
  afterNextFrame(what, start, () => {
    perfMeasure(what, start.at, detail);
    if (what === 'theme') {
      const idle = (window as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (idle) idle(() => start.hides === hiddenTimes && perfMeasure('theme-settled', start.at), { timeout: 5000 });
    }
  });
}

/** A key in the reply box, timed from the key's event. Only a slow one leaves a measure. */
export function perfKeystroke(): void {
  if (!perfOn()) return;
  const start = perfStart((window.event as Event | undefined)?.timeStamp || performance.now());
  if (!start) return;
  afterNextFrame('keystroke', start, (now) => {
    if (now - start.at >= KEYSTROKE_NOTE_MS) perfMeasure('keystroke', start.at);
  });
}

/** Refresh pressed (click, key or a phone's pull): timed from the event itself when one is being handled. */
export function perfRefreshPress(): PerfStart | null {
  if (!perfOn()) return null;
  const event = window.event as Event | undefined;
  return perfStart(event && OPEN_INPUTS.has(event.type) ? event.timeStamp : undefined);
}

/**
 * The thread being opened and when its read started. One thread opens at a time: another thread's open replaces
 * it; a second read of the same thread (a retry, an event's re-read) keeps the first start, so a slow open is
 * timed whole. A read that lands after the person left that thread ends it, so a later open starts afresh.
 */
let opening: { threadId: string; start: PerfStart; input?: number } | null = null;
/** A press or route change older than this when a thread's read starts is not that open's. */
const OPEN_INPUT_FRESH_MS = 1000;
const OPEN_INPUTS = new Set(['click', 'pointerup', 'keydown', 'hashchange', 'popstate']);
export function perfThreadOpenStart(threadId: string): void {
  if (opening?.threadId === threadId || !perfOn()) return;
  const start = perfStart();
  // `input`: from the click (or key, or the route's change) that opened it to this read's start, when known.
  const event = window.event as Event | undefined;
  const from = event && OPEN_INPUTS.has(event.type) ? event.timeStamp : routeChangedAt;
  const input = start && from !== null && from <= start.at && start.at - from < OPEN_INPUT_FRESH_MS ? Math.round(start.at - from) : undefined;
  opening = start ? { threadId, start, input } : null;
}
/**
 * A thread read came back: `drawnMessages` when it was applied (its messages go on screen), else null; `shown`
 * whether that thread is still the one on screen. Not applied and not shown: the open was left.
 */
export function perfThreadReadLanded(threadId: string, drawnMessages: number | null, shown: boolean): void {
  if (opening?.threadId !== threadId) return;
  if (drawnMessages !== null) {
    const { start, input } = opening;
    opening = null;
    perfUntilNextFrame('thread-open', start, { messages: drawnMessages }, input === undefined ? undefined : { click: input });
  } else if (!shown) opening = null;
}
export function perfThreadOpenDropped(threadId: string): void {
  if (opening?.threadId === threadId) opening = null;
}

/** When the route last changed (its `hashchange`, which every route write dispatches), heard only while debug is on. */
let routeChangedAt: number | null = null;
/** A route change older than this when the close is drawn is not the close's own. */
const ROUTE_CHANGE_FRESH_MS = 5000;
/**
 * A thread was closed: the list goes back to its full width (and its wide rows). Timed from the route's change, so
 * the commit that drew the list again is inside it, to the next frame drawn. Called from that commit's layout effect
 * (App.tsx); when the close's own hashchange is still the event being handled, its time is taken from it.
 */
export function perfListBack(): void {
  if (!perfOn()) return;
  const event = window.event as Event | undefined;
  const at = event?.type === 'hashchange' ? event.timeStamp : routeChangedAt;
  routeChangedAt = null;
  // A route change from long ago (none heard for this close) lends no start: timed from now instead.
  const now = performance.now();
  perfUntilNextFrame('list-back', perfStart(at !== null && at <= now && now - at < ROUTE_CHANGE_FRESH_MS ? at : now));
}

let firstListDone = false;
let listDrawn = () => {};
/** The window's first list is in hand and drawing: what waits for it (useOverview.tsx's first usage read, which then waits for idle time) starts after it. */
export const firstListDrawn = new Promise<void>((done) => {
  listDrawn = done;
});
/** The first list drawn after the page started (time 0 is the navigation's start). */
export function perfFirstList(sections: readonly { threads: readonly unknown[] }[]): void {
  if (firstListDone) return;
  firstListDone = true;
  listDrawn();
  const start = perfStart(0);
  if (start) perfUntilNextFrame('first-list', start, { rows: sections.reduce((n, section) => n + section.threads.length, 0) });
}

// ───────── listeners: the debug log and the overlay ─────────
interface Seen {
  what: string;
  ms: number;
  at: number;
  detail?: Record<string, number>;
}
const recent: Seen[] = [];
let longTasks = { count: 0, ms: 0, longest: 0 };
let overlay: HTMLElement | null = null;

/**
 * The overlay's own opt-in, on top of the debug log: an exact `perf=1` in the address's hash turns it on for this
 * browser, `perf=0` turns it off. Only that token: agents choose parts of the hash (a linked page's path, a question
 * key), and a `linked=perf-report.html` must not switch anything on.
 */
export function overlayOn(): boolean {
  try {
    const token = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('perf');
    if (token === '1') window.localStorage.setItem(OVERLAY_KEY, '1');
    else if (token === '0') window.localStorage.removeItem(OVERLAY_KEY);
    return window.localStorage.getItem(OVERLAY_KEY) === '1';
  } catch {
    return false;
  }
}

function draw(): void {
  if (!overlay) return;
  const rows = recent
    .slice(-12)
    .reverse()
    .map((s) => `${s.what.padEnd(15)} ${String(Math.round(s.ms)).padStart(6)} ms${s.detail ? `  ${Object.entries(s.detail).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}`);
  overlay.textContent = [`long tasks ${longTasks.count}  ${Math.round(longTasks.ms)} ms  (longest ${Math.round(longTasks.longest)} ms)`, ...rows].join('\n');
}

/** What the listeners left attached, undone when the window hears that debug went off. */
const teardown: (() => void)[] = [];

/** Debug went off (debugLog.ts): every listener, observer and the overlay go, and nothing in flight is measured. */
function stopListening(): void {
  listening = false;
  for (const undo of teardown.splice(0)) {
    try {
      undo();
    } catch {
      // Never in the way.
    }
  }
  overlay = null;
  opening = null;
  sending = null;
  routeChangedAt = null;
  pending.clear();
  hiddenTimes++;
}

let opens: number[] = [];
let refreshes: number[] = [];

/** One line for a minute in which threads were opened or the list refreshed: how long they took, and how much of the list the page holds. */
function noteListMinute(): void {
  if (opens.length === 0 && refreshes.length === 0) return;
  const spread = (name: string, ms: number[]) => {
    const sorted = ms.toSorted((a, b) => a - b);
    const at = (share: number) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!) : undefined);
    return { [`${name}_p50`]: at(0.5), [`${name}_p90`]: at(0.9), [`${name}_max`]: at(1) };
  };
  debugNote('list_minute', {
    ...openRoute(window.location.hash),
    rows: listRowOrder(document.querySelector('.ib-listcol .ib-lbody')).length,
    opens: opens.length,
    ...spread('open', opens),
    refreshes: refreshes.length,
    ...spread('refresh', refreshes),
    ...debugMemory(),
  });
  opens = [];
  refreshes = [];
}

function startListening(): void {
  listening = true;
  teardown.push(whenDebugLogStops(stopListening));
  const onVisibility = () => {
    if (visible()) return;
    hiddenTimes++;
    pending.clear();
  };
  document.addEventListener('visibilitychange', onVisibility);
  teardown.push(() => document.removeEventListener('visibilitychange', onVisibility));
  // The start of a close (perfListBack): capture, so it is heard before the route is read and drawn.
  const onRoute = (event: Event) => {
    routeChangedAt = event.timeStamp;
  };
  window.addEventListener('hashchange', onRoute, true);
  teardown.push(() => window.removeEventListener('hashchange', onRoute, true));
  teardown.push(startBreakdown());
  const everyMinute = setInterval(noteListMinute, 60_000);
  teardown.push(() => {
    clearInterval(everyMinute);
    opens = [];
    refreshes = [];
  });
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const measures = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.name.startsWith('pn:')) continue;
        const what = entry.name.slice(3);
        const detail = (entry as PerformanceMeasure).detail as Record<string, number> | undefined;
        if (what === 'thread-open') opens.push(entry.duration);
        else if (what === 'refresh') refreshes.push(entry.duration);
        const seen: Seen = { what, ms: entry.duration, at: entry.startTime, detail: detail ?? undefined };
        recent.push(seen);
        if (recent.length > 50) recent.splice(0, recent.length - 50);
        // With the page's memory then: a tab about to die of its size says so in its last slow moments.
        if (entry.duration >= SLOW_UI_MS && !BROKEN_DOWN.has(what)) debugNote('slow_ui', { what, ms: Math.round(entry.duration), n: detail?.messages ?? detail?.rows, ...debugMemory() });
      }
      draw();
    });
    measures.observe({ type: 'measure', buffered: false });
    teardown.push(() => measures.disconnect());
  } catch {
    // An older browser: the marks still go to the timeline.
  }
  if (!overlayOn()) return;
  try {
    const tasks = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        longTasks = { count: longTasks.count + 1, ms: longTasks.ms + entry.duration, longest: Math.max(longTasks.longest, entry.duration) };
      }
      draw();
    });
    tasks.observe({ type: 'longtask', buffered: true });
    teardown.push(() => tasks.disconnect());
  } catch {
    // No long-task timing here.
  }
  const box = document.createElement('pre');
  box.setAttribute('data-perf-overlay', '');
  box.setAttribute('aria-hidden', 'true');
  box.style.cssText =
    'position:fixed;right:8px;bottom:8px;z-index:2147483647;margin:0;padding:6px 8px;max-width:420px;font:11px/1.35 ui-monospace,monospace;background:rgba(0,0,0,.78);color:#e6e6e6;border-radius:6px;pointer-events:none;white-space:pre;transition:none';
  overlay = box;
  const attach = () => document.body.appendChild(box);
  if (document.body) attach();
  else window.addEventListener('DOMContentLoaded', attach, { once: true });
  teardown.push(() => {
    window.removeEventListener('DOMContentLoaded', attach);
    box.remove();
  });
  draw();
}
