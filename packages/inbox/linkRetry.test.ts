/**
 * The page's one retry loop for a link that fails fast (linkRetry.ts), on fake timers. What regresses: a link that
 * heals waits for the stream's 25 s window (no read again at 1, 2, 4, 8 s), or is read every 8 s for good; a failure
 * while the stream is heard lately (the link works) starting the loop and reopening a working stream; the stream never
 * reopened after the read lands, or reopened once per tap; the loop running on while hidden or after the stream is heard; taps stacking loops;
 * an Inbox answer (the link works) or a write's failure starting anything; "Reconnecting…" not asked for at once.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { createLinkRetry, LINK_RETRY_MS } from './linkRetry';

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

/** What Safari's fetch rejects with when nothing reached the Inbox. */
const loadFailed = () => new TypeError('Load failed');

function setup(options: { failures?: number; heard?: number } = {}) {
  const log: string[] = [];
  const doc = new EventTarget();
  const state = { visible: true, failuresLeft: options.failures ?? 0, heardAt: options.heard ?? -Infinity };
  // The hooks the window gives it (app/useLinkRetry.ts): the list read reports its own failure to the loop as App's
  // refreshList does (`linkFailed` in its catch), then answers why it failed.
  const loop = createLinkRetry(
    {
      read: async () => {
        log.push(`read@${Date.now() - t0}`);
        if (state.failuresLeft > 0) {
          state.failuresLeft -= 1;
          const cause = loadFailed();
          loop.failed(cause);
          return cause;
        }
        return true;
      },
      reopen: () => log.push(`reopen@${Date.now() - t0}`),
      heardSince: (at) => state.heardAt >= at,
      down: () => log.push('down'),
    },
    { isVisible: () => state.visible, document: doc },
  );
  const t0 = Date.now();
  const show = (visible: boolean) => {
    state.visible = visible;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return { log, loop, state, show, t0 };
}

/** Advance the fake clock in small steps, letting each read's promise settle. */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 250) {
    jest.advanceTimersByTime(Math.min(250, left));
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  }
}

const reads = (log: string[]) => log.filter((line) => line.startsWith('read@'));

test('a fast failure reads the list again at 1, 2, 4 and 8 s until it lands, then reopens the stream once and ends', async () => {
  const s = setup({ failures: 3 });
  s.loop.failed(loadFailed());
  expect(s.log).toEqual(['down']);
  expect(s.loop.running()).toBe(true);
  await pass(1000 + 2000 + 4000 + 8000);
  // Three more failures (each saying "down" again), then the fourth read lands.
  expect(reads(s.log)).toEqual(['read@1000', 'read@3000', 'read@7000', 'read@15000']);
  expect(s.log.filter((line) => line === 'down')).toHaveLength(4);
  expect(s.log.filter((line) => line.startsWith('reopen@'))).toEqual(['reopen@15000']);
  expect(s.loop.running()).toBe(false);
  await pass(60_000);
  expect(reads(s.log)).toHaveLength(4);
});

test('while the link stays down the wait stays at 8 s for about a minute, then 15 s, then every 30 s', async () => {
  const s = setup({ failures: 100 });
  s.loop.failed(loadFailed());
  await pass(114_000);
  expect(reads(s.log)).toEqual([
    'read@1000',
    'read@3000',
    'read@7000',
    'read@15000',
    'read@23000',
    'read@31000',
    'read@39000',
    'read@54000',
    'read@84000',
    'read@114000',
  ]);
  expect(LINK_RETRY_MS.at(-1)).toBe(30_000);
  expect(s.loop.running()).toBe(true);
});

test('a failure while the stream was heard 5 s ago starts nothing: no read, no reopen, no "Reconnecting…"', async () => {
  const s = setup({ heard: Date.now() - 5000 });
  s.loop.failed(loadFailed());
  const timeout = Object.assign(new Error('no answer'), { name: 'InboxReadTimeout' });
  s.loop.failed(timeout);
  expect(s.loop.running()).toBe(false);
  await pass(30_000);
  expect(s.log).toEqual([]);
});

test('a failure on a silent stream whose read then lands reopens the stream exactly once', async () => {
  const s = setup({ failures: 0, heard: Date.now() - 20_000 });
  s.loop.failed(loadFailed());
  expect(s.log).toEqual(['down']);
  await pass(60_000);
  expect(s.log).toEqual(['down', 'read@1000', 'reopen@1000']);
  expect(s.loop.running()).toBe(false);
});

test('a stream heard while the loop waits for its first read ends it with no read and no reopen', async () => {
  const s = setup({ failures: 100 });
  s.loop.failed(loadFailed());
  await pass(500);
  s.state.heardAt = Date.now();
  await pass(30_000);
  expect(reads(s.log)).toEqual([]);
  expect(s.log.some((line) => line.startsWith('reopen@'))).toBe(false);
  expect(s.loop.running()).toBe(false);
});

test('hidden, it stops; shown again with the stream silent, it reads at once and goes on', async () => {
  const s = setup({ failures: 100 });
  s.loop.failed(loadFailed());
  await pass(1000);
  expect(reads(s.log)).toHaveLength(1);
  s.show(false);
  expect(s.loop.running()).toBe(false);
  await pass(60_000);
  expect(reads(s.log)).toHaveLength(1);
  // A failure while hidden starts nothing.
  s.loop.failed(loadFailed());
  expect(s.loop.running()).toBe(false);
  s.show(true);
  expect(reads(s.log)).toHaveLength(2);
  // That read fails too (its promise settles within the first step): the next one 1 s after it.
  await pass(1250);
  expect(reads(s.log)).toHaveLength(3);
});

test('the stream heard again ends the loop without a read or a reopen (its own connect reads what it missed)', async () => {
  const s = setup({ failures: 100 });
  s.loop.failed(loadFailed());
  await pass(1000);
  s.state.heardAt = Date.now();
  await pass(30_000);
  expect(reads(s.log)).toEqual(['read@1000']);
  expect(s.log.some((line) => line.startsWith('reopen@'))).toBe(false);
  expect(s.loop.running()).toBe(false);
});

test('a tap that fails while the loop runs joins it: no second loop, no extra reads', async () => {
  const s = setup({ failures: 100 });
  s.loop.failed(loadFailed());
  await pass(500);
  for (let i = 0; i < 5; i += 1) s.loop.failed(loadFailed());
  await pass(1000 + 2000 + 4000 - 500);
  expect(reads(s.log)).toEqual(['read@1000', 'read@3000', 'read@7000']);
});

test('an Inbox answer or a write starts nothing: only the list read is ever asked again', async () => {
  const s = setup();
  const write = jest.fn(async () => {
    throw loadFailed();
  });
  // The Inbox answered (its own error): the link works.
  s.loop.failed(Object.assign(new Error('Not found'), { status: 404 }));
  expect(s.loop.running()).toBe(false);
  // A write that got no answer: the loop asks the list again, never the write.
  await write().catch((cause) => s.loop.failed(cause));
  await pass(20_000);
  expect(write).toHaveBeenCalledTimes(1);
  expect(reads(s.log)).toEqual(['read@1000']);
  expect(s.loop.running()).toBe(false);
});

test('shown again with the stream heard lately, nothing is read; with it silent, one read that lands reopens nothing', async () => {
  const s = setup({ heard: Date.now() });
  s.show(false);
  await pass(5000);
  s.show(true);
  expect(reads(s.log)).toHaveLength(0);
  s.state.heardAt = -Infinity;
  s.show(false);
  s.show(true);
  await pass(10);
  expect(reads(s.log)).toHaveLength(1);
  expect(s.log.some((line) => line.startsWith('reopen@'))).toBe(false);
  expect(s.loop.running()).toBe(false);
});
