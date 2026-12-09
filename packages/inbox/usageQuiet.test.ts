/**
 * Off means quiet (usageApi.ts `counting`): with usage off (the Settings switch, DO_NOT_TRACK, NO_ANON_PING, CI, a dev
 * build) a window posts no counts. It learns the state once, with its first batch (one GET /api/inbox/usage, never
 * one a press), and again whenever Settings reads or changes the switch. Before this, every window posted every batch
 * and each one made the server clear its usage files.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { countUsage, readUsage, resetUsageCountsForTests, saveUsage } from './usageApi';
import { firstUseToday, resetUsageMarksForTests } from './usageMarks';

type Timer = { fn: () => void; ms: number; cleared: boolean };

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realFetch = globalThis.fetch;
let timers: Timer[] = [];
let calls: { method: string; path: string }[] = [];
/** What GET and POST /api/inbox/usage answer. */
let state = { on: true, off: null as string | null };

beforeEach(() => {
  resetUsageCountsForTests(null);
  resetUsageMarksForTests();
  timers = [];
  calls = [];
  state = { on: true, off: null };
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const timer: Timer = { fn, ms: ms ?? 0, cleared: false };
    timers.push(timer);
    return timer as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: unknown) => {
    if (timer && typeof timer === 'object') (timer as Timer).cleared = true;
  }) as unknown as typeof clearTimeout;
  globalThis.fetch = (async (url: unknown, init?: { method?: string; body?: unknown }) => {
    const path = new URL(String(url), 'http://127.0.0.1').pathname;
    const method = init?.method ?? 'GET';
    calls.push({ method, path });
    if (path.endsWith('/usage/count')) return new Response(null, { status: 204 });
    if (method === 'POST') state = { on: JSON.parse(String(init!.body)).on, off: JSON.parse(String(init!.body)).on ? null : 'setting' };
    return Response.json(state);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  resetUsageCountsForTests();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  globalThis.fetch = realFetch;
});

const flushBatch = () => timers.filter((t) => !t.cleared && t.ms === 5_000).forEach((t) => t.fn());
const settle = () => new Promise<void>((done) => queueMicrotask(() => realSetTimeout(done, 5)));
const posts = () => calls.filter((c) => c.path.endsWith('/usage/count')).length;
const reads = () => calls.filter((c) => c.method === 'GET').length;

test('off (DO_NOT_TRACK here): the first batch asks once, posts nothing, and later counts start no batch at all', async () => {
  state = { on: true, off: 'DO_NOT_TRACK' };
  countUsage('inbox.filters.project');
  countUsage('ui.nav.inbox', 'later');
  flushBatch();
  await settle();
  expect({ reads: reads(), posts: posts() }).toEqual({ reads: 1, posts: 0 });
  // Known off: a press adds nothing and arms no timer, so no request ever follows.
  timers = [];
  countUsage('inbox.grid.opened');
  countUsage('ui.head.close', 'later');
  expect(timers).toEqual([]);
  expect({ reads: reads(), posts: posts() }).toEqual({ reads: 1, posts: 0 });
});

test('on: the first batch asks once, then posts; later batches post without asking again', async () => {
  countUsage('inbox.filters.project');
  flushBatch();
  await settle();
  expect({ reads: reads(), posts: posts() }).toEqual({ reads: 1, posts: 1 });
  countUsage('inbox.grid.opened');
  flushBatch();
  await settle();
  expect({ reads: reads(), posts: posts() }).toEqual({ reads: 1, posts: 2 });
});

test('the Settings switch: off drops what waits and stops counting; on again counts and posts', async () => {
  countUsage('inbox.filters.project');
  await saveUsage(false);
  flushBatch();
  expect(timers.filter((t) => !t.cleared)).toEqual([]);
  countUsage('inbox.grid.opened');
  expect(timers.filter((t) => !t.cleared)).toEqual([]);
  await saveUsage(true);
  countUsage('inbox.grid.opened');
  flushBatch();
  await settle();
  // Two switch writes, no GET (the writes' answers told the state), and one post.
  expect({ reads: reads(), posts: posts() }).toEqual({ reads: 0, posts: 1 });
});

test('Settings → About reading the state teaches the window too, so its batches need no read of their own', async () => {
  state = { on: false, off: 'setting' };
  await readUsage();
  countUsage('inbox.filters.project');
  expect(timers).toEqual([]);
  expect({ reads: reads(), posts: posts() }).toEqual({ reads: 1, posts: 0 });
});

test('turned on mid-day: a control used while off counts at its next use today; read again while on, nothing resets', async () => {
  await saveUsage(false);
  // Used while off: the day remembers it, and the count it made went nowhere.
  expect(firstUseToday('ui.head.close')).toBe(true);
  expect(firstUseToday('ui.head.close')).toBe(false);
  await saveUsage(true);
  expect(firstUseToday('ui.head.close')).toBe(true);
  // On, and on again (Settings reading the state): still once a day.
  await readUsage();
  expect(firstUseToday('ui.head.close')).toBe(false);
});

test('a page that hides before it learned the state posts its counts once, with no read, and nothing after', async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { visibilityState: 'hidden' }, configurable: true, writable: true });
  try {
    countUsage('inbox.filters.project');
    countUsage('ui.nav.inbox', 'later');
    // The batch goes while the page is hidden (as its hiding sends it): at once, keepalive, no GET first.
    flushBatch();
    await settle();
    expect({ reads: reads(), posts: posts() }).toEqual({ reads: 0, posts: 1 });
    // Nothing waits to go again: the ten-minute timer went with it, and a second send has nothing.
    for (const t of timers.filter((t) => !t.cleared)) t.fn();
    await settle();
    expect({ reads: reads(), posts: posts() }).toEqual({ reads: 0, posts: 1 });
  } finally {
    if (had) Object.defineProperty(globalThis, 'document', had);
    else delete (globalThis as { document?: unknown }).document;
  }
});
