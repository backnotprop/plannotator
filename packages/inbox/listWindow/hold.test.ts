import { expect, test } from 'bun:test';
import { holdOf, sharedShift, type HoldAsk } from './hold';

const row = { id: 'a', y: 170 };
const ask = (said: Partial<HoldAsk>) => holdOf({ had: null, otherView: false, covered: false, turned: false, opened: null, atTop: false, drawsEnd: false, above: null, keepsRows: false, ...said });
const opened = { ...row, stays: true };

test('what a change holds: the first that applies', () => {
  // Another view starts at its top, whatever else is true.
  expect(ask({ otherView: true, had: 'rows', covered: true, turned: true, opened, drawsEnd: true, keepsRows: true })).toBe('top');
  // Back from Settings: the rows it was left with, not the end it was at.
  expect(ask({ covered: true, drawsEnd: true })).toBe('rows');
  // A thread opened at the very end keeps its row, not the end.
  expect(ask({ turned: true, opened, drawsEnd: true })).toEqual(row);
  // At the very top the list stays there, unless the opened row would leave the view.
  expect(ask({ turned: true, opened, atTop: true })).toBe('top');
  expect(ask({ turned: true, opened: { ...opened, stays: false }, atTop: true })).toEqual(row);
  // New rows come into view at the very top; with Show the rows there stay.
  expect(ask({ atTop: true })).toBe('top');
  expect(ask({ atTop: true, keepsRows: true })).toBe('rows');
  expect(ask({ drawsEnd: true })).toBe('end');
  expect(ask({ turned: true, drawsEnd: true })).toBe('rows');
  expect(ask({})).toBe('rows');
  // The person took a row out: the rows above stay, with news coming in too; the very top and the opened row stay first.
  expect(ask({ above: [row] })).toEqual({ above: [row] });
  expect(ask({ above: [row], atTop: true, keepsRows: true })).toEqual({ above: [row] });
  expect(ask({ above: [row], atTop: true })).toBe('top');
  expect(ask({ above: [row], turned: true, opened })).toEqual(row);
});

test('a change that joins one still waiting takes over what that one holds', () => {
  expect(ask({ had: row, drawsEnd: true })).toEqual(row);
  expect(ask({ had: row, atTop: true, keepsRows: true })).toEqual(row);
});

test('the rows in view move by what most of them share; with few, by the topmost that stayed', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ id, y: i * 44 }));
  // One row went elsewhere, the rest moved down by two rows.
  expect(sharedShift(rows, (id) => (id === 'a' ? 900 : rows.find((r) => r.id === id)!.y + 88))).toBe(88);
  expect(sharedShift(rows.slice(0, 3), (id) => ({ b: 54, c: 128 })[id])).toBe(10);
  expect(sharedShift(rows, () => undefined)).toBe(0);
});
