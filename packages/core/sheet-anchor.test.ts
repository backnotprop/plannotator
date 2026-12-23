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
  formatRange,
  locateSheetAnchor,
  sheetAnchorRestores,
  sheetPlaceOf,
  sheetFingerprint,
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

const tableOf = (rows: readonly (readonly string[])[]): SheetAnchorTarget => ({
  name: 'T',
  rows: rows.length,
  cols: Math.max(1, ...rows.map((row) => row.length)),
  text: (r, c) => rows[r - 1]?.[c - 1] ?? '',
  find: (text) => rows.flatMap((row, r) => row.flatMap((value, c) => (value !== '' && sheetFingerprint(value) === text ? [{ row: r + 1, col: c + 1 }] : []))),
  print: () => JSON.stringify(rows),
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

  test('where the first row label repeats, a second one tells the rows apart', () => {
    const owners = (...rows: string[][]) => tableOf([['Owner', 'Deal', 'Status'], ...rows]);
    const table = owners(['Ann', 'Acme', 'Open'], ['Ann', 'Beta', 'Open'], ['Bob', 'Core', 'Open']);
    const at = (range: string) => parseSheetAnchor({ v: 1, sheet: 'T', range, fingerprint: 'Open', headers: sheetRangeLabels(table, rangeBounds(range)!) })!;
    expect(sheetAnchorLocationLine(at('C3'))).toBe('Sheet `T`, cell C3 (row `Ann`, `Beta`, column `Status`)');
    expect(sheetAnchorLocationLine(at('C4'))).toBe('Sheet `T`, cell C4 (row `Bob`, column `Status`)');
    expect(sheetAnchorRestores(at('C3'), [table])).toBe(true);
    expect(sheetAnchorRestores(at('C3'), [owners(['Ann', 'Zenith', 'Open'], ['Ann', 'Acme', 'Open'], ['Ann', 'Beta', 'Open'])])).toBe(false);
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

/** A table whose rows and columns keep their `id` through every change, which the code under test never sees. */
interface Sheet { name: string; cols: number[]; rows: { id: number; cells: Map<number, string> }[] }

function randomFrom(seed: number): (n: number) => number {
  let state = seed + 1;
  return (n) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9;
    state ^= state >>> 13;
    return (state >>> 0) % n;
  };
}

describe('words not sent yet', () => {
  const RUNS = Number(process.env.SHEET_RUNS ?? 400);
  const VALUES: Record<string, readonly string[]> = {
    '#': [''],
    Owner: ['Ann', 'Ann', 'Bob', '12', ''],
    Deal: ['Acme', 'Beta', 'Core', '7', ''],
    Status: ['Open', 'Open', 'Won', ''],
    Amount: ['5', '5', '40', ''],
    Paid: ['5', '40', ''],
  };

  test('sit on the row they were written on, or their cell is gone', () => {
    let kept = 0;
    let moved = 0;
    let gone = 0;
    for (let seed = 0; seed < RUNS; seed += 1) {
      const next = randomFrom(seed);
      let ids = 0;
      const kinds = new Map<number, string>();
      const newCol = (kind: string) => (kinds.set((ids += 1), kind), ids);
      const value = (col: number) => {
        const of = VALUES[kinds.get(col)!]!;
        return next(4) === 0 ? `${of[0]} ${next(30)}` : of[next(of.length)]!;
      };
      const newRow = (cols: number[]) => ({ id: (ids += 1), cells: new Map(cols.map((col) => [col, value(col)])) });
      const renumber = (sheet: Sheet) => {
        const number = sheet.cols.find((col) => kinds.get(col) === '#');
        if (number !== undefined) sheet.rows.forEach((row, r) => r > 0 && row.cells.set(number, String(r)));
        return sheet;
      };
      const newSheet = (name: string): Sheet => {
        const heads = [...(next(2) === 0 ? ['#'] : []), 'Owner', 'Deal', 'Status', 'Amount', next(3) === 0 ? 'Amount' : 'Paid'];
        const cols = heads.map(newCol);
        const rows = [{ id: (ids += 1), cells: new Map(cols.map((col, i) => [col, heads[i]!])) }];
        for (let i = 2 + next(8); i > 0; i -= 1) rows.push(newRow(cols));
        return renumber({ name, cols, rows });
      };
      const texts = (of: Sheet) => of.rows.map((row) => of.cols.map((col) => row.cells.get(col)!));
      const first = (row: Sheet['rows'][number], cols: number[]) => cols.map((col) => row.cells.get(col)!).find((text) => text !== '');
      /** The rows a word names alone. A word that names one row and then another is a row renamed: no reader could tell. */
      const named = (of: Sheet) => {
        const rows = new Map<string, number | null>();
        for (const row of of.rows) {
          const name = first(row, of.cols);
          if (name !== undefined && !/\d/u.test(name)) rows.set(name, rows.has(name) ? null : row.id);
        }
        return rows;
      };
      const changed = (was: Sheet): Sheet => {
        const now: Sheet = { name: was.name, cols: [...was.cols], rows: was.rows.map((row) => ({ id: row.id, cells: new Map(row.cells) })) };
        for (let i = next(4); i > 0; i -= 1) {
          const row = 1 + next(Math.max(1, now.rows.length - 1));
          const at = next(now.cols.length);
          const col = now.cols[at]!;
          switch (next(9)) {
            case 0:
            case 1:
              now.rows.splice(row, 0, newRow(now.cols));
              break;
            case 2:
              now.rows.splice(row, 1);
              break;
            case 3:
              now.rows = [now.rows[0]!, ...now.rows.slice(1).sort((a, b) => (a.cells.get(col)! < b.cells.get(col)! ? -1 : 1))];
              break;
            case 4: {
              const added = newCol(['Status', 'Amount', 'Paid'][next(3)]!);
              now.cols.splice(next(now.cols.length + 1), 0, added);
              now.rows.forEach((one, r) => one.cells.set(added, r === 0 ? `Extra ${added}` : value(added)));
              break;
            }
            case 5:
              now.cols.splice(next(now.cols.length), 0, ...now.cols.splice(at, 1));
              break;
            case 6: {
              const other = next(now.cols.length);
              [now.cols[at], now.cols[other]] = [now.cols[other]!, col];
              break;
            }
            default:
              now.rows[row]?.cells.set(col, value(col));
          }
        }
        return renumber(now);
      };
      const change = (was: Sheet): Sheet => {
        const before = owners.get(was.name)!;
        for (;;) {
          const now = changed(was);
          const names = [...named(now)].filter((entry): entry is [string, number] => entry[1] !== null);
          if (names.some(([name, id]) => (before.get(name) ?? id) !== id)) continue;
          for (const [name, id] of names) before.set(name, id);
          return now;
        }
      };

      let sheets = [newSheet('T'), newSheet('Other')];
      const owners = new Map(sheets.map((sheet) => [sheet.name, new Map([...named(sheet)].filter((entry): entry is [string, number] => entry[1] !== null))]));
      const write = (sheet: Sheet, r: number, c: number) => {
        const lines = texts(sheet);
        const target = { ...tableOf(lines), name: sheet.name };
        const range = { top: r + 1, left: c + 1, bottom: r + 1, right: c + 1 };
        const anchor = parseSheetAnchor({ v: 1, sheet: sheet.name, range: formatRange(range), fingerprint: target.text(r + 1, c + 1), headers: sheetRangeLabels(target, range) })!;
        return { anchor, range, place: sheetPlaceOf(target, range), row: sheet.rows[r]!.id, col: sheet.cols[c]!, lines, r, c };
      };
      const on = sheets[next(2)]!;
      let words = write(on, next(on.rows.length), next(on.cols.length));
      for (let round = 0; round < 4; round += 1) {
        sheets = sheets.map(change);
        if (next(4) === 0) sheets.reverse();
        const sheet = sheets.find((one) => one.name === words.anchor.sheet)!;
        const now = texts(sheet);
        const found = locateSheetAnchor(words.anchor, sheets.map((one) => ({ ...tableOf(texts(one)), name: one.name })), words.place);
        if (JSON.stringify(now) === JSON.stringify(words.lines)) expect(found).toEqual(words.range);
        if (found === null) {
          gone += 1;
          continue;
        }
        const [r, c] = [found.top - 1, found.left - 1];
        const alike = JSON.stringify(now[r]) === JSON.stringify(words.lines[words.r]);
        const sameCol = sheet.cols[c] === words.col || (alike && now[0]![c] === words.lines[0]![words.c]);
        if ((sheet.rows[r]!.id !== words.row && !alike) || !sameCol || now[r]![c] !== words.lines[words.r]![words.c]) {
          throw new Error(`run ${seed}: words on ${words.anchor.range} went to ${formatRange(found)}\n${JSON.stringify(words.lines)}\n${JSON.stringify(now)}`);
        }
        if (r === words.r && c === words.c) kept += 1;
        else moved += 1;
        words = write(sheet, r, c);
      }
    }
    if (process.env.SHEET_RUNS) console.log({ runs: RUNS, kept, moved, gone });
    expect(kept).toBeGreaterThan(RUNS / 2);
    expect(moved).toBeGreaterThan(RUNS / 8);
  });
});
