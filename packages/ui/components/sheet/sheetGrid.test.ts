/**
 * The grid's geometry and default alignment. What regresses if these fail: a custom-width column or a hidden row
 * shifts every cell after it, the cell under a scroll offset is the wrong one (cells drawn out of view), or a number
 * is not right-aligned, a boolean not centred, as Excel draws them; or a date or number too wide for its cell is cut
 * ("30-Apr-2") instead of filling the cell with "#"; or a sheet taller than a browser can size (a million rows) cannot
 * be scrolled to its last row.
 */
import { describe, expect, test } from 'bun:test';
import { cellAlign, cellCss, GRID_HEIGHT_MAX, numberFillText, scrollScale, SheetAxis } from './sheetGrid';

describe('SheetAxis', () => {
  const axis = new SheetAxis(10, 20, [
    [2, 60],
    [3, 0],
    [7, 40],
  ]);

  test('starts and sizes follow the overrides', () => {
    expect([1, 2, 3, 4, 5, 7, 8].map((i) => axis.start(i))).toEqual([0, 20, 80, 80, 100, 140, 180]);
    expect(axis.size(2)).toBe(60);
    expect(axis.size(3)).toBe(0);
    expect(axis.hidden(3)).toBe(true);
    expect(axis.total).toBe(10 * 20 + 40 - 20 + 20);
  });

  test('the index at a position skips hidden ones', () => {
    expect(axis.indexAt(0)).toBe(1);
    expect(axis.indexAt(19)).toBe(1);
    expect(axis.indexAt(20)).toBe(2);
    expect(axis.indexAt(79)).toBe(2);
    expect(axis.indexAt(80)).toBe(4);
    expect(axis.indexAt(150)).toBe(7);
    expect(axis.indexAt(10_000)).toBe(10);
  });

  test('half a million rows with no overrides is arithmetic', () => {
    const rows = new SheetAxis(500_000, 20, []);
    expect(rows.start(400_001)).toBe(8_000_000);
    expect(rows.indexAt(8_000_010)).toBe(400_001);
  });
});

describe('cell alignment and CSS', () => {
  const base = { family: 'Calibri', sizePx: 15, color: '#000000' };
  test("Excel's defaults: numbers right, text left, booleans and errors centred; an explicit one wins", () => {
    expect(cellAlign({ r: 1, c: 1, text: '5', kind: 'n' }, undefined)).toBe('right');
    expect(cellAlign({ r: 1, c: 1, text: 'x' }, undefined)).toBe('left');
    expect(cellAlign({ r: 1, c: 1, text: 'TRUE', kind: 'b' }, undefined)).toBe('center');
    expect(cellAlign({ r: 1, c: 1, text: '#DIV/0!', kind: 'e' }, undefined)).toBe('center');
    expect(cellAlign({ r: 1, c: 1, text: '5', kind: 'n' }, { align: { h: 'left' } })).toBe('left');
  });

  test('the section colour wins over the font colour; bottom-aligned unless told', () => {
    const css = cellCss({ r: 1, c: 1, text: '-1', kind: 'n', color: '#FF0000' }, { font: { color: '#0000FF', bold: true } }, base);
    expect(css.color).toBe('#FF0000');
    expect(css.fontWeight).toBe(700);
    expect(css.justifyContent).toBe('flex-end');
    expect(cellCss(undefined, { align: { v: 'top', wrap: true } }, base)).toMatchObject({ justifyContent: 'flex-start', whiteSpace: 'pre-wrap' });
  });
});

describe('numberFillText', () => {
  const css = { fontSize: 15, fontFamily: 'Calibri', paddingLeft: 3, paddingRight: 3 };

  test('a value that fits is shown as it is', () => {
    expect(numberFillText('1,840', css, 64)).toBeNull();
    expect(numberFillText('', css, 4)).toBeNull();
  });

  test('a value wider than its cell fills it with #, never a cut value', () => {
    const shown = numberFillText('30-Apr-2026', css, 64)!;
    expect(shown).toMatch(/^#+$/u);
    // As many as the cell's room holds (58 px over a # 7.5 px wide here).
    expect(shown.length).toBe(7);
  });
});

describe('scrollScale', () => {
  test('a sheet a browser can size scrolls one to one', () => {
    expect(scrollScale(GRID_HEIGHT_MAX, 600)).toBe(1);
  });

  test("a taller sheet scrolls scaled: the scroller's bottom is the sheet's last row", () => {
    // 1,048,576 rows of 20 px, past Firefox's 17.9 million px.
    const full = 20 + 1_048_576 * 20;
    const view = 600;
    const scale = scrollScale(full, view);
    expect(scale).toBeGreaterThan(1);
    expect((GRID_HEIGHT_MAX - view) * scale).toBeCloseTo(full - view, 3);
  });
});
