/**
 * The phone rule for markdown tables (tableShape.ts), one table on each side of every threshold.
 *
 * What regresses if this fails: a table that fits a phone stops being drawn as the grid; a table with a column of
 * sentences scrolls sideways instead of becoming blocks (or a short-celled one becomes blocks); a grid that "fits"
 * only by standing its sentences two words a line is left that way; numbers stop being right-aligned, or words get
 * right-aligned as numbers; the first column (the row's name) is taken for numbers.
 */
import { describe, expect, test } from 'bun:test';
import { parseTableContent } from './TableBlock';
import {
  BACK_TO_GRID_MARGIN_PX,
  chooseTableView,
  FIT_TOLERANCE_PX,
  NUMERIC_SHARE,
  SENTENCE_MAX_CHARS,
  SENTENCE_MEAN_CHARS,
  SENTENCE_MIN_EM,
  tableNeed,
  tableShape,
} from './tableShape';

const shapeOf = (md: string) => {
  const { headers, rows } = parseTableContent(md);
  return tableShape(headers, rows);
};
const md = (headers: string[], rows: string[][]) =>
  [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const text = (n: number) => 'x'.repeat(n);

describe('a column of sentences', () => {
  test(`a column averaging ${SENTENCE_MEAN_CHARS} visible characters reads as sentences; one under it does not`, () => {
    const at = shapeOf(md(['Item', 'Note'], [['a', text(SENTENCE_MEAN_CHARS)], ['b', text(SENTENCE_MEAN_CHARS)]]));
    const under = shapeOf(md(['Item', 'Note'], [['a', text(SENTENCE_MEAN_CHARS - 1)], ['b', text(SENTENCE_MEAN_CHARS)]]));
    expect(at.sentenceColumns).toEqual([1]);
    expect(under.sentenceColumns).toEqual([]);
  });

  test(`one cell of ${SENTENCE_MAX_CHARS} characters makes its column sentences, however short the others`, () => {
    const at = shapeOf(md(['Item', 'Note'], [['a', text(SENTENCE_MAX_CHARS)], ['b', 'x'], ['c', 'x'], ['d', 'x']]));
    const under = shapeOf(md(['Item', 'Note'], [['a', text(SENTENCE_MAX_CHARS - 1)], ['b', 'x'], ['c', 'x'], ['d', 'x']]));
    expect(at.sentenceColumns).toEqual([1]);
    expect(under.sentenceColumns).toEqual([]);
  });

  test('marks, link targets and code ticks do not count as words', () => {
    const long = `[ok](https://example.com/${text(80)})`;
    expect(shapeOf(md(['Item', 'Link'], [['a', long]])).sentenceColumns).toEqual([]);
    expect(shapeOf(md(['Item', 'Note'], [['a', `**${text(20)}**`]])).sentenceColumns).toEqual([]);
  });

  test('empty and dash cells do not pull a column of sentences under the mean', () => {
    const s = shapeOf(md(['Item', 'Note'], [['a', text(30)], ['b', ''], ['c', '—']]));
    expect(s.sentenceColumns).toEqual([1]);
  });
});

describe('number columns', () => {
  test(`a column with ${NUMERIC_SHARE * 100}% of its filled cells numbers is right-aligned; under that it is not`, () => {
    // 3 of 5 = 0.6; 2 of 5 = 0.4.
    const at = shapeOf(md(['Step', 'Time'], [['a', '182 ms'], ['b', '1,240 ms'], ['c', '−12%'], ['d', 'slow'], ['e', 'n/k']]));
    const under = shapeOf(md(['Step', 'Time'], [['a', '182 ms'], ['b', '1,240 ms'], ['c', 'fast'], ['d', 'slow'], ['e', 'n/k']]));
    expect(at.numericColumns).toEqual([1]);
    expect(under.numericColumns).toEqual([]);
  });

  test('the first column names the row: numbers there are not right-aligned', () => {
    const s = shapeOf(md(['#', 'Test file', 'Time'], [['1', 'a.test.ts', '212 ms'], ['2', 'b.test.ts', '98 ms']]));
    expect(s.numericColumns).toEqual([2]);
  });

  test('blank and dash cells are left out of the share', () => {
    const s = shapeOf(md(['Step', 'p50 warm'], [['a', '64 ms'], ['b', '—'], ['c', '']]));
    expect(s.numericColumns).toEqual([1]);
  });
});

describe('the view', () => {
  const sentences = shapeOf(md(['What', 'Today'], [['Retry', text(40)]]));
  const short = shapeOf(md(['Check', 'macOS', 'Linux'], [['Build', 'pass', 'pass']]));

  test(`a table that needs no more than the column (+${FIT_TOLERANCE_PX}px rounding) is left as the grid`, () => {
    expect(chooseTableView(358 + FIT_TOLERANCE_PX, 358, sentences)).toBe('grid');
    expect(chooseTableView(358 + FIT_TOLERANCE_PX, 358, short)).toBe('grid');
  });

  test('one pixel more: sentences become blocks, short cells scroll', () => {
    expect(chooseTableView(358 + FIT_TOLERANCE_PX + 1, 358, sentences)).toBe('blocks');
    expect(chooseTableView(358 + FIT_TOLERANCE_PX + 1, 358, short)).toBe('scroll');
  });

  test(`a sentence column squeezed under ${SENTENCE_MIN_EM}em counts what it lacks; one at ${SENTENCE_MIN_EM}em adds nothing`, () => {
    const em = 14;
    expect(tableNeed(300, [SENTENCE_MIN_EM * em], em)).toBe(300);
    expect(tableNeed(300, [SENTENCE_MIN_EM * em - 50], em)).toBe(350);
    expect(tableNeed(300, [100, 120], em)).toBe(300 + (SENTENCE_MIN_EM * em - 100) + (SENTENCE_MIN_EM * em - 120));
    // A grid of narrow sentences that would "fit" 358 px at its narrowest does not, once its sentence columns count.
    expect(chooseTableView(tableNeed(330, [90, 90], em), 358, sentences)).toBe('blocks');
  });

  test(`a table in blocks or scrolled goes back to the grid only with ${BACK_TO_GRID_MARGIN_PX}px to spare (a scrollbar coming and going never flips it)`, () => {
    // A classic scrollbar is about 15 px: the grid at 358 (no scrollbar) does not fit, the blocks make the page
    // taller, the scrollbar comes, ... the column is 373 without it. The table must stay in blocks.
    expect(chooseTableView(366, 358, sentences, 'grid')).toBe('blocks');
    expect(chooseTableView(366, 373, sentences, 'blocks')).toBe('blocks');
    expect(chooseTableView(366, 373, short, 'scroll')).toBe('scroll');
    expect(chooseTableView(366, 366 + BACK_TO_GRID_MARGIN_PX, sentences, 'blocks')).toBe('grid');
    expect(chooseTableView(366, 366 + BACK_TO_GRID_MARGIN_PX, short, 'scroll')).toBe('grid');
    // The grid itself still stays the grid while it fits.
    expect(chooseTableView(366, 366, short, 'grid')).toBe('grid');
  });
});
