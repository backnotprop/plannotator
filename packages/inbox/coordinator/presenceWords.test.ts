/**
 * A coordinator's greeting and state (presenceWords.ts), written by the Inbox from its counts. What this catches: a
 * greeting that says something needs the person when nothing does (or the reverse), a stuck thread left out, "1 things"
 * or "2 is", and a state that says it checks when no pass runs or an age that is not the pass's.
 */
import { expect, test } from 'bun:test';
import { COORDINATOR_PASS_STALE_MS, coordinatorPassState } from '../../shared/inbox/coordinator-fields';
import { presenceGreeting, presenceStateWords } from './presenceWords';

test('the greeting follows the counts: needs you, stuck, both, neither; one and many', () => {
  expect(presenceGreeting(2, 1)).toBe('2 things need you, and 1 is stuck.');
  expect(presenceGreeting(1, 3)).toBe('1 thing needs you, and 3 are stuck.');
  expect(presenceGreeting(1, 0)).toBe('1 thing needs you.');
  expect(presenceGreeting(4, 0)).toBe('4 things need you.');
  expect(presenceGreeting(0, 1)).toBe('Nothing needs you, but 1 thread is stuck.');
  expect(presenceGreeting(0, 2)).toBe('Nothing needs you, but 2 threads are stuck.');
  expect(presenceGreeting(0, 0)).toBe('Nothing needs you.');
});

test('the state: checking only while a fresh pass runs; up to date with the age of the pass that ended', () => {
  const t0 = Date.parse('2026-12-03T10:00:00.000Z');
  const running = { started_at: new Date(t0).toISOString(), threads: 13, ended_at: null };
  expect(presenceStateWords(coordinatorPassState(running, t0 + 30_000)!, t0 + 30_000)).toBe('checking 13 threads');
  expect(presenceStateWords(coordinatorPassState({ ...running, threads: 1 }, t0)!, t0)).toBe('checking 1 thread');
  expect(coordinatorPassState(running, t0 + COORDINATOR_PASS_STALE_MS)).toBeNull();
  // A pass that never ended, after one that did: once stale it reads as the last look that ended, never as checking.
  const died = { ...running, last_ended_at: new Date(t0 - 60 * 60_000).toISOString() };
  expect(presenceStateWords(coordinatorPassState(died, t0 + 60_000)!, t0 + 60_000)).toBe('checking 13 threads');
  expect(presenceStateWords(coordinatorPassState(died, t0 + COORDINATOR_PASS_STALE_MS)!, t0 + COORDINATOR_PASS_STALE_MS)).toBe('up to date 1.5 h ago');
  const ended = { ...running, ended_at: new Date(t0 + 60_000).toISOString() };
  expect(presenceStateWords(coordinatorPassState(ended, t0)!, t0 + 60_000 + 4 * 60_000)).toBe('up to date 4 min ago');
  expect(presenceStateWords(coordinatorPassState(ended, t0)!, t0 + 60_000 + 20_000)).toBe('up to date just now');
  // A look over no threads never reads "checking 0 threads": as before it began, then up to date once done.
  const none = { ...running, threads: 0 };
  expect(coordinatorPassState(none, t0 + 30_000)).toBeNull();
  expect(presenceStateWords(coordinatorPassState({ ...none, last_ended_at: died.last_ended_at }, t0)!, t0)).toBe('up to date 1 h ago');
  expect(presenceStateWords(coordinatorPassState({ ...none, ended_at: new Date(t0 + 60_000).toISOString() }, t0)!, t0 + 120_000)).toBe('up to date 1 min ago');
});
