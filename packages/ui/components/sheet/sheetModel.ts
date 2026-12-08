/**
 * The spreadsheet reader. The ONLY module that calls
 * `@office-kit/xlsx`, so the reader can be swapped without touching the grid.
 * It runs inside a Web Worker (`sheetWorker.ts`); a host registers it through
 * `utils/sheet.ts` (`setSheetParser`), so a host that never opts in never
 * carries the library.
 *
 * The file is untrusted. Before the library sees it: at most 16 MiB, its zip
 * directory checked (`sniffSpreadsheet`: at most 2,000 entries, a workbook,
 * not encrypted; the VBA part is noted by name, never read by this code).
 * While it reads: the library's decompression caps are set explicitly
 * (128 MiB inflated, 100:1 per entry) and its content cap to 500,000 cells.
 * What it gives back is plain data: each cell's display text (a formula's
 * value as the file cached it; nothing is ever calculated), its formula as
 * text, a hyperlink's target as text, the merged ranges and each sheet's
 * visibility. External links are never followed (the library keeps them as
 * opaque parts). Any refusal or failure is a reason, and the viewer shows the
 * host's download card instead.
 */
import { fromArrayBuffer, loadWorkbook, type LoadOptions } from '@office-kit/xlsx/io';
import { getFormulaText, type Cell } from '@office-kit/xlsx/cell';
import { getCellDisplayText } from '@office-kit/xlsx/styles';
import { iterCells, getMergedCells, listHyperlinks } from '@office-kit/xlsx/worksheet';
import {
  OpenXmlContentLimitError,
  OpenXmlDecompressionBombError,
  OpenXmlUnsupportedFormatError,
} from '@office-kit/xlsx/utils';
import { rangeBounds, SHEET_FORMULA_MAX } from '@plannotator/core/sheet-anchor';
import { sniffSpreadsheet, SPREADSHEET_MAX_BYTES, type SpreadsheetRefusal } from '@plannotator/core/spreadsheet-file';

/** One cell that shows something. Rows and columns are 1-based. */
export interface SheetCell {
  readonly r: number;
  readonly c: number;
  /** What Excel would print in the cell (its value through its number format). */
  readonly text: string;
  /** The cell's formula, with its leading `=`, when it has one. */
  readonly formula?: string;
  /**
   * A formula the file saved no result for (`<f>D6*E6</f><v/>`, as openpyxl and some other generators write): `text`
   * is empty, and the viewer shows the formula itself, marked. Nothing calculates it.
   */
  readonly noResult?: true;
  /** A hyperlink's target, as text only: never a link. */
  readonly link?: string;
}

/** A merged range, 1-based and inclusive: its value is in the top-left cell. */
export interface SheetMerge {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export type SheetVisibility = 'visible' | 'hidden' | 'veryHidden';

export interface SheetData {
  readonly name: string;
  readonly state: SheetVisibility;
  /** The last row and column holding a shown cell or a merge (0 for an empty sheet). */
  readonly rows: number;
  readonly cols: number;
  readonly cells: readonly SheetCell[];
  readonly merges: readonly SheetMerge[];
}

export interface SheetWorkbookModel {
  /** The worksheets in tab order (chartsheets are left out). */
  readonly sheets: readonly SheetData[];
  /** The sheet Excel opens on, as an index into `sheets`. */
  readonly active: number;
  /** The file carries a VBA project (an `.xlsm`'s macros). It is never run, nor read. */
  readonly macros: boolean;
}

/** Why a file is offered as a download instead of shown. */
export type SheetFallbackReason =
  | SpreadsheetRefusal
  /** Inflates past the decompression caps (a zip bomb). */
  | 'too-big'
  /** More cells than the grid shows. */
  | 'too-many-cells'
  /** Not readable as a workbook. */
  | 'unreadable'
  /** The reader took longer than its time limit. */
  | 'timeout'
  /** No host registered a reader. */
  | 'no-reader';

export type SheetParseResult =
  | { readonly ok: true; readonly model: SheetWorkbookModel }
  | { readonly ok: false; readonly reason: SheetFallbackReason };

export interface SheetLimits {
  readonly maxBytes: number;
  readonly maxCells: number;
  readonly maxEntryUncompressedBytes: number;
  readonly maxTotalUncompressedBytes: number;
  readonly maxCompressionRatio: number;
}

export const SHEET_LIMITS: SheetLimits = {
  maxBytes: SPREADSHEET_MAX_BYTES,
  maxCells: 500_000,
  maxEntryUncompressedBytes: 128 * 1024 * 1024,
  maxTotalUncompressedBytes: 128 * 1024 * 1024,
  maxCompressionRatio: 100,
};

/** More shown cells than the cap (the library's cap also counts cells that only carry a style). */
class TooManyCells extends Error {}

/** Whether a formula cell carries no saved result: no cached value at all (an empty string result is one). */
function lacksResult(cell: Cell): boolean {
  const value = cell.value as { kind?: unknown; cachedValue?: unknown } | null | undefined;
  return value != null && typeof value === 'object' && value.kind === 'formula' && (value.cachedValue === undefined || value.cachedValue === null);
}

function displayText(workbook: Parameters<typeof getCellDisplayText>[0], cell: Cell): string {
  try {
    return getCellDisplayText(workbook, cell);
  } catch {
    return '';
  }
}

/** Read a spreadsheet file into plain data, or the reason it is not shown. Never throws. */
export async function parseSheetWorkbook(input: ArrayBuffer | Uint8Array, limits: SheetLimits = SHEET_LIMITS): Promise<SheetParseResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > limits.maxBytes) return { ok: false, reason: 'too-large' };
  const sniff = sniffSpreadsheet(bytes);
  if ('reason' in sniff) return { ok: false, reason: sniff.reason };
  const options: LoadOptions = {
    decompressionLimits: {
      maxEntryUncompressedBytes: limits.maxEntryUncompressedBytes,
      maxTotalUncompressedBytes: limits.maxTotalUncompressedBytes,
      maxCompressionRatio: limits.maxCompressionRatio,
    },
    contentLimits: { maxCells: limits.maxCells },
  };
  try {
    const workbook = await loadWorkbook(fromArrayBuffer(bytes), options);
    const sheets: SheetData[] = [];
    let active = 0;
    let shown = 0;
    workbook.sheets.forEach((ref, index) => {
      if (ref.kind !== 'worksheet') return;
      if (index === workbook.activeSheetIndex) active = sheets.length;
      const ws = ref.sheet;
      const links = new Map<string, string>();
      for (const link of listHyperlinks(ws)) {
        const target = link.target ?? (link.location ? `#${link.location}` : '');
        const bounds = rangeBounds(link.ref);
        if (target === '' || bounds === null) continue;
        // Only the link's top-left cell is named: a range link is one link.
        links.set(`${bounds.top}:${bounds.left}`, target.slice(0, 2_000));
      }
      const cells: SheetCell[] = [];
      let rows = 0;
      let cols = 0;
      for (const cell of iterCells(ws)) {
        const text = displayText(workbook, cell);
        const formula = getFormulaText(cell);
        if (text === '' && formula === undefined) continue;
        shown += 1;
        if (shown > limits.maxCells) throw new TooManyCells();
        const link = links.get(`${cell.row}:${cell.col}`);
        const noResult = formula !== undefined && text === '' && lacksResult(cell);
        cells.push({
          r: cell.row,
          c: cell.col,
          text,
          ...(formula !== undefined ? { formula: `=${formula}`.slice(0, SHEET_FORMULA_MAX) } : {}),
          ...(link !== undefined ? { link } : {}),
          ...(noResult ? { noResult: true as const } : {}),
        });
        if (cell.row > rows) rows = cell.row;
        if (cell.col > cols) cols = cell.col;
      }
      const merges: SheetMerge[] = getMergedCells(ws).map((m) => ({ top: m.minRow, left: m.minCol, bottom: m.maxRow, right: m.maxCol }));
      for (const m of merges) {
        if (m.bottom > rows) rows = m.bottom;
        if (m.right > cols) cols = m.right;
      }
      sheets.push({ name: ws.title, state: ref.state, rows, cols, cells, merges });
    });
    if (sheets.length === 0) return { ok: false, reason: 'unreadable' };
    return { ok: true, model: { sheets, active, macros: sniff.macros } };
  } catch (error) {
    if (error instanceof OpenXmlDecompressionBombError) return { ok: false, reason: 'too-big' };
    if (error instanceof OpenXmlContentLimitError || error instanceof TooManyCells) return { ok: false, reason: 'too-many-cells' };
    if (error instanceof OpenXmlUnsupportedFormatError) return { ok: false, reason: 'encrypted' };
    return { ok: false, reason: 'unreadable' };
  }
}
