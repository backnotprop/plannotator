/**
 * The spreadsheet reader over real workbooks, built here with the library's own writer (no binary
 * fixture is checked in). What regresses if these fail:
 * - a cell shows its raw value instead of the text Excel prints (`1350000` for `1,350,000`, `0.5` for `50.0%`), or a
 *   formula cell loses its formula text;
 * - a formula is calculated instead of shown as the value the file cached (a reader that evaluates would run
 *   whatever the formula does);
 * - a hyperlink comes back as anything but text;
 * - an `.xlsm`'s macros are not noted (no badge), or hidden sheets are not marked, or merges are lost;
 * - a file past the cell cap, or a zip bomb, is read instead of falling back to the download card.
 */
import { describe, expect, test } from 'bun:test';
import { makeFormula } from '@office-kit/xlsx/cell';
import { setCell } from '@office-kit/xlsx/worksheet';
import { revenueWorkbook } from '../../test-setup/sheetWorkbook';
import { parseSheetWorkbook, SHEET_LIMITS, type SheetData, type SheetWorkbookModel } from './sheetModel';

async function read(bytes: Uint8Array, limits = SHEET_LIMITS): Promise<SheetWorkbookModel> {
  const result = await parseSheetWorkbook(bytes, limits);
  if ('reason' in result) throw new Error(`not read: ${result.reason}`);
  return result.model;
}

const cellAt = (sheet: SheetData, r: number, c: number) => sheet.cells.find((cell) => cell.r === r && cell.c === c);

describe('parseSheetWorkbook', () => {
  test('cells show their display text, formula cells their formula too', async () => {
    const revenue = (await read(await revenueWorkbook())).sheets[0]!;
    expect(cellAt(revenue, 7, 3)).toEqual({ r: 7, c: 3, text: '1,350,000', formula: '=SUM(C2:C6)' });
    expect(cellAt(revenue, 8, 3)?.text).toBe('50.0%');
    expect(cellAt(revenue, 7, 1)?.text).toBe('EMEA');
  });

  test('a formula is never calculated: the cached value shows', async () => {
    const revenue = (await read(await revenueWorkbook())).sheets[0]!;
    expect(cellAt(revenue, 9, 3)).toEqual({ r: 9, c: 3, text: '99', formula: '=1+1' });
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

  test('past the cell cap the file falls back', async () => {
    const bytes = await revenueWorkbook();
    expect(await parseSheetWorkbook(bytes, { ...SHEET_LIMITS, maxCells: 5 })).toEqual({ ok: false, reason: 'too-many-cells' });
  });

  test('a zip bomb falls back', async () => {
    // 32 MiB of zeros deflate to a few dozen KiB: a ratio far past 100:1.
    const bytes = await revenueWorkbook((wb) => {
      wb.passthrough = new Map([['xl/bomb.bin', new Uint8Array(32 * 1024 * 1024)]]);
    });
    expect(bytes.byteLength).toBeLessThan(1024 * 1024);
    expect(await parseSheetWorkbook(bytes)).toEqual({ ok: false, reason: 'too-big' });
  });

  test('not a workbook, or encrypted, falls back without reaching the library', async () => {
    expect(await parseSheetWorkbook(new TextEncoder().encode('Region,Total\n'))).toEqual({ ok: false, reason: 'not-a-zip' });
    const cfb = new Uint8Array(1024);
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(await parseSheetWorkbook(cfb)).toEqual({ ok: false, reason: 'encrypted' });
  });
});
