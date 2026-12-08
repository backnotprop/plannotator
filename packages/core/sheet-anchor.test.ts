/**
 * A comment on spreadsheet cells is stored as `sheetAnchor`. What regresses if these fail:
 * - a malformed or oversized anchor from an agent or an old draft is stored (POST, PATCH, the archive and the grid
 *   all run this parser), or a valid one written in lower case or with `$` is refused instead of normalised;
 * - a range past Excel's grid (XFD1048576) or a whole row / column is accepted as a cell range;
 * - the export's location line loses the sheet, the cell, its row and column labels or the formula (the agent's
 *   only way to find the cell), or a range reads as one cell;
 * - `originalText` for a range runs past 200 characters, or a sheet name with a space is written unquoted;
 * - a comment restores on a renamed sheet, a range now outside the sheet, or a cell whose text changed.
 */
import { describe, expect, test } from 'bun:test';
import {
  normalizeRange,
  parseSheetAnchor,
  sheetAnchorLocationLine,
  sheetAnchorRestores,
  sheetOriginalText,
  SHEET_ORIGINAL_TEXT_MAX,
  type SheetAnchorTarget,
} from './sheet-anchor';

const VALID = { v: 1, sheet: 'Revenue', range: 'C7', fingerprint: '1,350,000', headers: { row: 'EMEA', col: 'Q3' }, formula: '=SUM(C2:C6)' };

describe('normalizeRange', () => {
  test('upper-cases, drops $, orders corners and writes one cell once', () => {
    expect(normalizeRange('c7')).toBe('C7');
    expect(normalizeRange('$B$4:$D$9')).toBe('B4:D9');
    expect(normalizeRange('D9:B4')).toBe('B4:D9');
    expect(normalizeRange('C7:C7')).toBe('C7');
    expect(normalizeRange('XFD1048576')).toBe('XFD1048576');
  });

  test('outside the grid, whole rows or columns, and junk are null', () => {
    for (const bad of ['XFE1', 'A1048577', 'A0', 'A:A', '3:3', 'A1:B2:C3', '', 'R1C1', 'Sheet1!A1', 7, null]) {
      expect(normalizeRange(bad)).toBeNull();
    }
  });
});

describe('parseSheetAnchor', () => {
  test('a valid anchor parses; the range is stored canonical and unknown keys are dropped', () => {
    expect(parseSheetAnchor(VALID)).toEqual(VALID as never);
    const parsed = parseSheetAnchor({ ...VALID, range: '$d$9:b4', stowaway: 1 });
    expect(parsed?.range).toBe('B4:D9');
    expect(parsed && 'stowaway' in parsed).toBe(false);
  });

  test('fails closed on anything malformed or past a cap', () => {
    const bad: unknown[] = [
      null,
      [],
      'C7',
      { ...VALID, v: 2 },
      { ...VALID, sheet: '' },
      { ...VALID, sheet: 'x'.repeat(256) },
      { ...VALID, range: 'A:A' },
      { ...VALID, range: 'ZZZZ1' },
      { ...VALID, fingerprint: undefined },
      { ...VALID, fingerprint: 'x'.repeat(201) },
      { ...VALID, headers: 'EMEA' },
      { ...VALID, headers: { row: 7 } },
      { ...VALID, headers: { col: 'x'.repeat(201) } },
      { ...VALID, formula: 'x'.repeat(501) },
      { ...VALID, formula: 42 },
    ];
    for (const value of bad) expect(parseSheetAnchor(value)).toBeNull();
  });
});

describe('sheetAnchorLocationLine', () => {
  test('names the sheet, the cell, its labels and its formula', () => {
    expect(sheetAnchorLocationLine(parseSheetAnchor(VALID)!)).toBe('Sheet Revenue, cell C7 (row "EMEA", column "Q3"), formula =SUM(C2:C6)');
  });

  test('a range says cells; absent labels and formula print nothing', () => {
    expect(sheetAnchorLocationLine(parseSheetAnchor({ v: 1, sheet: 'Q1 Data', range: 'B4:D9', fingerprint: '' })!)).toBe('Sheet Q1 Data, cells B4:D9');
    expect(sheetAnchorLocationLine(parseSheetAnchor({ ...VALID, headers: { col: 'Q3' }, formula: 'SUM(C2:C6)' })!)).toBe(
      'Sheet Revenue, cell C7 (column "Q3"), formula =SUM(C2:C6)',
    );
  });
});

describe('sheetOriginalText', () => {
  test('one cell reads as its reference and its text', () => {
    expect(sheetOriginalText('Revenue', 'C7', ['1,350,000'])).toBe('Revenue!C7 = 1,350,000');
  });

  test('a range joins its texts and is cut to 200 characters; a spaced name is quoted', () => {
    expect(sheetOriginalText('Q1 Data', 'A1:B1', ['North', 'South'])).toBe("'Q1 Data'!A1:B1 = North, South");
    const long = sheetOriginalText('Revenue', 'A1:A100', Array.from({ length: 100 }, (_, i) => `value ${i}`));
    expect(long.length).toBe(SHEET_ORIGINAL_TEXT_MAX);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('sheetAnchorRestores', () => {
  const grid: Record<string, string> = { '7:3': '1,350,000', '1:3': 'Q3' };
  const revenue: SheetAnchorTarget = { name: 'Revenue', rows: 9, cols: 4, text: (r, c) => grid[`${r}:${c}`] ?? '' };
  const anchor = parseSheetAnchor(VALID)!;

  test('the same sheet, in bounds, with the same text restores', () => {
    expect(sheetAnchorRestores(anchor, [revenue])).toBe(true);
  });

  test('a renamed sheet, a changed cell or a range past the sheet is unanchored', () => {
    expect(sheetAnchorRestores(anchor, [{ ...revenue, name: 'Revenue 2026' }])).toBe(false);
    expect(sheetAnchorRestores(anchor, [{ ...revenue, text: () => '1,400,000' }])).toBe(false);
    expect(sheetAnchorRestores({ ...anchor, range: 'C7:E7' }, [revenue])).toBe(false);
    expect(sheetAnchorRestores(anchor, [{ ...revenue, rows: 6 }])).toBe(false);
  });
});
