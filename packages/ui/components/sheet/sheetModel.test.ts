/**
 * The spreadsheet reader over real workbooks, built here with the library's own writer (no binary
 * fixture is checked in). What regresses if these fail:
 * - a cell shows its raw value instead of the text Excel prints (`1350000` for `1,350,000`, `0.5` for `50.0%`), or a
 *   formula cell loses its formula text;
 * - a formula is calculated instead of shown as the value the file cached (a reader that evaluates would run
 *   whatever the formula does);
 * - a hyperlink comes back as anything but text;
 * - an `.xlsm`'s macros are not noted (no badge), or hidden sheets are not marked, or merges are lost;
 * - a zip bomb (a file that unpacks past the memory limits) is read instead of falling back to the download card,
 *   or a fixed cap on cells or rows refuses, or cuts short, a tall sheet;
 * - the look Excel shows is lost: column widths, row heights, hidden rows and columns, the frozen pane, the font, fill,
 *   borders and alignment, a theme colour with its tint (the file's theme, else Office's), a `[Red]` section colour,
 *   or a built-in short date not in the reader's locale.
 */
import { describe, expect, test } from 'bun:test';
import { makeFormula } from '@office-kit/xlsx/cell';
import { setCell, setRowHeight } from '@office-kit/xlsx/worksheet';
import { setFontSize } from '@office-kit/xlsx/styles';
import { revenueWorkbook, styledWorkbook } from '../../test-setup/sheetWorkbook';
import { readCell } from './sheetCells';
import { pointsToPx } from './sheetStyle';
import { autofitRowPx, parseSheetWorkbook, SHEET_LIMITS, type SheetData, type SheetWorkbookModel } from './sheetModel';

async function read(bytes: Uint8Array, limits = SHEET_LIMITS): Promise<SheetWorkbookModel> {
  const result = await parseSheetWorkbook(bytes, limits);
  if ('reason' in result) throw new Error(`not read: ${result.reason}`);
  return result.model;
}

const cellAt = (sheet: SheetData, r: number, c: number) => readCell(sheet.cells, r, c);

describe('parseSheetWorkbook', () => {
  test('cells show their display text, formula cells their formula too', async () => {
    const revenue = (await read(await revenueWorkbook())).sheets[0]!;
    expect(cellAt(revenue, 7, 3)).toEqual({ r: 7, c: 3, text: '1,350,000', formula: '=SUM(C2:C6)', kind: 'n' });
    expect(cellAt(revenue, 8, 3)?.text).toBe('50.0%');
    expect(cellAt(revenue, 7, 1)?.text).toBe('EMEA');
  });

  test('a formula is never calculated: the cached value shows', async () => {
    const revenue = (await read(await revenueWorkbook())).sheets[0]!;
    expect(cellAt(revenue, 9, 3)).toEqual({ r: 9, c: 3, text: '99', formula: '=1+1', kind: 'n' });
  });

  test('a formula with no saved result (as openpyxl writes) shows its formula, marked, never a calculated value', async () => {
    const bytes = await revenueWorkbook((wb) => {
      const ws = wb.sheets[0]!.sheet as Parameters<typeof setCell>[0];
      setCell(ws, 6, 4, 3);
      setCell(ws, 6, 5, 4);
      setCell(ws, 6, 6, makeFormula('D6*E6'));
      // An empty-string result is a saved result: it stays blank.
      setCell(ws, 6, 7, makeFormula('""', { cachedValue: '' }));
    });
    const revenue = (await read(bytes)).sheets[0]!;
    expect(cellAt(revenue, 6, 6)).toEqual({ r: 6, c: 6, text: '', formula: '=D6*E6', noResult: true });
    expect(cellAt(revenue, 6, 7)).toEqual({ r: 6, c: 7, text: '', formula: '=""' });
  });

  test('a hyperlink is text only', async () => {
    const revenue = (await read(await revenueWorkbook())).sheets[0]!;
    const cell = cellAt(revenue, 12, 1)!;
    expect(cell.text).toBe('Pricing page');
    expect(typeof cell.link).toBe('string');
    expect(cell.link).toBe('https://example.com/pricing');
  });

  test('merges, sheet visibility and the extent come through', async () => {
    const model = await read(await revenueWorkbook());
    expect(model.sheets.map((s) => [s.name, s.state])).toEqual([
      ['Revenue', 'visible'],
      ['Scratch', 'hidden'],
      ['Config', 'veryHidden'],
    ]);
    expect(model.sheets[0]!.merges).toEqual([{ top: 10, left: 1, bottom: 11, right: 2 }]);
    expect([model.sheets[0]!.rows, model.sheets[0]!.cols]).toEqual([12, 3]);
    expect(model.macros).toBe(false);
  });

  test('a macro-enabled workbook is noted, its macros neither run nor shown', async () => {
    const bytes = await revenueWorkbook((wb) => {
      wb.vbaProject = new Uint8Array([0xcc, 0x61, 0xff, 0x00]);
      wb.fileFormat = 'xlsm';
    });
    const model = await read(bytes);
    expect(model.macros).toBe(true);
    expect(model.sheets[0]!.name).toBe('Revenue');
  });

  test('no cell or row cap: a tall sheet is read to its last row', async () => {
    const rows = 120_000;
    const bytes = await revenueWorkbook((wb) => {
      const ws = wb.sheets[0]!.sheet as Parameters<typeof setCell>[0];
      for (let r = 13; r <= rows; r += 1) setCell(ws, r, 1, r);
    });
    const revenue = (await read(bytes)).sheets[0]!;
    expect(revenue.rows).toBe(rows);
    expect(cellAt(revenue, rows, 1)?.text).toBe(String(rows));
  });

  test('a zip bomb falls back', async () => {
    // 160 MiB of zeros deflate to a few hundred KiB, and unpack past the 128 MiB memory limit.
    const bytes = await revenueWorkbook((wb) => {
      wb.passthrough = new Map([['xl/bomb.bin', new Uint8Array(160 * 1024 * 1024)]]);
    });
    expect(bytes.byteLength).toBeLessThan(1024 * 1024);
    expect(await parseSheetWorkbook(bytes)).toEqual({ ok: false, reason: 'too-big' });
  });

  test('a row with no stored height fits its largest one-line font; a stored height is kept', async () => {
    expect(autofitRowPx(pointsToPx(11))).toBe(20);
    const model = await read(
      await revenueWorkbook((wb) => {
        const ws = wb.sheets[0]!.sheet as Parameters<typeof setCell>[0];
        setFontSize(wb, setCell(ws, 1, 1, 'Regional pipeline review'), 22);
        setFontSize(wb, setCell(ws, 2, 1, 'Stored height'), 22);
        setRowHeight(ws, 2, 15);
      }),
    );
    const rows = new Map(model.sheets[0]!.layout.rowSizes);
    expect(rows.get(1)).toBe(autofitRowPx(pointsToPx(22)));
    expect(rows.get(1)!).toBeGreaterThan(36);
    expect(rows.has(2)).toBe(false);
  });

  test('not a workbook, or encrypted, falls back without reaching the library', async () => {
    expect(await parseSheetWorkbook(new TextEncoder().encode('Region,Total\n'))).toEqual({ ok: false, reason: 'not-a-zip' });
    const cfb = new Uint8Array(1024);
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(await parseSheetWorkbook(cfb)).toEqual({ ok: false, reason: 'encrypted' });
  });

  test('the layout and look come through as plain data', async () => {
    const model = await read(await styledWorkbook());
    const sheet = model.sheets[0]!;
    expect(sheet.layout).toEqual({
      colPx: 64,
      rowPx: 20,
      colSizes: [[1, 210], [4, 0]],
      // Row 1 has no stored height: its 14 pt header grows it as Excel's autofit does (about 19 pt).
      rowSizes: [[1, 26], [2, 60], [3, 0]],
      freezeRows: 1,
      freezeCols: 1,
      gridLines: true,
    });
    const look = (r: number, c: number) => model.styles[cellAt(sheet, r, c)!.s!]!;
    expect(look(1, 1)).toEqual({
      font: { sizePx: 19, bold: true, color: '#0000FF' },
      fill: '#FFFF00',
      border: { top: '1px solid #000000', right: '1px solid #000000', bottom: '1px solid #000000', left: '1px solid #000000' },
    });
    // No theme part: the Office theme's accent1 (4472C4) lightened 40 %, accent2 (ED7D31) darkened 25 %.
    expect(look(1, 2)).toEqual({ font: { color: '#8FAADC' }, fill: '#C55A11' });
    expect(look(2, 1)).toEqual({ align: { h: 'center', v: 'center', wrap: true } });
    expect(look(2, 2)).toEqual({ align: { indent: 2 } });
    expect(cellAt(sheet, 4, 1)).toEqual({ r: 4, c: 1, text: '-1,234.50', kind: 'n', color: '#FF0000' });
    expect(cellAt(sheet, 4, 2)).toEqual({ r: 4, c: 2, text: '1,234.50', kind: 'n' });
    expect(cellAt(sheet, 5, 1)?.kind).toBe('b');
    expect(model.base).toEqual({ family: '"Calibri", Carlito, sans-serif', sizePx: 15, color: '#000000' });
  });

  test("the file's own theme colours are used", async () => {
    const model = await read(await styledWorkbook({ theme: true }));
    // accent1 is 2E8B57 in this theme, lightened 40 %.
    expect(model.styles[cellAt(model.sheets[0]!, 1, 2)!.s!]!.font).toEqual({ color: '#6CCF98' });
  });

  test("a built-in short date (format 14) is shown in the reader's locale; written formats stay as written", async () => {
    const bytes = await styledWorkbook();
    const de = await parseSheetWorkbook(bytes, SHEET_LIMITS, { locale: 'de-DE' });
    const us = await parseSheetWorkbook(bytes, SHEET_LIMITS, { locale: 'en-US' });
    if (!de.ok || !us.ok) throw new Error('not read');
    expect(cellAt(de.model.sheets[0]!, 4, 3)?.text).toBe('9.12.2025');
    expect(cellAt(us.model.sheets[0]!, 4, 3)?.text).toBe('12/9/2025');
    expect(cellAt(de.model.sheets[0]!, 4, 2)?.text).toBe('1,234.50');
  });
});
