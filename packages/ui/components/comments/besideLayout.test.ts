/**
 * Where comment cards sit, as pure numbers. What these catch: a gutter or card width that drifts, text that loses
 * its place while the page still holds it, a card laid over the text on a page too narrow for both, two cards that
 * overlap, and a selected card that is not level with its words. The last test reads comments.css: the layout's
 * styles must key off the card's own attributes and add no theme token.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BESIDE_CARD,
  BESIDE_CARD_GAP,
  BESIDE_GUTTER,
  BESIDE_TEXT_FLOOR,
  besideGeometry,
  stackBeside,
} from './besideLayout';
import { openThreadCount } from './commentsView';

describe('where the comment cards sit', () => {
  const beside = { mode: 'beside', gutter: 300 } as const;

  test('a card is 282 wide in a 300 gutter, and the text keeps its place and full width whenever the page holds the text, its own side room and the gutter', () => {
    expect(BESIDE_GUTTER).toBe(300);
    expect(BESIDE_CARD).toBe(282);
    expect(besideGeometry(896 + 128 + 300, 896, 128)).toEqual({ ...beside, tight: false, crowded: false });
  });

  test('when the page is a little short the text moves left to 24 px of side room with 16 px before the gutter and keeps its full width', () => {
    expect(besideGeometry(896 + 128 + 299, 896, 128)).toEqual({ ...beside, tight: true, crowded: false });
    expect(besideGeometry(896 + 40 + 300, 896, 128)).toEqual({ ...beside, tight: true, crowded: false });
  });

  test('a page that cannot hold both even then is crowded; the text then narrows beside the gutter down to 480 wide, and below that it is the sheet, so a card never lies over the text', () => {
    expect(besideGeometry(896 + 40 + 299, 896, 128)).toEqual({ ...beside, tight: true, crowded: true });
    expect(besideGeometry(BESIDE_TEXT_FLOOR + 40 + 300, 896, 128)).toMatchObject({ mode: 'beside', crowded: true });
    expect(besideGeometry(BESIDE_TEXT_FLOOR + 40 + 299, 896, 128)).toEqual({
      mode: 'sheet',
      gutter: 0,
      tight: false,
      crowded: true,
    });
  });

  test('no lane is kept between the text and the cards: a page 44 px short of its full side room is tight, not crowded', () => {
    expect(besideGeometry(896 + 83 + 300, 896, 100)).toEqual({ ...beside, tight: true, crowded: false });
    expect(besideGeometry(896 + 39 + 300, 896, 100)).toMatchObject({ crowded: true });
  });

  const items = [
    { id: 'a', anchorTop: 100, height: 120 },
    { id: 'b', anchorTop: 130, height: 80 },
    { id: 'c', anchorTop: 600, height: 50 },
  ];
  const stack = (activeId: string | null, minTop = 0) => [
    ...stackBeside(items, { gap: BESIDE_CARD_GAP, activeId, minTop }),
  ];

  test('each card sits at its words, and one whose words are closer than the card above is tall moves down just enough, never over it', () => {
    expect(stack(null)).toEqual([
      ['a', 100],
      ['b', 228],
      ['c', 600],
    ]);
  });

  test('the selected card sits level with its words: the cards above move up out of its way and the ones below keep clear of it', () => {
    expect(stack('b')).toEqual([
      ['a', 2],
      ['b', 130],
      ['c', 600],
    ]);
  });

  test('the selected card is level with its words even where the cards above cannot all fit under the top of the text: they keep their order and go up past it', () => {
    expect(stack('b', 60)).toEqual([
      ['a', 2],
      ['b', 130],
      ['c', 600],
    ]);
    const crowded = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, index) => ({
      id,
      anchorTop: 100 + index * 40,
      height: 120,
    }));
    const tops = stackBeside(crowded, { gap: BESIDE_CARD_GAP, activeId: 'f', minTop: 90 });
    expect(tops.get('f')).toBe(300);
    expect(tops.get('e')).toBe(300 - BESIDE_CARD_GAP - 120);
    expect(tops.get('a')).toBe(300 - 5 * (BESIDE_CARD_GAP + 120));
  });

  test('cards whose words start on the same line keep the order they came in, and the input is not reordered', () => {
    const same = [
      { id: 'second', anchorTop: 200, height: 40 },
      { id: 'first', anchorTop: 100, height: 40 },
      { id: 'third', anchorTop: 200, height: 40 },
    ];
    expect([...stackBeside(same, { gap: 8, activeId: null, minTop: 0 }).keys()]).toEqual(['first', 'second', 'third']);
    expect(same.map((item) => item.id)).toEqual(['second', 'first', 'third']);
  });
});

describe('the count on the comments control', () => {
  test('counts the threads that are not resolved, and says nothing while the threads are not known', () => {
    expect(openThreadCount([{ resolved: false }, { resolved: true }, { resolved: false }])).toBe(2);
    expect(openThreadCount(undefined)).toBeUndefined();
  });
});

describe("the layout's stylesheet", () => {
  const css = readFileSync(join(import.meta.dir, 'comments.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  test('keys off the card and the layout, never the panel, and defines no theme token', () => {
    expect(css.includes('data-annotation-panel')).toBe(false);
    expect(css.includes('@theme')).toBe(false);
    expect(/(^|[\s{;])--[\w-]+\s*:/.test(css)).toBe(false);
  });

  test('every lit highlight colour can be replaced by a host variable', () => {
    const lit = css.split('}').filter((rule) => rule.includes('data-comment-lit'));
    expect(lit.length).toBe(4);
    for (const rule of lit) expect(/background: var\(--comments-mark-(near|active),/.test(rule)).toBe(true);
  });
});
