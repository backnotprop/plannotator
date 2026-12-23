/** A copy of a thread is current only while the window knows it heard everything from the computer that owns it. */
import { afterEach, expect, test } from 'bun:test';
import { heardAll, hearFrom, noteHeard, noteLast, noteMachine, noteWrite, resetHeardForTests } from './heard';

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

test("a delivered write leaves its thread's copy lacking it only when no record of that thread was heard since", () => {
  noteWrite({ key: 'a', state: 'sending', thread: 't1' });
  noteWrite({ key: 'b', state: 'sending', thread: 't2' });
  noteHeard('mac', 8, 't1');
  expect([noteWrite({ key: 'a', state: 'delivered', thread: 't1' }), noteWrite({ key: 'b', state: 'delivered', thread: 't2' })]).toEqual([false, true]);
  expect(noteWrite({ key: 'never seen on its way', state: 'delivered', thread: 't1' })).toBe(true);
});
