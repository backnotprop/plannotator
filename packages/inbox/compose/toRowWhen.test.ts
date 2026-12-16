/**
 * What a live session's row in New message's To list says after its agent and project (compose/toRowWhen.ts), the
 * same in the computer's list and a phone's sheet: where Rex placed it, else "working" while it takes a turn, else
 * when it started. The failures this catches: a busy agent shown by its start time, a list in parts (more than one
 * machine, where each row ends in Working or Idle) saying "working" twice, and a session with no start time drawn as
 * "started " with nothing after it.
 */
import { expect, test } from 'bun:test';
import { whenTime } from '../format';
import { toRowWhen, toRowWhenSpoken } from './toRowWhen';

const FOUR = new Date(new Date().setHours(4, 0, 0, 0)).toISOString();
const target = (extra: Partial<Parameters<typeof toRowWhen>[0]> = {}): Parameters<typeof toRowWhen>[0] => ({
  session: 'ses_a',
  host: 'claude-code',
  busy: false,
  started_at: FOUR,
  ...extra,
});

test('a session Rex placed says where it lives, busy or not, in one list or in parts', () => {
  const place = { kind: 'rex', line: 'harbor · tab 2' } as const;
  for (const busy of [true, false]) {
    for (const parts of [false, true]) {
      expect(toRowWhen(target({ busy, place }), parts)).toEqual({ kind: 'place', words: 'harbor · tab 2' });
    }
  }
  expect(toRowWhenSpoken(toRowWhen(target({ place }), false))).toBe(', harbor · tab 2');
});

test('a busy session says working, not when it started', () => {
  const when = toRowWhen(target({ busy: true }), false);
  expect(when).toEqual({ kind: 'working', words: 'working' });
  expect(toRowWhenSpoken(when)).toBe(', working');
});

test('an idle session, or one whose host reports no turns, says when it started', () => {
  for (const busy of [false, null]) {
    const when = toRowWhen(target({ busy }), false);
    expect(when).toEqual({ kind: 'started', words: whenTime(FOUR) });
    expect(toRowWhenSpoken(when)).toBe(`, started ${whenTime(FOUR)}`);
  }
});

test('a session with no start time says nothing, busy in a list in parts too', () => {
  expect(toRowWhen(target({ started_at: '' }), false)).toBeNull();
  expect(toRowWhen(target({ started_at: '', busy: true }), true)).toBeNull();
  expect(toRowWhenSpoken(null)).toBe('');
});

test('a list in parts (more than one machine) gives a busy session its start time: the row ends in Working', () => {
  expect(toRowWhen(target({ busy: true }), true)).toEqual({ kind: 'started', words: whenTime(FOUR) });
  expect(toRowWhen(target({ busy: false }), true)).toEqual({ kind: 'started', words: whenTime(FOUR) });
});

test('a cloud agent says nothing', () => {
  expect(toRowWhen(target({ host: 'cloud', busy: true }), false)).toBeNull();
  expect(toRowWhen(target({ session: 'cloud.0123456789ab' }), false)).toBeNull();
});
