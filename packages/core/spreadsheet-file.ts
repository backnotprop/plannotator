/**
 * Spreadsheet files (`.xlsx`, `.xlsm`): the pure, browser-safe checks made
 * before a file is handed to the reader (`@plannotator/ui/components/sheet`).
 *
 * The file is untrusted. `sniffSpreadsheet` reads only the zip's central
 * directory (the list of names at its end), never inflates anything, and says
 * whether the bytes are a workbook within the caps: at most 16 MiB, at most
 * 2,000 zip entries, and both `[Content_Types].xml` and `xl/workbook.xml`
 * present. An encrypted workbook (an OLE compound file, which is also what a
 * legacy `.xls` is) is refused. A macro-enabled workbook is noted by the name
 * of its VBA part alone: the part itself is never read. Any refusal means the
 * file is offered as a download, as before.
 *
 * `.ods`, `.xls` and `.xlsb` are not spreadsheets here.
 */

/** The largest spreadsheet file read, in bytes. */
export const SPREADSHEET_MAX_BYTES = 16 * 1024 * 1024;
/** The most zip entries a spreadsheet may have. */
export const SPREADSHEET_MAX_ENTRIES = 2_000;

/** Whether the name is one the sheet viewer reads: `.xlsx` or `.xlsm`, any case. */
export function isSpreadsheetName(name: string): boolean {
  return /\.xls[xm]$/iu.test(name);
}

export type SpreadsheetRefusal = 'too-large' | 'encrypted' | 'not-a-zip' | 'too-many-entries' | 'not-a-workbook';

export type SpreadsheetSniff =
  | { readonly ok: true; readonly entries: number; readonly macros: boolean }
  | { readonly ok: false; readonly reason: SpreadsheetRefusal };

/** An OLE compound file: an encrypted xlsx, or a legacy xls. */
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
/** The end record is 22 bytes plus a comment of at most 65535. */
const EOCD_MIN = 22;
const EOCD_SEARCH = EOCD_MIN + 0xffff;

/**
 * Whether the bytes are a spreadsheet within the caps, from the zip's central
 * directory alone. Never throws.
 */
export function sniffSpreadsheet(bytes: Uint8Array): SpreadsheetSniff {
  if (bytes.byteLength > SPREADSHEET_MAX_BYTES) return { ok: false, reason: 'too-large' };
  if (bytes.byteLength >= CFB_MAGIC.length && CFB_MAGIC.every((b, i) => bytes[i] === b)) {
    return { ok: false, reason: 'encrypted' };
  }
  if (bytes.byteLength < EOCD_MIN) return { ok: false, reason: 'not-a-zip' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const floor = Math.max(0, bytes.byteLength - EOCD_SEARCH);
  for (let at = bytes.byteLength - EOCD_MIN; at >= floor; at -= 1) {
    if (view.getUint32(at, true) === EOCD_SIG) {
      eocd = at;
      break;
    }
  }
  if (eocd === -1) return { ok: false, reason: 'not-a-zip' };
  const declared = view.getUint16(eocd + 10, true);
  const dirSize = view.getUint32(eocd + 12, true);
  const dirStart = view.getUint32(eocd + 16, true);
  // 0xffff entries means a zip64 count: far past the cap either way.
  if (declared > SPREADSHEET_MAX_ENTRIES) return { ok: false, reason: 'too-many-entries' };
  if (dirStart + dirSize > eocd) return { ok: false, reason: 'not-a-zip' };
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let contentTypes = false;
  let workbook = false;
  let macros = false;
  let entries = 0;
  let at = dirStart;
  while (at + 46 <= dirStart + dirSize) {
    if (view.getUint32(at, true) !== CENTRAL_SIG) return { ok: false, reason: 'not-a-zip' };
    entries += 1;
    if (entries > SPREADSHEET_MAX_ENTRIES) return { ok: false, reason: 'too-many-entries' };
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    if (at + 46 + nameLength > dirStart + dirSize) return { ok: false, reason: 'not-a-zip' };
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)).replace(/\\/gu, '/').replace(/^\/+/u, '');
    const lower = name.toLowerCase();
    if (lower === '[content_types].xml') contentTypes = true;
    else if (lower === 'xl/workbook.xml') workbook = true;
    else if (lower === 'vbaproject.bin' || lower.endsWith('/vbaproject.bin')) macros = true;
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (entries !== declared) return { ok: false, reason: 'not-a-zip' };
  if (!contentTypes || !workbook) return { ok: false, reason: 'not-a-workbook' };
  return { ok: true, entries, macros };
}
