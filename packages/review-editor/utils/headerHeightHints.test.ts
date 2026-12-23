import { describe, expect, test } from 'bun:test';
import { collectHeaderHeightHints, headerHeightFor, withItemsAt } from './headerHeightHints';

describe('header height hints: a hinted item is first laid out at the hinted height', () => {
  const hints = collectHeaderHeightHints(
    [
      ['item-image', 'assets/logo.png'],
      ['item-code', 'src/server.ts'],
    ],
    (_itemId, path) => (path.endsWith('.png') ? 218.4 : undefined),
  );

  test('only the hinted item carries a height, rounded up', () => {
    expect([...hints]).toEqual([['item-image', 219]]);
  });

  test('before any measurement the first metrics use the hint; other items keep the base header', () => {
    const sources = { measured: new Map<string, number>(), measuredOnce: new Set<string>(), hints, baseHeight: 33 };
    expect(headerHeightFor('item-image', sources)).toBe(219);
    expect(headerHeightFor('item-code', sources)).toBe(33);
  });

  test('a measurement replaces the hint, and once measured the hint never comes back', () => {
    expect(headerHeightFor('item-image', { measured: new Map([['item-image', 160]]), measuredOnce: new Set(['item-image']), hints, baseHeight: 33 })).toBe(160);
    expect(headerHeightFor('item-image', { measured: new Map(), measuredOnce: new Set(['item-image']), hints, baseHeight: 33 })).toBe(33);
  });

  test('a collapsed card is its header, never the picture it hides; expanded again it takes the hint', () => {
    const sources = { measured: new Map<string, number>(), measuredOnce: new Set<string>(), hints, baseHeight: 33 };
    expect(headerHeightFor('item-image', { ...sources, collapsed: { measured: undefined } })).toBe(33);
    expect(headerHeightFor('item-image', { ...sources, collapsed: { measured: 61 } })).toBe(61);
    expect(headerHeightFor('item-image', { ...sources, collapsed: null })).toBe(219);
  });

  test('no hint function, no hints', () => {
    expect(collectHeaderHeightHints([['item-image', 'assets/logo.png']], undefined).size).toBe(0);
  });
});

describe('withItemsAt: the items whose header is measured', () => {
  const byPath = new Map([['a.ts', ['a.ts']], ['dup.ts', ['dup.ts', 'dup.ts:1']]]);

  test('adds the extra ids and every item of a listed file, without losing the base ids', () => {
    const base = new Set(['img.png']);
    expect([...withItemsAt(base, ['readme.md'], new Set(['dup.ts', 'gone.ts']), byPath)].sort()).toEqual(['dup.ts', 'dup.ts:1', 'img.png', 'readme.md']);
    expect([...base]).toEqual(['img.png']);
  });

  test('nothing new: the base set itself comes back', () => {
    const base = new Set(['a.ts']);
    expect(withItemsAt(base, ['a.ts'], new Set(['a.ts']), byPath)).toBe(base);
  });
});
