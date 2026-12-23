/**
 * A comment on spreadsheet cells is stored as `sheetAnchor`. What regresses if these fail:
 * - a malformed or oversized anchor from an agent or an old draft is stored (POST, PATCH, the archive and the grid
 *   all run this parser), or a valid one written in lower case or with `$` is refused instead of normalised;
 * - a range past Excel's grid (XFD1048576) or a whole row / column is accepted as a cell range;
 * - the export's location line loses the sheet, the cell, its row and column labels or the formula (the agent's
 *   only way to find the cell), or a range reads as one cell;
 * - a formula or a label is printed as bare Markdown, so `*` and `$` are lost when the reply is rendered, or a range
 *   over several columns is named by its first column alone;
 * - `originalText` for a range runs past 200 characters, or a sheet name with a space is written unquoted;
 * - a comment restores on a renamed sheet, a range now outside the sheet, or a cell whose text changed.
 */
import { describe, expect, test } from 'bun:test';
import {
  normalizeRange,
  parseSheetAnchor,
  rangeBounds,
  sheetAnchorLocationLine,
  sheetAnchorRestores,
  sheetRangeLabels,
  sheetCode,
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
      { ...VALID, headers: { lastCol: 9 } },
      { ...VALID, formula: 'x'.repeat(501) },
      { ...VALID, formula: 42 },
    ];
    for (const value of bad) expect(parseSheetAnchor(value)).toBeNull();
  });
});

describe('sheetAnchorLocationLine', () => {
  test('names the sheet, the cell, its labels and its formula, labels and formula as inline code', () => {
    expect(sheetAnchorLocationLine(parseSheetAnchor(VALID)!)).toBe('Sheet `Revenue`, cell C7 (row `EMEA`, column `Q3`), formula `=SUM(C2:C6)`');
  });

  test('a range says cells; absent labels and formula print nothing', () => {
    expect(sheetAnchorLocationLine(parseSheetAnchor({ v: 1, sheet: 'Q1 Data', range: 'B4:D9', fingerprint: '' })!)).toBe('Sheet `Q1 Data`, cells B4:D9');
    expect(sheetAnchorLocationLine(parseSheetAnchor({ ...VALID, headers: { col: 'Q3' }, formula: 'SUM(C2:C6)' })!)).toBe(
      'Sheet `Revenue`, cell C7 (column `Q3`), formula `=SUM(C2:C6)`',
    );
  });

  test('a formula with * and $ reaches the reader exactly, as inline code', () => {
    const formula = '=-ROUND(B30*B31*Assumptions!$B$11,0)';
    const line = sheetAnchorLocationLine(parseSheetAnchor({ ...VALID, range: 'B32', formula })!);
    expect(line.endsWith(`formula \`${formula}\``)).toBe(true);
    // A backtick inside gets a longer fence; whitespace runs never break the line.
    expect(sheetCode('="a`b"')).toBe('``="a`b"``');
    expect(sheetCode('`x')).toBe('`` `x ``');
    expect(sheetCode('a\n  b')).toBe('`a b`');
  });

  test('a range over several columns names the span, or no column when its last label is unknown', () => {
    const range = { v: 1, sheet: 'Plan', range: 'B21:E21', fingerprint: '2.0%' };
    expect(sheetAnchorLocationLine(parseSheetAnchor({ ...range, headers: { row: 'Churn', col: 'Q1 FY27', lastCol: 'Q4 FY27' } })!)).toBe(
      'Sheet `Plan`, cells B21:E21 (row `Churn`, columns `Q1 FY27` to `Q4 FY27`)',
    );
    // An anchor written before spans: its first column alone would misname the range.
    expect(sheetAnchorLocationLine(parseSheetAnchor({ ...range, headers: { row: 'Churn', col: 'Q1 FY27' } })!)).toBe('Sheet `Plan`, cells B21:E21 (row `Churn`)');
    expect(sheetAnchorLocationLine(parseSheetAnchor({ ...range, range: 'B21:B23', headers: { row: 'Starter', lastRow: 'Enterprise', col: 'Q1' } })!)).toBe(
      'Sheet `Plan`, cells B21:B23 (rows `Starter` to `Enterprise`, column `Q1`)',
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
  const grid: Record<string, string> = { '7:3': '1,350,000', '7:1': 'EMEA', '1:3': 'Q3' };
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

  // Sheet: a header row, then one row per name with the same amount in B, then an empty row.
  const sheetOf = (names: string[]): SheetAnchorTarget => ({
    name: 'Costs',
    rows: 9,
    cols: 3,
    text: (r, c) => (r === 1 ? (['Name', 'Amount'][c - 1] ?? '') : names[r - 2] === undefined ? '' : ([names[r - 2]!, '100'][c - 1] ?? '')),
  });
  const before = [sheetOf(['Acme', 'Beta'])];
  const inserted = [sheetOf(['Zenith', 'Acme', 'Beta'])];

  test('the same value in another row, after an insert, is not the cell commented on', () => {
    const beta = parseSheetAnchor({ v: 1, sheet: 'Costs', range: 'B3', fingerprint: '100', headers: { row: 'Beta', col: 'Amount' } })!;
    expect(sheetAnchorRestores(beta, before)).toBe(true);
    expect(sheetAnchorRestores(beta, inserted)).toBe(false);
    const amounts = parseSheetAnchor({ v: 1, sheet: 'Costs', range: 'B1:B3', fingerprint: 'Amount', headers: { lastRow: 'Beta' } })!;
    expect(sheetAnchorRestores(amounts, before)).toBe(true);
    expect(sheetAnchorRestores(amounts, inserted)).toBe(false);
  });

  // Rows keyed by a number and columns headed by a year, the same quantity everywhere.
  const keyed = (ids: string[], years: string[]): SheetAnchorTarget => ({
    name: 'Stock',
    rows: 9,
    cols: 6,
    text: (r, c) => (r === 1 ? (c === 1 ? 'ID' : (years[c - 2] ?? '')) : ids[r - 2] === undefined ? '' : c === 1 ? ids[r - 2]! : years[c - 2] === undefined ? '' : '5'),
  });
  const stock = keyed(['1001', '1002'], ['2024', '2025']);

  test('a row or column with only a number for a label is known by it', () => {
    const range = rangeBounds('C3')!;
    expect(sheetRangeLabels(stock, range)).toEqual({ row: '1002', col: '2025' });
    const anchor = parseSheetAnchor({ v: 1, sheet: 'Stock', range: 'C3', fingerprint: '5', headers: sheetRangeLabels(stock, range) })!;
    expect(sheetAnchorRestores(anchor, [stock])).toBe(true);
    expect(sheetAnchorRestores(anchor, [keyed(['1000', '1001', '1002'], ['2024', '2025'])])).toBe(false);
    expect(sheetAnchorRestores(anchor, [keyed(['1001', '1002'], ['2023', '2024', '2025'])])).toBe(false);
    // The empty row under the list had no label at all.
    const under = rangeBounds('D4')!;
    const empty = parseSheetAnchor({ v: 1, sheet: 'Stock', range: 'D4', fingerprint: '', headers: sheetRangeLabels(stock, under) })!;
    expect(sheetAnchorRestores(empty, [stock])).toBe(true);
    expect(sheetAnchorRestores(empty, [keyed(['1000', '1001', '1002'], ['2024', '2025'])])).toBe(false);
  });

  test('an anchor stored before numbers were labels reads as it did', () => {
    expect(sheetAnchorRestores(parseSheetAnchor({ v: 1, sheet: 'Stock', range: 'C3', fingerprint: '5' })!, [stock])).toBe(true);
    expect(sheetAnchorRestores(parseSheetAnchor({ v: 1, sheet: 'Stock', range: 'D3', fingerprint: '' })!, [stock])).toBe(true);
  });

  test('an empty cell is known by its labels alone, also by one it did not have', () => {
    const nextToBeta = parseSheetAnchor({ v: 1, sheet: 'Costs', range: 'C3', fingerprint: '', headers: { row: 'Beta' } })!;
    expect(sheetAnchorRestores(nextToBeta, before)).toBe(true);
    expect(sheetAnchorRestores(nextToBeta, inserted)).toBe(false);
    const underTheList = parseSheetAnchor({ v: 1, sheet: 'Costs', range: 'C4', fingerprint: '' })!;
    expect(sheetAnchorRestores(underTheList, before)).toBe(true);
    expect(sheetAnchorRestores(underTheList, inserted)).toBe(false);
  });
});
