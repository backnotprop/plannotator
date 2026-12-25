import { expect, test } from 'bun:test';
import { holdOf, rowToHold, sharedShift, type HoldAsk } from './hold';

const row = { id: 'a', y: 170 };
const ask = (said: Partial<HoldAsk>) => holdOf({ had: null, otherView: false, covered: false, turned: false, opened: null, atTop: false, drawsEnd: false, keepsRows: false, ...said });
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
});

test('a change that joins one still waiting takes over what that one holds', () => {
  expect(ask({ had: row, drawsEnd: true })).toEqual(row);
  expect(ask({ had: row, atTop: true, keepsRows: true })).toEqual(row);
});

test('the rows in view stay by the topmost that kept its order over the whole list', () => {
  const before = [...'abcdefghij'];
  // In view: d to h.
  const held = (after: string) => {
    const row = rowToHold(before, new Map([...after].map((id, i) => [id, i])), 3, 8);
    return row && before[row.index] + (row.above ? ' above' : row.place === row.index ? '' : ` at ${before[row.place]}`);
  };
  expect(held('abcdefghij')).toBe('d');
  // News above, in and below the view; rows gone in the view, above it and below.
  expect(held('xyabcdxefghijx')).toBe('d');
  expect(held('bcdghij')).toBe('d');
  // One in view jumps to the top or the bottom; the first one jumps up: nothing else moves for it.
  expect(held('fabcdeghij')).toBe('d');
  expect(held('abcdeghijf')).toBe('d');
  expect(held('dabcefghij')).toBe('e');
  expect(held('dcabefghij')).toBe('e');
  // The first in view is taken out, for good or to a place below; the one above it too; every one in view.
  expect(held('abcefghij')).toBe('c above');
  expect(held('abcefghijd')).toBe('c above');
  // Rows right above it went too: the next one comes to its place, and none unseen is passed.
  expect(held('abefghij')).toBe('e at d');
  expect(held('afghij')).toBe('f at d');
  expect(held('aij')).toBe('i at d');
  expect(held('cabefghij')).toBe('e at d');
  expect(held('dabfghij')).toBe('f at e');
  expect(held('xabcij')).toBe('c above');
  expect(held('efghij')).toBe('e at d');
  expect(held('ab')).toBe('b');
  expect(held('')).toBe(null);
  // The first in view is cut by the view's top: alone, the next one takes its place; with the one under it, that one's.
  const cut = (after: string) => rowToHold(before, new Map([...after].map((id, i) => [id, i])), 3, 8, { cut: true });
  expect(cut('abcefghij')).toEqual({ index: 2, place: 2, above: true });
  expect(cut('abcfghij')).toEqual({ index: 5, place: 4, above: false });
  expect(cut('afghij')).toEqual({ index: 5, place: 4, above: false });
  // It comes back (Undo): into view, unless the row the view was left by went elsewhere itself.
  const back = (after: string) => rowToHold([...'abcefghij'], new Map([...after].map((id, i) => [id, i])), 3, 8, { hung: 2 });
  expect(back('abcdefghij')).toEqual({ index: 2, place: 2, above: true });
  expect(back('cabdefghij')).toEqual({ index: 3, place: 3, above: false });
});

test('the rows in view move by what most of them share; with few, by the topmost that stayed', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ id, y: i * 44 }));
  // One row went elsewhere, the rest moved down by two rows.
  expect(sharedShift(rows, (id) => (id === 'a' ? 900 : rows.find((r) => r.id === id)!.y + 88))).toBe(88);
  expect(sharedShift(rows.slice(0, 3), (id) => ({ b: 54, c: 128 })[id])).toBe(10);
  expect(sharedShift(rows, () => undefined)).toBe(0);
});
