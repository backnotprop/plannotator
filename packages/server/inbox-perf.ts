/**
 * The Inbox's performance timings, the server's side. Only with the debug log on (`PLANNOTATOR_INBOX_DEBUG=1` or
 * `inboxDebug: true`); off, the server never wraps its handler and `perfPhase` is one number compare:
 *
 * - Every `/api/inbox/` answer carries a `Server-Timing` header: `app` (the whole handler) and the named phases
 *   the handler ran inside `perfPhase` (`rows`, `thread`, `disk`, `json`, ...). The browser's DevTools show it
 *   under Network → Timing.
 * - A request slower than `INBOX_SLOW_REQUEST_MS` writes one `slow_req` line with its phases, and a stalled event
 *   loop (a timer firing late by `INBOX_LOOP_STALL_MS` or more: synchronous work no request owns) writes a
 *   `loop_stall` line. The line names the synchronous work that ran longest since the watch's last tick (`in`,
 *   with `in_ms`) and the request route it ran for (`route`), so a stall says what held the loop: each request's
 *   synchronous part, every `perfPhase`, and the heavy sections wrapped in `syncSection` (timer bodies, the
 *   tailscale CLI, the debug log's writes) count. When nothing measured ran long, `last` names the section entered
 *   last.
 * - Always, debug log on or off: each `syncSection` run is counted by name, per minute, and the health answer's
 *   `timers` says, for the last `INBOX_TIMER_STATS_MINUTES` minutes, how often each ran and how long it took
 *   (`inboxTimerStats`): what keeps an idle Inbox busy, read from the running server. Names only, never data.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** A request at least this slow writes a `slow_req` line (debug log on only). */
export const INBOX_SLOW_REQUEST_MS = 200;
/** A timer at least this late writes a `loop_stall` line (debug log on only). */
export const INBOX_LOOP_STALL_MS = 100;
/**
 * How often the loop watch ticks. A block is measured from the tick it delays, so a block only counts as a stall
 * when it runs `INBOX_LOOP_STALL_MS` past the next tick: up to this many ms of a block can go unseen.
 */
export const INBOX_LOOP_TICK_MS = 250;

interface Phase {
  name: string;
  dur: number;
}

/** A request's phases, and its route (the debug log's words for it), for the loop watch's attribution. */
interface Timed {
  list: Phase[];
  route: string;
}

const phases = new AsyncLocalStorage<Timed>();

// ── What held the loop (the `loop_stall` line's attribution) ──

/** Since the loop watch's last tick: the named synchronous section that ran longest, with its request's route. */
let slowest: { name: string; ms: number; route: string | null } | null = null;
/** Since the last tick: the request whose synchronous part (up to its first await) ran longest. */
let slowestHandler: { ms: number; route: string } | null = null;
/** The section entered last, whatever its length. */
let lastSection: { name: string; route: string | null } | null = null;
/** Since the last tick: the time inside any named section, a nested one counted once (`timed_ms`). */
let timedMs = 0;
let timedDepth = 0;
/** Since the last tick: the section with the most time of its own, what ran inside it left out (`self`). */
let slowestSelf: { name: string; ms: number } | null = null;
/** Time of the sections that ended inside the one running now. */
let innerMs = 0;
/** The process's page-ins and preemptions as of the last tick (`machineWaits`). */
let waitsAt = { faults: 0, preempted: 0 };

const machineWaits = (): { faults: number; preempted: number } => {
  const used = process.resourceUsage();
  return { faults: used.majorPageFault, preempted: used.involuntaryContextSwitches };
};

const noteSection = (name: string, ms: number, self: number, route: string | null): void => {
  if (!slowestSelf || self > slowestSelf.ms) slowestSelf = { name, ms: self };
  lastSection = { name, route };
  if (!slowest || ms > slowest.ms) slowest = { name, ms, route };
};

// ── How often each section ran, and for how long (the health answer's `timers`) ──

/** How many minutes back the health answer's `timers` reach. */
export const INBOX_TIMER_STATS_MINUTES = 5;

interface SectionMinute {
  minute: number;
  runs: number;
  ms: number;
  max: number;
}

/** Per section name: one slot per minute, `INBOX_TIMER_STATS_MINUTES` of them, reused as the minutes go by. */
const sectionMinutes = new Map<string, SectionMinute[]>();

const countSection = (name: string, ms: number, at: number): void => {
  const minute = Math.floor(at / 60_000);
  let slots = sectionMinutes.get(name);
  if (!slots) sectionMinutes.set(name, (slots = []));
  const slot = minute % INBOX_TIMER_STATS_MINUTES;
  let one = slots[slot];
  if (!one || one.minute !== minute) slots[slot] = one = { minute, runs: 0, ms: 0, max: 0 };
  one.runs += 1;
  one.ms += ms;
  if (ms > one.max) one.max = ms;
};

/** One section over the last minutes: how many runs, their total and their longest, in ms. */
export interface InboxTimerStat {
  name: string;
  runs: number;
  ms: number;
  max_ms: number;
}

/** Every section that ran in the last `INBOX_TIMER_STATS_MINUTES` minutes (this one included), the costliest first. */
export function inboxTimerStats(at: number = Date.now()): InboxTimerStat[] {
  const from = Math.floor(at / 60_000) - INBOX_TIMER_STATS_MINUTES;
  const out: InboxTimerStat[] = [];
  for (const [name, slots] of sectionMinutes) {
    let runs = 0;
    let ms = 0;
    let max = 0;
    for (const one of slots) {
      if (!one || one.minute <= from) continue;
      runs += one.runs;
      ms += one.ms;
      max = Math.max(max, one.max);
    }
    if (runs > 0) out.push({ name, runs, ms: Math.round(ms), max_ms: Math.round(max) });
  }
  return out.sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name));
}

/**
 * Run `fn`, synchronous work only, as a named section: counted for the health answer's `timers`, and, with a loop
 * watch running (debug log on), one the loop watch can name when the loop stalls.
 */
export function syncSection<T>(name: string, fn: () => T): T {
  const started = performance.now();
  const before = innerMs;
  innerMs = 0;
  timedDepth += 1;
  try {
    return fn();
  } finally {
    const ms = performance.now() - started;
    const self = ms - innerMs;
    innerMs = before + ms;
    timedDepth -= 1;
    if (timedDepth === 0) timedMs += ms;
    countSection(name, ms, Date.now());
    if (loopWatches > 0) noteSection(name, ms, self, phases.getStore()?.route ?? null);
  }
}

/**
 * What the loop watch names for a stall: `in`, the named section that ran longest since the last tick (`in_ms`),
 * and `route`, the request it ran for; `handler_ms` and `handler_route`, the longest synchronous part of a request
 * handler; `last`, when no section ran, the one entered last; `cpu_ms`, the process's CPU time over the late tick
 * (`ms` + `INBOX_LOOP_TICK_MS` of wall time): close to it, the Inbox's own work held the loop (GC included); far below
 * it, the machine did not give the Inbox the CPU. It counts every thread of the process, so it can exceed the wall time.
 * `heap_mb` and `rss_mb`: the process's memory at the stall (a large heap makes collections long).
 * `self`, `self_ms`: the section that took the most time of its own, without the ones inside it: the step of a timer that waited.
 * `timed_ms`: the time inside every named section since the last tick; far below the stall, `in` is not its cause.
 * `faults`: pages read back from disk (memory was short); `preempted`: times the CPU was taken away. A low `cpu_ms`
 * with few of either is a call that waited, usually on the disk.
 */
export interface StallCause {
  in: string | null;
  in_ms?: number;
  self?: string;
  self_ms?: number;
  timed_ms?: number;
  faults?: number;
  preempted?: number;
  route?: string | null;
  handler_ms?: number;
  handler_route?: string;
  last?: string | null;
  cpu_ms?: number;
  heap_mb?: number;
  rss_mb?: number;
}

function takeStallCause(): StallCause {
  const top = slowest;
  const handler = slowestHandler;
  const self = slowestSelf;
  slowest = slowestSelf = null;
  slowestHandler = null;
  const waits = machineWaits();
  const about = { timed_ms: Math.round(timedMs), faults: waits.faults - waitsAt.faults, preempted: waits.preempted - waitsAt.preempted };
  timedMs = 0;
  waitsAt = waits;
  const cause: StallCause = top ? { in: top.name, in_ms: Math.round(top.ms), route: top.route } : { in: null, last: lastSection?.name ?? null, route: lastSection?.route ?? null };
  Object.assign(cause, about);
  if (self) Object.assign(cause, { self: self.name, self_ms: Math.round(self.ms) });
  if (handler) {
    cause.handler_ms = Math.round(handler.ms);
    cause.handler_route = handler.route;
  }
  return cause;
}

/** Servers in this process timing their requests (debug log on). At 0, `perfPhase` just runs `fn`. */
let timedServers = 0;

/** A server with the debug log on times its requests until the returned release (its stop). */
export function retainPerfPhases(): () => void {
  timedServers++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    timedServers--;
  };
}

/** Run `fn` as a named phase of the current request (a no-op outside one, and while no server times). Synchronous work only. */
export function perfPhase<T>(name: string, fn: () => T): T {
  if (timedServers === 0) return fn();
  const timed = phases.getStore();
  if (!timed) return fn();
  const started = performance.now();
  const before = innerMs;
  innerMs = 0;
  timedDepth += 1;
  try {
    return fn();
  } finally {
    const dur = performance.now() - started;
    const self = dur - innerMs;
    innerMs = before + dur;
    timedDepth -= 1;
    if (timedDepth === 0) timedMs += dur;
    timed.list.push({ name, dur });
    if (loopWatches > 0) noteSection(name, dur, self, timed.route);
  }
}

/** Adds to the current request's route in the stall lines (an MCP call's tool: every one has the same path). */
export function nameTimedRoute(name: string): void {
  const timed = phases.getStore();
  if (timed) timed.route = `${timed.route} ${name}`;
}

/** Header-safe: `rows;dur=12.3, json;dur=1.2, app;dur=14.0`. Repeated phases are summed. */
export function serverTimingHeader(list: readonly Phase[], total: number): string {
  const sums = new Map<string, number>();
  for (const p of list) sums.set(p.name, (sums.get(p.name) ?? 0) + p.dur);
  const parts = [...sums.entries()].map(([name, dur]) => `${name};dur=${dur.toFixed(1)}`);
  parts.push(`app;dur=${total.toFixed(1)}`);
  return parts.join(", ");
}

/**
 * Routes that wait or stream by design: an agent's bridge long-poll (up to 25 s), the event stream, a linked
 * machine's forward, an upload. They still get Server-Timing; a `slow_req` line for them would only repeat the
 * request's own `req_end` and bury the slow reads.
 */
const WAITING_ROUTE = /^\/api\/inbox\/(?:bridge\/poll$|events$|m\/|uploads(?:\/|$))/;

export interface SlowRequest {
  route: string;
  ms: number;
  phases: Record<string, number>;
}

/**
 * `handle`, timed: phases are collected for each `/api/inbox/` request and sent back as `Server-Timing`.
 * `onSlow` (the debug log's, when it is on) hears of a request slower than `INBOX_SLOW_REQUEST_MS`.
 */
export function withServerTiming<Via extends string>(
  handle: (req: Request, via: Via) => Promise<Response>,
  routeOf: (pathname: string) => string,
  onSlow: ((slow: SlowRequest) => void) | null,
): (req: Request, via: Via) => Promise<Response> {
  return (req, via) => {
    const list: Phase[] = [];
    const started = performance.now();
    let route = "";
    try {
      route = routeOf(new URL(req.url, "http://127.0.0.1").pathname);
    } catch {
      // The handler answers a URL it cannot read; the timing names no route.
    }
    return phases.run({ list, route }, async () => {
      // The handler's synchronous part (up to its first await), for the loop watch.
      const syncStarted = performance.now();
      const pending = handle(req, via);
      if (loopWatches > 0) {
        const ms = performance.now() - syncStarted;
        if (!slowestHandler || ms > slowestHandler.ms) slowestHandler = { ms, route };
      }
      const response = await pending;
      const total = performance.now() - started;
      let pathname = "";
      try {
        pathname = new URL(req.url, "http://127.0.0.1").pathname;
      } catch {
        return response;
      }
      if (!pathname.startsWith("/api/inbox/")) return response;
      try {
        response.headers.set("Server-Timing", serverTimingHeader(list, total));
      } catch {
        // Headers that cannot change: the answer matters more than the timing.
      }
      if (onSlow && total >= INBOX_SLOW_REQUEST_MS && !WAITING_ROUTE.test(pathname)) {
        const named: Record<string, number> = {};
        for (const p of list) named[p.name] = Math.round((named[p.name] ?? 0) + p.dur);
        try {
          onSlow({ route: routeOf(pathname), ms: Math.round(total), phases: named });
        } catch {
          // The log never gets in the Inbox's way.
        }
      }
      return response;
    });
  };
}

/**
 * Notes a stalled event loop: a timer meant to fire every 250 ms that fires late by `INBOX_LOOP_STALL_MS` or more,
 * with what held it (`StallCause`). Only started with the debug log on. Returns the stop.
 */
let loopWatches = 0;
/** How many loop watches run in this process (tests: none while every Inbox has the debug log off). */
export function runningLoopWatches(): number {
  return loopWatches;
}

export function watchLoopStalls(onStall: (ms: number, cause: StallCause) => void): () => void {
  loopWatches++;
  let stopped = false;
  if (loopWatches === 1) {
    timedMs = 0;
    waitsAt = machineWaits();
  }
  let expected = performance.now() + INBOX_LOOP_TICK_MS;
  let cpuAt = process.cpuUsage();
  const timer = setInterval(() => {
    const now = performance.now();
    const late = now - expected;
    expected = now + INBOX_LOOP_TICK_MS;
    const cause = takeStallCause();
    const cpu = process.cpuUsage(cpuAt);
    cpuAt = process.cpuUsage();
    if (late >= INBOX_LOOP_STALL_MS) {
      try {
        const memory = process.memoryUsage();
        onStall(Math.round(late), { ...cause, cpu_ms: Math.round((cpu.user + cpu.system) / 1000), heap_mb: Math.round(memory.heapUsed / 1048576), rss_mb: Math.round(memory.rss / 1048576) });
      } catch {
        // Never in the way.
      }
    }
  }, INBOX_LOOP_TICK_MS);
  (timer as { unref?: () => void }).unref?.();
  return () => {
    if (stopped) return;
    stopped = true;
    loopWatches--;
    if (loopWatches === 0) {
      slowest = slowestSelf = null;
      slowestHandler = null;
      lastSection = null;
    }
    clearInterval(timer);
  };
}
