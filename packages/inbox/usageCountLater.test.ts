/**
 * A count that is in no hurry (usageApi.ts `countUsage(fact, 'later')`, the list view a window has chosen): it asks
 * for no request of its own while the page loads. It goes with the next batch, or by itself after ten minutes.
 * Before this, every page load sent a usage request five seconds in.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { USAGE_MAX_BATCH_KEYS, USAGE_USE_FACTS, USAGE_WINDOW_FACTS } from '@plannotator/core/usage-metrics';
import { countUsage, resetUsageCountsForTests } from './usageApi';

type Timer = { fn: () => void; ms: number; cleared: boolean };

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realFetch = globalThis.fetch;
let timers: Timer[] = [];
let bodies: string[] = [];

beforeEach(() => {
  resetUsageCountsForTests();
  timers = [];
  bodies = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const timer: Timer = { fn, ms: ms ?? 0, cleared: false };
    timers.push(timer);
    return timer as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: unknown) => {
    if (timer && typeof timer === 'object') (timer as Timer).cleared = true;
  }) as unknown as typeof clearTimeout;
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(String(init?.body ?? ''));
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  resetUsageCountsForTests();
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  globalThis.fetch = realFetch;
});

const live = () => timers.filter((t) => !t.cleared);

test('a count in no hurry starts no five-second request; it waits ten minutes for company', () => {
  countUsage('inbox.view.grouped', 'later');
  countUsage('inbox.view.grouped', 'later');
  expect(live().map((t) => t.ms)).toEqual([600_000]);
  expect(bodies).toEqual([]);
});

test('the next ordinary count takes it along in one request, and the ten-minute wait is dropped', () => {
  countUsage('inbox.view.list', 'later');
  countUsage('inbox.filters.project');
  expect(live().map((t) => t.ms).sort((a, b) => a - b)).toEqual([5_000, 600_000]);
  live().find((t) => t.ms === 5_000)!.fn();
  expect(bodies.length).toBe(1);
  expect(JSON.parse(bodies[0]!).counts).toEqual({ 'inbox.view.list': 1, 'inbox.filters.project': 1 });
  expect(live()).toEqual([]);
});

test('a batch over the 32 keys the server reads goes as several posts: nothing is dropped, and only listed facts leave', () => {
  const facts = USAGE_USE_FACTS.map((u) => u.path).slice(0, 70);
  for (const f of facts) countUsage(f, 'later');
  countUsage('inbox.window.opened');
  live().find((t) => t.ms === 5_000)!.fn();
  const batches = bodies.map((b) => JSON.parse(b).counts as Record<string, number>);
  expect(batches.map((c) => Object.keys(c).length)).toEqual([32, 32, 7]);
  const sent = batches.flatMap((c) => Object.keys(c));
  expect(sent.sort()).toEqual([...facts, 'inbox.window.opened'].sort());
  for (const key of sent) expect(USAGE_WINDOW_FACTS as readonly string[]).toContain(key);
  expect(USAGE_MAX_BATCH_KEYS).toBe(32);
});

test('alone, it goes by itself when the ten minutes are up', () => {
  countUsage('inbox.view.agents', 'later');
  live()[0]!.fn();
  expect(bodies.length).toBe(1);
  expect(JSON.parse(bodies[0]!).counts).toEqual({ 'inbox.view.agents': 1 });
});
