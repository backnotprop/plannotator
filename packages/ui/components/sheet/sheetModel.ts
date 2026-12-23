/**
 * The spreadsheet reader. The ONLY module that calls
 * `@office-kit/xlsx`, so the reader can be swapped without touching the grid.
 * It runs inside a Web Worker (`sheetWorker.ts`); a host registers it through
 * `utils/sheet.ts` (`setSheetParser`), so a host that never opts in never
 * carries the library.
 *
 * The file is untrusted. Before the library sees it, its zip directory is
 * checked (`sniffSpreadsheet`: a workbook, not encrypted; the VBA part is noted
 * by name, never read by this code). There is no cap on the file's size, its
 * zip entries, its cells or its rows. What stops a file too big to read is how
 * much it unpacks to (`SHEET_LIMITS`: 128 MiB per part and in total), so a zip
 * bomb cannot fill the worker's memory, and the worker's time limit
 * (`utils/sheet.ts`).
 * What it gives back is plain data: each cell's display text (a formula's
 * value as the file cached it; nothing is ever calculated), its formula as
 * text, a hyperlink's target as text, the merged ranges and each sheet's
 * visibility. External links are never followed (the library keeps them as
 * opaque parts). Any refusal or failure is a reason, and the viewer shows the
 * host's download card instead.
 */
import { fromArrayBuffer, loadWorkbook, type LoadOptions } from '@office-kit/xlsx/io';
import type { Workbook } from '@office-kit/xlsx/workbook';
import type { Worksheet } from '@office-kit/xlsx/worksheet';
import { getFormulaText, type Cell } from '@office-kit/xlsx/cell';
import { builtinFormatId, getCellAlignment, getCellBorder, getCellDisplayText, getCellFill, getCellFont, getCellNumberFormat, isDateFormat, resolveIndexedColor } from '@office-kit/xlsx/styles';
import { iterCells, getMergedCells, listHyperlinks } from '@office-kit/xlsx/worksheet';
import { OpenXmlDecompressionBombError, OpenXmlUnsupportedFormatError } from '@office-kit/xlsx/utils';
import { cutSheetText, rangeBounds, SHEET_FORMULA_MAX } from '@plannotator/core/sheet-anchor';
import { sniffSpreadsheet, type SpreadsheetRefusal } from '@plannotator/core/spreadsheet-file';
import {
  borderSideCss,
  columnWidthToPx,
  DEFAULT_THEME_COLORS,
  defaultColumnPx,
  formatSectionColor,
  localeDateText,
  plainDateText,
  parseThemeColors,
  pointsToPx,
  resolveSheetColor,
  type SheetColorRef,
  type ThemeColors,
} from './sheetStyle';
import { packCells, type SheetCells } from './sheetCells';

/** One cell that shows something. Rows and columns are 1-based. */
export interface SheetCell {
  readonly r: number;
  readonly c: number;
  /** What Excel would print in the cell (its value through its number format). */
  readonly text: string;
  /** `text` in no language, for a date shown in the reader's: what a comment stores and quotes. */
  readonly plain?: string;
  /** The cell's formula, with its leading `=`, when it has one. */
  readonly formula?: string;
  /**
   * A formula the file saved no result for (`<f>D6*E6</f><v/>`, as openpyxl and some other generators write): `text`
   * is empty, and the viewer shows the formula itself, marked. Nothing calculates it.
   */
  readonly noResult?: true;
  /** A hyperlink's target, as text only: never a link. */
  readonly link?: string;
  /** The cell's look: an index into the workbook model's `styles` (absent: the workbook's default font, no fill or border). */
  readonly s?: number;
  /** What the shown value is, for Excel's default alignment: a number or date (right), a boolean or an error (centre); absent: text (left). */
  readonly kind?: 'n' | 'b' | 'e';
  /** The number format's section colour for this value (`[Red]`), over the font's. */
  readonly color?: string;
}

/** A merged range, 1-based and inclusive: its value is in the top-left cell. */
export interface SheetMerge {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export type SheetVisibility = 'visible' | 'hidden' | 'veryHidden';

/** A cell's look, resolved to CSS-ready values (colours `#RRGGBB`, sizes in pixels, borders as CSS `border` values). */
export interface SheetStyle {
  readonly font?: {
    readonly family?: string;
    readonly sizePx?: number;
    readonly bold?: true;
    readonly italic?: true;
    readonly underline?: 'single' | 'double';
    readonly strike?: true;
    readonly color?: string;
  };
  /** The background (a solid fill's colour; a pattern's foreground; a gradient's first stop). */
  readonly fill?: string;
  readonly border?: { readonly top?: string; readonly right?: string; readonly bottom?: string; readonly left?: string };
  readonly align?: {
    readonly h?: 'left' | 'center' | 'right' | 'fill' | 'justify' | 'centerContinuous' | 'distributed';
    readonly v?: 'top' | 'center' | 'bottom' | 'justify' | 'distributed';
    readonly wrap?: true;
    /** Indent levels (Excel's, about three spaces each). */
    readonly indent?: number;
    /** Degrees counter-clockwise (−90 to 90), or 255 for stacked vertical text. */
    readonly rotation?: number;
    readonly shrink?: true;
  };
}

/**
 * A sheet's geometry, in pixels: the default column width and row height, the columns and rows that differ (`[index,
 * px]`, 0 for hidden), frozen rows and columns, and whether gridlines show.
 */
export interface SheetLayout {
  readonly colPx: number;
  readonly rowPx: number;
  readonly colSizes: readonly (readonly [number, number])[];
  readonly rowSizes: readonly (readonly [number, number])[];
  readonly freezeRows: number;
  readonly freezeCols: number;
  readonly gridLines: boolean;
}

export interface SheetData {
  readonly name: string;
  readonly state: SheetVisibility;
  /** The last row and column holding a shown cell or a merge (0 for an empty sheet). */
  readonly rows: number;
  readonly cols: number;
  readonly cells: SheetCells;
  readonly merges: readonly SheetMerge[];
  readonly layout: SheetLayout;
}

export interface SheetWorkbookModel {
  /** The worksheets in tab order (chartsheets are left out). */
  readonly sheets: readonly SheetData[];
  /** The sheet Excel opens on, as an index into `sheets`. */
  readonly active: number;
  /** The file carries a VBA project (an `.xlsm`'s macros). It is never run, nor read. */
  readonly macros: boolean;
  /** The looks cells point at (`SheetCell.s`). */
  readonly styles: readonly SheetStyle[];
  /** The workbook's default font: what a cell without a look is written in. */
  readonly base: { readonly family: string; readonly sizePx: number; readonly color: string };
}

/** How the reader reads: the locale the built-in locale date formats (14, 22) are shown in, as Excel follows the system. */
export interface SheetReadOptions {
  readonly locale?: string;
}

/** Why a file is offered as a download instead of shown. */
export type SheetFallbackReason =
  | SpreadsheetRefusal
  /** Unpacks to more than the reader's memory limits (a zip bomb, or a workbook too big to read here). */
  | 'too-big'
  /** Not readable as a workbook. */
  | 'unreadable'
  /** The reader took longer than its time limit. */
  | 'timeout'
  /** No host registered a reader. */
  | 'no-reader';

export type SheetParseResult =
  | { readonly ok: true; readonly model: SheetWorkbookModel }
  | { readonly ok: false; readonly reason: SheetFallbackReason };

/** How much a workbook may unpack to while it is read: the stop that keeps the worker's memory bounded. */
export interface SheetLimits {
  readonly maxEntryUncompressedBytes: number;
  readonly maxTotalUncompressedBytes: number;
}

export const SHEET_LIMITS: SheetLimits = {
  maxEntryUncompressedBytes: 128 * 1024 * 1024,
  maxTotalUncompressedBytes: 128 * 1024 * 1024,
};

/**
 * The library also refuses a part that unpacks to more than a ratio of its packed size, and needs that ratio to be a
 * finite number. A ratio is no memory stop (a sparse sheet's XML can pack several hundred to one), so it is set where
 * it never binds before the byte limits do: the library skips parts packed under 64 bytes, and nothing past the total
 * limit is read.
 */
const ratioNeverBinding = (limits: SheetLimits) => Math.ceil(Math.max(limits.maxEntryUncompressedBytes, limits.maxTotalUncompressedBytes) / 64) + 1;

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

/** A font's CSS family list: the file's font first, then near metric equivalents, then the generic family. */
function fontFamily(name: string | undefined, family: number | undefined): string {
  const generic = family === 1 ? 'serif' : family === 3 ? 'monospace' : 'sans-serif';
  const safe = (name ?? '').replace(/["\\<>]/gu, '').trim().slice(0, 64);
  const near = /^calibri$/iu.test(safe) ? ', Carlito' : /^cambria$/iu.test(safe) ? ', Caladea' : /^arial$/iu.test(safe) ? ', Liberation Sans, Arimo' : '';
  return safe === '' ? generic : `"${safe}"${near}, ${generic}`;
}

const indexedHex = (index: number): string | undefined => resolveIndexedColor(index);

/** One cell's look, from the file's font, fill, border and alignment, or null when it has nothing beyond the default. */
function styleOf(workbook: Workbook, cell: Cell, theme: ThemeColors, base: SheetWorkbookModel['base']): SheetStyle | null {
  const color = (ref: unknown) => resolveSheetColor(ref as SheetColorRef | undefined, theme, indexedHex);
  const style: { -readonly [K in keyof SheetStyle]: SheetStyle[K] } = {};
  const f = getCellFont(workbook, cell);
  const font: { -readonly [K in keyof NonNullable<SheetStyle['font']>]: NonNullable<SheetStyle['font']>[K] } = {};
  const family = fontFamily(f.name, f.family);
  if (f.name && family !== base.family) font.family = family;
  if (typeof f.size === 'number' && f.size > 0 && pointsToPx(f.size) !== base.sizePx) font.sizePx = pointsToPx(Math.min(f.size, 409));
  if (f.bold) font.bold = true;
  if (f.italic) font.italic = true;
  if (f.strike) font.strike = true;
  if (f.underline === 'double' || f.underline === 'doubleAccounting') font.underline = 'double';
  else if (f.underline !== undefined && f.underline !== 'none') font.underline = 'single';
  const fontColor = color(f.color);
  if (fontColor !== undefined && fontColor !== base.color) font.color = fontColor;
  if (Object.keys(font).length > 0) style.font = font;

  const fill = getCellFill(workbook, cell) as { kind?: string; patternType?: string; fgColor?: unknown; bgColor?: unknown; stops?: ReadonlyArray<{ color: unknown }> };
  if (fill.kind === 'pattern' && fill.patternType !== undefined && fill.patternType !== 'none') {
    const bg = color(fill.patternType === 'solid' ? fill.fgColor : (fill.fgColor ?? fill.bgColor));
    if (bg !== undefined) style.fill = bg;
  } else if (fill.kind === 'gradient' && fill.stops && fill.stops.length > 0) {
    const bg = color(fill.stops[0]!.color);
    if (bg !== undefined) style.fill = bg;
  }

  const b = getCellBorder(workbook, cell);
  const side = (s: { style?: string; color?: unknown } | undefined) => (s === undefined ? undefined : borderSideCss(s.style, color(s.color)));
  const border = { top: side(b.top), right: side(b.right), bottom: side(b.bottom), left: side(b.left) };
  if (border.top || border.right || border.bottom || border.left) {
    style.border = Object.fromEntries(Object.entries(border).filter(([, v]) => v !== undefined)) as SheetStyle['border'];
  }

  const a = getCellAlignment(workbook, cell);
  const align: { -readonly [K in keyof NonNullable<SheetStyle['align']>]: NonNullable<SheetStyle['align']>[K] } = {};
  if (a.horizontal !== undefined && a.horizontal !== 'general') align.h = a.horizontal as NonNullable<SheetStyle['align']>['h'];
  if (a.vertical !== undefined) align.v = a.vertical as NonNullable<SheetStyle['align']>['v'];
  if (a.wrapText) align.wrap = true;
  if (a.shrinkToFit) align.shrink = true;
  if (typeof a.indent === 'number' && a.indent > 0) align.indent = Math.min(a.indent, 15);
  if (typeof a.textRotation === 'number' && a.textRotation !== 0) {
    align.rotation = a.textRotation === 255 ? 255 : a.textRotation > 90 ? -(a.textRotation - 90) : a.textRotation;
  }
  if (Object.keys(align).length > 0) style.align = align;
  return Object.keys(style).length > 0 ? style : null;
}

/** The kind of value a cell shows, for Excel's default alignment. */
function valueKind(value: unknown): SheetCell['kind'] {
  const shown = value !== null && typeof value === 'object' && (value as { kind?: unknown }).kind === 'formula' ? (value as { cachedValue?: unknown; cachedValueType?: unknown }) : null;
  const v = shown ? shown.cachedValue : value;
  if (shown?.cachedValueType === 'error') return 'e';
  if (typeof v === 'number' || v instanceof Date || (v !== null && typeof v === 'object' && (v as { kind?: unknown }).kind === 'duration')) return 'n';
  if (typeof v === 'boolean') return 'b';
  if (v !== null && typeof v === 'object' && (v as { kind?: unknown }).kind === 'error') return 'e';
  return undefined;
}

/** The value a number format's section is picked by: a number, text, or a boolean. */
function plainValue(value: unknown): number | string | boolean | null {
  const v = value !== null && typeof value === 'object' && (value as { kind?: unknown }).kind === 'formula' ? (value as { cachedValue?: unknown }).cachedValue : value;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  return null;
}

/** Each entry of a dimension map (the library keeps them as a Map, or a plain object keyed by index). */
function dimensions<T>(dims: unknown): T[] {
  if (dims instanceof Map) return [...dims.values()] as T[];
  if (dims !== null && typeof dims === 'object') return Object.values(dims) as T[];
  return [];
}

/** The most columns or rows a dimension range is spread over (a style on "every column" is one range). */
const DIMENSION_SPAN_MAX = 16_384;

/**
 * The height Excel's autofit gives a row whose largest font is `sizePx` (one line): about 1.3 times the font in
 * points plus 0.7 pt (11 pt Calibri gives the default 15 pt, 20 px).
 */
export function autofitRowPx(sizePx: number): number {
  return Math.round((sizePx * 0.75 * 1.3 + 0.7) * (4 / 3));
}

/**
 * A sheet's geometry from its column and row dimensions, its default sizes and its first view. A row with no stored
 * height grows to fit its largest font (`fontPx`, row → px), as Excel's autofit does; a stored height is kept.
 */
function layoutOf(ws: Worksheet, rows: number, cols: number, fontPx: ReadonlyMap<number, number> = new Map()): SheetLayout {
  const sheet = ws as unknown as {
    defaultColumnWidth?: number;
    baseColWidth?: number;
    defaultRowHeight?: number;
    columnDimensions?: unknown;
    rowDimensions?: unknown;
    views?: ReadonlyArray<{ showGridLines?: boolean; pane?: { state?: string; xSplit?: number; ySplit?: number } }>;
  };
  const colPx = defaultColumnPx(sheet.defaultColumnWidth, sheet.baseColWidth);
  const rowPx = typeof sheet.defaultRowHeight === 'number' && sheet.defaultRowHeight > 0 ? pointsToPx(sheet.defaultRowHeight) : 20;
  const colSizes = new Map<number, number>();
  const lastCol = Math.min(Math.max(cols, 1) + 64, DIMENSION_SPAN_MAX);
  for (const dim of dimensions<{ min?: number; max?: number; width?: number; hidden?: boolean }>(sheet.columnDimensions)) {
    const min = Math.max(1, dim.min ?? 1);
    const max = Math.min(dim.max ?? min, lastCol);
    const px = dim.hidden ? 0 : typeof dim.width === 'number' ? columnWidthToPx(dim.width) : colPx;
    if (px === colPx) continue;
    for (let c = min; c <= max; c += 1) colSizes.set(c, px);
  }
  const rowSizes = new Map<number, number>();
  for (const [r, sizePx] of fontPx) {
    const px = autofitRowPx(sizePx);
    if (px > rowPx) rowSizes.set(r, px);
  }
  const rowEntries = sheet.rowDimensions instanceof Map ? [...sheet.rowDimensions.entries()] : sheet.rowDimensions && typeof sheet.rowDimensions === 'object' ? Object.entries(sheet.rowDimensions) : [];
  for (const [key, dim] of rowEntries as Array<[string | number, { height?: number; hidden?: boolean; index?: number; r?: number }]>) {
    const r = Number(dim.index ?? dim.r ?? key);
    if (!Number.isInteger(r) || r < 1 || r > Math.max(rows, 1) + 64) continue;
    if (!dim.hidden && typeof dim.height !== 'number') continue;
    const px = dim.hidden ? 0 : pointsToPx(dim.height!);
    if (px !== rowPx) rowSizes.set(r, px);
    else rowSizes.delete(r);
  }
  const view = sheet.views?.[0];
  const frozen = view?.pane && (view.pane.state === 'frozen' || view.pane.state === 'frozenSplit');
  return {
    colPx,
    rowPx,
    colSizes: [...colSizes.entries()].sort((a, b) => a[0] - b[0]),
    rowSizes: [...rowSizes.entries()].sort((a, b) => a[0] - b[0]),
    freezeRows: frozen ? Math.max(0, Math.min(Math.trunc(view!.pane!.ySplit ?? 0), 200)) : 0,
    freezeCols: frozen ? Math.max(0, Math.min(Math.trunc(view!.pane!.xSplit ?? 0), 50)) : 0,
    gridLines: view?.showGridLines !== false,
  };
}

/** Read a spreadsheet file into plain data, or the reason it is not shown. Never throws. */
export async function parseSheetWorkbook(input: ArrayBuffer | Uint8Array, limits: SheetLimits = SHEET_LIMITS, read: SheetReadOptions = {}): Promise<SheetParseResult> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const sniff = sniffSpreadsheet(bytes);
  if ('reason' in sniff) return { ok: false, reason: sniff.reason };
  const options: LoadOptions = {
    decompressionLimits: {
      maxEntryUncompressedBytes: limits.maxEntryUncompressedBytes,
      maxTotalUncompressedBytes: limits.maxTotalUncompressedBytes,
      maxCompressionRatio: ratioNeverBinding(limits),
    },
  };
  const locale = read.locale ?? (typeof navigator !== 'undefined' ? navigator.language : undefined);
  try {
    const workbook = await loadWorkbook(fromArrayBuffer(bytes), options);
    const themeXml = (workbook as unknown as { themeXml?: Uint8Array }).themeXml;
    const theme = (themeXml ? parseThemeColors(new TextDecoder().decode(themeXml.subarray(0, 512 * 1024))) : null) ?? DEFAULT_THEME_COLORS;
    const date1904 = (workbook as unknown as { date1904?: boolean }).date1904 === true;
    const defaultFont = getCellFont(workbook, { row: 1, col: 1, value: null, styleId: 0 } as Cell);
    const base: SheetWorkbookModel['base'] = {
      family: fontFamily(defaultFont.name ?? 'Calibri', defaultFont.family ?? 2),
      sizePx: pointsToPx(typeof defaultFont.size === 'number' && defaultFont.size > 0 ? Math.min(defaultFont.size, 409) : 11),
      color: resolveSheetColor(defaultFont.color as SheetColorRef | undefined, theme, indexedHex) ?? '#000000',
    };
    const styles: SheetStyle[] = [];
    const styleIndex = new Map<string, number>();
    // One look per cell format (`styleId`), resolved once.
    const byStyleId = new Map<number, number | null>();
    const lookOf = (cell: Cell): number | null => {
      const cached = byStyleId.get(cell.styleId);
      if (cached !== undefined) return cached;
      const style = cell.styleId === 0 ? null : styleOf(workbook, cell, theme, base);
      let index: number | null = null;
      if (style !== null) {
        const key = JSON.stringify(style);
        index = styleIndex.get(key) ?? styles.length;
        if (index === styles.length) {
          styles.push(style);
          styleIndex.set(key, index);
        }
      }
      byStyleId.set(cell.styleId, index);
      return index;
    };
    const sheets: SheetData[] = [];
    let active = 0;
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
      // Each row's largest font on a one-line text, for the rows with no stored height.
      const fontPx = new Map<number, number>();
      let rows = 0;
      let cols = 0;
      for (const cell of iterCells(ws)) {
        let text = displayText(workbook, cell);
        const formula = getFormulaText(cell);
        const s = lookOf(cell);
        const look = s === null ? null : styles[s]!;
        // A cell with nothing to show still draws when it has a fill or a border (a coloured header band).
        if (text === '' && formula === undefined && (look === null || (look.fill === undefined && look.border === undefined))) continue;
        const link = links.get(`${cell.row}:${cell.col}`);
        const noResult = formula !== undefined && text === '' && lacksResult(cell);
        const value = plainValue(cell.value);
        let color: string | undefined;
        let plain: string | null = null;
        if (value !== null && text !== '') {
          const code = getCellNumberFormat(workbook, cell);
          color = formatSectionColor(code, value, indexedHex);
          // The built-in locale date formats follow the reader's locale, as Excel follows the system's.
          if (typeof value === 'number' && isDateFormat(code)) {
            text = localeDateText(value, builtinFormatId(code), date1904, locale) ?? text;
            plain = plainDateText(value, builtinFormatId(code), date1904);
          }
        }
        const kind = text === '' ? undefined : valueKind(cell.value);
        cells.push({
          r: cell.row,
          c: cell.col,
          text,
          ...(plain !== null ? { plain } : {}),
          ...(formula !== undefined ? { formula: cutSheetText(`=${formula}`, SHEET_FORMULA_MAX) } : {}),
          ...(link !== undefined ? { link } : {}),
          ...(noResult ? { noResult: true as const } : {}),
          ...(s !== null ? { s } : {}),
          ...(kind !== undefined ? { kind } : {}),
          ...(color !== undefined ? { color } : {}),
        });
        const sizePx = look?.font?.sizePx;
        if (sizePx !== undefined && text !== '' && !look?.align?.wrap && sizePx > (fontPx.get(cell.row) ?? 0)) fontPx.set(cell.row, sizePx);
        if (cell.row > rows) rows = cell.row;
        if (cell.col > cols) cols = cell.col;
      }
      const merges: SheetMerge[] = getMergedCells(ws).map((m) => ({ top: m.minRow, left: m.minCol, bottom: m.maxRow, right: m.maxCol }));
      for (const m of merges) {
        if (m.bottom > rows) rows = m.bottom;
        if (m.right > cols) cols = m.right;
      }
      // A merged cell does not grow its row (Excel's autofit leaves merges out).
      for (const m of merges) if (m.bottom > m.top) for (let r = m.top; r <= m.bottom; r += 1) fontPx.delete(r);
      const layout = layoutOf(ws, rows, cols, fontPx);
      rows = Math.max(rows, layout.freezeRows);
      cols = Math.max(cols, layout.freezeCols);
      sheets.push({ name: ws.title, state: ref.state, rows, cols, cells: packCells(cells), merges, layout });
    });
    if (sheets.length === 0) return { ok: false, reason: 'unreadable' };
    return { ok: true, model: { sheets, active, macros: sniff.macros, styles, base } };
  } catch (error) {
    if (error instanceof OpenXmlDecompressionBombError) return { ok: false, reason: 'too-big' };
    if (error instanceof OpenXmlUnsupportedFormatError) return { ok: false, reason: 'encrypted' };
    return { ok: false, reason: 'unreadable' };
  }
}
