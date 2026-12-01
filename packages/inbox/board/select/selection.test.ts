import { describe, expect, test } from 'bun:test';
import { columnState, destinations, movedLine, rangeIds, toggleId, toggleMany, visibleSelection } from './selection';
import type { BoardLane } from '../model';

const lane = (id: string): BoardLane => ({ id, label: id, column: 'todo', color: null, cards: [] }) as unknown as BoardLane;

describe('selection by id', () => {
  test('toggle adds and removes; a no-op keeps the same set', () => {
    const one = toggleId(new Set(), 'crd_a');
    expect([...one]).toEqual(['crd_a']);
    expect(toggleId(one, 'crd_a', true)).toBe(one);
    expect([...toggleId(one, 'crd_a')]).toEqual([]);
  });
  test('toggleMany works across columns and clears', () => {
    const all = toggleMany(new Set(['x']), ['a', 'b', 'c'], true);
    expect([...all].sort()).toEqual(['a', 'b', 'c', 'x']);
    expect([...toggleMany(all, ['a', 'b'], false)].sort()).toEqual(['c', 'x']);
  });
  test('a column shows none, some or all of its own cards', () => {
    const selected = new Set(['a', 'c']);
    expect(columnState(selected, [])).toBe('none');
    expect(columnState(selected, ['b', 'd'])).toBe('none');
    expect(columnState(selected, ['a', 'b'])).toBe('some');
    expect(columnState(selected, ['a', 'c'])).toBe('all');
  });
  test('cards no longer drawn (filtered, moved away) leave the count and keep the draw order', () => {
    expect(visibleSelection(new Set(['c', 'a', 'gone']), ['a', 'b', 'c'])).toEqual(['a', 'c']);
  });
});

describe('range', () => {
  const column = ['a', 'b', 'c', 'd', 'e'];
  test('both directions include both ends', () => {
    expect(rangeIds(column, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(rangeIds(column, 'd', 'b')).toEqual(['b', 'c', 'd']);
  });
  test('no anchor in this column: just the card; an unknown card: nothing', () => {
    expect(rangeIds(column, null, 'c')).toEqual(['c']);
    expect(rangeIds(column, 'zzz', 'c')).toEqual(['c']);
    expect(rangeIds(column, 'a', 'zzz')).toEqual([]);
  });
});

describe('destinations', () => {
  const lanes = [lane('backlog'), lane('lan_qa'), lane('done')];
  const cards = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as never[];
  const where: Record<string, string> = { a: 'backlog', b: 'backlog', c: 'lan_qa' };
  test('counts what would move and what is already there; a column holding them all is disabled', () => {
    const result = destinations(lanes, cards, (card: { id: string }) => where[card.id]!);
    expect(result.map((d) => [d.lane.id, d.moving, d.already, d.disabled])).toEqual([
      ['backlog', 1, 2, false],
      ['lan_qa', 2, 1, false],
      ['done', 3, 0, false],
    ]);
    const same = destinations(lanes, cards.slice(0, 2), (card: { id: string }) => where[card.id]!);
    expect(same[0]!.disabled).toBe(true);
  });
  test('the success line says one thing, once', () => {
    expect(movedLine(1, 'Staging')).toBe('1 card moved to Staging.');
    expect(movedLine(3, 'Ready to Ship')).toBe('3 cards moved to Ready to Ship.');
  });
});
