/**
 * Click Inbox to refresh, one read at a time (app/refreshGate.ts, App.tsx `refreshInbox`). What regresses: the nudge
 * moved after the "a refresh is reading" check, so a refresh held on a dead connection swallows every later pull and
 * click without the stream ever being opened again; a second read started while one is out; a failed read leaving
 * the gate shut.
 */
import { expect, test } from 'bun:test';
import { refreshGate } from './refreshGate';

test('every click nudges the stream, even while a refresh is reading; only one read is out at a time', async () => {
  let nudges = 0;
  const runs: (() => void)[] = [];
  const refresh = refreshGate(
    () => (nudges += 1),
    () => new Promise<void>((done) => runs.push(done)),
  );
  const first = refresh();
  void refresh();
  void refresh();
  expect(nudges).toBe(3);
  expect(runs).toHaveLength(1);
  runs[0]!();
  await first;
  void refresh();
  expect(nudges).toBe(4);
  expect(runs).toHaveLength(2);
});

test('a refresh that fails opens the gate again', async () => {
  let calls = 0;
  const refresh = refreshGate(
    () => {},
    async () => {
      calls += 1;
      throw new TypeError('Load failed');
    },
  );
  await refresh().catch(() => {});
  await refresh().catch(() => {});
  expect(calls).toBe(2);
});
