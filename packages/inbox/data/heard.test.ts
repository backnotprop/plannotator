/** A copy of a thread is current only while the window knows it heard everything from the computer that owns it. */
import { afterEach, expect, test } from 'bun:test';
import { heardAll, hearFrom, noteHeard, noteLast, noteMachine, noteThreadRead, noteWrite, resetHeardForTests, writeTurn } from './heard';

afterEach(resetHeardForTests);

test("never while the news stream is not whole, on either computer; a linked one only while it is online", () => {
  noteMachine({ id: 'mac', state: 'online', list_cursor: 5 });
  let whole = false;
  hearFrom(() => whole);
  expect([heardAll(null, 9), heardAll('mac', 9)]).toEqual([false, false]);
  whole = true;
  expect([heardAll(null, 9), heardAll('mac', 9), heardAll('unknown', 9)]).toEqual([true, true, false]);
  noteMachine({ id: 'mac', state: 'offline', list_cursor: 5 });
  expect(heardAll('mac', 9)).toBe(false);
});

test("a computer's own last number, past what was heard and read, says something is missing until it is heard", () => {
  noteMachine({ id: 'mac', state: 'online', list_cursor: 5 });
  expect(heardAll('mac', 5)).toBe(true);
  noteMachine({ id: 'mac', state: 'online', list_cursor: 7 });
  noteHeard('mac', 6);
  expect(heardAll('mac', 5)).toBe(false);
  noteHeard('mac', 7);
  expect(heardAll('mac', 5)).toBe(true);
  noteLast(null, 4);
  expect([heardAll(null, 3), heardAll(null, 4), heardAll(null, 4, 5)]).toEqual([false, true, false]);
});

test("a computer back with lower numbers (its data put back from a backup): the old ones do not stand for the new", () => {
  noteMachine({ id: 'mac', state: 'online', list_cursor: 5000 });
  noteHeard('mac', 5001);
  noteMachine({ id: 'mac', state: 'offline', list_cursor: null });
  noteMachine({ id: 'mac', state: 'online', list_cursor: 4200 });
  expect(heardAll('mac', 4200)).toBe(true);
  noteMachine({ id: 'mac', state: 'online', list_cursor: 4201 });
  expect(heardAll('mac', 4200)).toBe(false);
  noteHeard('mac', 4201);
  expect(heardAll('mac', 4200)).toBe(true);
});

test("a delivered write leaves its own thread's copy not current until its record comes, before or after the notice, or a later read lands", () => {
  noteMachine({ id: 'mac', state: 'online', list_cursor: 5 });
  const current = (thread: string) => heardAll('mac', 9, 0, thread);
  const write = (key: string, thread: string | null, state: 'sending' | 'delivered') => noteWrite({ key, state, thread });
  write('a', 't1', 'sending');
  noteHeard('mac', 8, 't1');
  write('a', 't1', 'delivered');
  expect(current('t1')).toBe(true);

  write('b', 't2', 'sending');
  const before = writeTurn();
  write('b', 't2', 'delivered');
  expect([current('t2'), current('t1')]).toEqual([false, true]);
  noteThreadRead('t2', before);
  expect(current('t2')).toBe(false);
  noteHeard('mac', 9, 't2');
  expect(current('t2')).toBe(true);

  write('c', 't2', 'delivered');
  noteThreadRead('t2', writeTurn());
  expect(current('t2')).toBe(true);
  expect(write('d', null, 'delivered')).toBe(true);
});
