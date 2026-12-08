/**
 * The checks made on a spreadsheet file before the reader sees it. What regresses if these fail:
 * - a `.ods`, `.xls` or `.xlsb` (or a name that only contains ".xlsx") is offered to the sheet viewer;
 * - a file over 16 MiB, a zip with more than 2,000 entries, an encrypted workbook (an OLE compound file) or a zip
 *   that is not a workbook reaches the reader instead of the download card;
 * - a macro-enabled workbook is not noted (no "Contains macros" badge), or noting it needs the VBA part read.
 *
 * Fixtures are built here by a tiny stored-zip writer; no binary file is checked in.
 */
import { describe, expect, test } from 'bun:test';
import { isSpreadsheetName, sniffSpreadsheet, SPREADSHEET_MAX_BYTES, SPREADSHEET_MAX_ENTRIES } from './spreadsheet-file';

/** A zip of stored (uncompressed) entries: enough for the central directory the sniff reads. */
function storedZip(entries: ReadonlyArray<readonly [string, string]>): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, body] of entries) {
    const n = enc.encode(name);
    const data = enc.encode(body);
    const local = new Uint8Array(30 + n.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    local.set(data, 30 + n.length);
    const central = new Uint8Array(46 + n.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, offset, true);
    central.set(n, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const dirSize = centrals.reduce((sum, c) => sum + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const WORKBOOK: Array<[string, string]> = [
  ['[Content_Types].xml', '<Types/>'],
  ['_rels/.rels', '<Relationships/>'],
  ['xl/workbook.xml', '<workbook/>'],
  ['xl/worksheets/sheet1.xml', '<worksheet/>'],
];

describe('isSpreadsheetName', () => {
  test('.xlsx and .xlsm only, any case', () => {
    expect(isSpreadsheetName('Budget.xlsx')).toBe(true);
    expect(isSpreadsheetName('macros.XLSM')).toBe(true);
    for (const name of ['old.xls', 'binary.xlsb', 'open.ods', 'data.csv', 'report.xlsx.pdf', 'xlsx']) {
      expect(isSpreadsheetName(name)).toBe(false);
    }
  });
});

describe('sniffSpreadsheet', () => {
  test('a workbook passes; a VBA part is noted by its name', () => {
    expect(sniffSpreadsheet(storedZip(WORKBOOK))).toEqual({ ok: true, entries: 4, macros: false });
    expect(sniffSpreadsheet(storedZip([...WORKBOOK, ['xl/vbaProject.bin', 'not read']]))).toEqual({ ok: true, entries: 5, macros: true });
  });

  test('a zip that is not a workbook, or not a zip, is refused', () => {
    expect(sniffSpreadsheet(storedZip([['[Content_Types].xml', ''], ['word/document.xml', '']]))).toEqual({ ok: false, reason: 'not-a-workbook' });
    expect(sniffSpreadsheet(new TextEncoder().encode('Region,Total\nEMEA,1350000\n'))).toEqual({ ok: false, reason: 'not-a-zip' });
  });

  test('an encrypted workbook (an OLE compound file) is refused', () => {
    const cfb = new Uint8Array(512);
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(sniffSpreadsheet(cfb)).toEqual({ ok: false, reason: 'encrypted' });
  });

  test('past the entry or size cap is refused', () => {
    const many = Array.from({ length: SPREADSHEET_MAX_ENTRIES + 1 }, (_, i) => [`xl/media/p${i}.bin`, ''] as const);
    expect(sniffSpreadsheet(storedZip([...WORKBOOK, ...many]))).toEqual({ ok: false, reason: 'too-many-entries' });
    expect(sniffSpreadsheet(new Uint8Array(SPREADSHEET_MAX_BYTES + 1))).toEqual({ ok: false, reason: 'too-large' });
  });
});
