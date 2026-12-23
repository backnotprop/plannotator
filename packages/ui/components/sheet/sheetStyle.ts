/**
 * How a spreadsheet looks, as Excel draws it, in plain functions with no reader behind them: the workbook theme's
 * colours and Excel's tint rule, a number format's section colour (`[Red]`, `[Color10]`), column widths and row
 * heights in pixels, Excel's border styles as CSS, and the dates whose built-in format follows the system locale.
 * `sheetModel.ts` (the only module that reads the file) calls these to build the grid's plain style model; the grid
 * itself only reads that model. Conditional formatting is not evaluated.
 */

/** The theme's colours in Excel's theme index order: 0 lt1, 1 dk1, 2 lt2, 3 dk2, 4–9 accent1–6, 10 hlink, 11 folHlink. */
export type ThemeColors = readonly string[];

/** The Office theme (2013 and later): what a workbook without a theme part is drawn with. */
export const DEFAULT_THEME_COLORS: ThemeColors = [
  'FFFFFF', // lt1 (window)
  '000000', // dk1 (windowText)
  'E7E6E6', // lt2
  '44546A', // dk2
  '4472C4', // accent1
  'ED7D31', // accent2
  'A5A5A5', // accent3
  'FFC000', // accent4
  '5B9BD5', // accent5
  '70AD47', // accent6
  '0563C1', // hlink
  '954F72', // folHlink
];

/** The scheme's slots in the file's order, and where each goes in Excel's index (lt and dk swap). */
const SCHEME_SLOTS: ReadonlyArray<readonly [name: string, index: number]> = [
  ['dk1', 1],
  ['lt1', 0],
  ['dk2', 3],
  ['lt2', 2],
  ['accent1', 4],
  ['accent2', 5],
  ['accent3', 6],
  ['accent4', 7],
  ['accent5', 8],
  ['accent6', 9],
  ['hlink', 10],
  ['folHlink', 11],
];

const HEX6 = /^[0-9A-Fa-f]{6}$/u;

/**
 * The colours of a theme part (`xl/theme/theme1.xml`): its `clrScheme`, each slot an `srgbClr val` or a `sysClr`'s
 * `lastClr`. A slot the part does not name keeps the Office theme's colour; no scheme at all gives null.
 */
export function parseThemeColors(xml: string): ThemeColors | null {
  const scheme = /<(?:\w+:)?clrScheme\b[^>]*>([\s\S]*?)<\/(?:\w+:)?clrScheme>/u.exec(xml);
  if (scheme === null) return null;
  const out = [...DEFAULT_THEME_COLORS];
  for (const [name, index] of SCHEME_SLOTS) {
    const slot = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'u').exec(scheme[1]!);
    if (slot === null) continue;
    const rgb = /<(?:\w+:)?srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/u.exec(slot[1]!)?.[1] ?? /<(?:\w+:)?sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/u.exec(slot[1]!)?.[1];
    if (rgb !== undefined) out[index] = rgb.toUpperCase();
  }
  return out;
}

/**
 * A colour with Excel's tint (ECMA-376 §18.8.19, MS-OI29500): in HSL, a negative tint darkens the luminance to
 * L·(1+tint), a positive one lightens it to L·(1−tint) + tint. Within 2/255 per channel of Excel's own swatches
 * (Excel's internal rounding is not documented).
 */
export function applyTint(hex: string, tint: number): string {
  if (!tint || !HEX6.test(hex)) return hex.toUpperCase();
  const [h, s, l] = rgbToHsl(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16));
  const lum = Math.min(1, Math.max(0, tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint));
  return hslToRgb(h, s, lum)
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function rgbToHsl(r255: number, g255: number, b255: number): [number, number, number] {
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hueToRgb(p: number, q: number, hue: number): number {
  let h = hue;
  if (h < 0) h += 1;
  if (h > 1) h -= 1;
  if (h < 1 / 6) return p + (q - p) * 6 * h;
  if (h < 1 / 2) return q;
  if (h < 2 / 3) return p + (q - p) * (2 / 3 - h) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueToRgb(p, q, h + 1 / 3), hueToRgb(p, q, h), hueToRgb(p, q, h - 1 / 3)].map((v) => Math.round(v * 255)) as [number, number, number];
}

/** A colour as the file stores it (`rgb` ARGB hex, a theme index with a tint, an indexed palette entry, or `auto`). */
export interface SheetColorRef {
  readonly rgb?: string;
  readonly theme?: number;
  readonly tint?: number;
  readonly indexed?: number;
  readonly auto?: boolean;
}

/** `#RRGGBB` for a stored colour, or undefined for `auto` and anything unresolved (the caller's default applies). */
export function resolveSheetColor(color: SheetColorRef | undefined, theme: ThemeColors, indexed: (index: number) => string | undefined): string | undefined {
  if (color == null || color.auto) return undefined;
  let hex: string | undefined;
  if (typeof color.rgb === 'string') {
    const rgb = color.rgb.replace(/^#/u, '');
    hex = rgb.length === 8 ? rgb.slice(2) : rgb;
  } else if (typeof color.theme === 'number') {
    hex = theme[color.theme];
  } else if (typeof color.indexed === 'number') {
    // 64 and 65 are the system foreground and background: black text, white paper.
    hex = color.indexed === 64 ? '000000' : color.indexed === 65 ? 'FFFFFF' : indexed(color.indexed)?.replace(/^#/u, '').slice(-6);
  }
  if (hex === undefined || !HEX6.test(hex)) return undefined;
  return `#${applyTint(hex, typeof color.tint === 'number' ? color.tint : 0)}`;
}

/** The eight colour names a number format can carry (`[Red]`), as Excel prints them. */
const NAMED_COLORS: Readonly<Record<string, string>> = {
  black: '#000000',
  blue: '#0000FF',
  cyan: '#00FFFF',
  green: '#00FF00',
  magenta: '#FF00FF',
  red: '#FF0000',
  white: '#FFFFFF',
  yellow: '#FFFF00',
};

interface FormatSection {
  readonly text: string;
  readonly color?: string;
  readonly colorIndex?: number;
  readonly condition?: { readonly op: string; readonly operand: number };
}

/** A format code's `;`-separated sections, each with its colour and condition (quotes, escapes and brackets respected). */
export function formatSections(code: string): FormatSection[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i]!;
    if (ch === '"') {
      const end = code.indexOf('"', i + 1);
      const stop = end === -1 ? code.length : end;
      current += code.slice(i, stop + 1);
      i = stop;
    } else if (ch === '\\' && i + 1 < code.length) {
      current += code.slice(i, i + 2);
      i += 1;
    } else if (ch === '[') {
      const end = code.indexOf(']', i + 1);
      const stop = end === -1 ? code.length : end;
      current += code.slice(i, stop + 1);
      i = stop;
    } else if (ch === ';') {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  return parts.map((text) => {
    let color: string | undefined;
    let colorIndex: number | undefined;
    let condition: FormatSection['condition'];
    for (const [, inner] of text.matchAll(/\[([^\]]*)\]/gu)) {
      const word = inner!.trim().toLowerCase();
      const indexMatch = /^color\s*(\d{1,2})$/u.exec(word);
      const cond = /^(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)$/u.exec(word);
      if (NAMED_COLORS[word] !== undefined) color = NAMED_COLORS[word];
      else if (indexMatch !== null) colorIndex = Number(indexMatch[1]);
      else if (cond !== null) condition = { op: cond[1]!, operand: Number(cond[2]) };
    }
    return { text, ...(color ? { color } : {}), ...(colorIndex !== undefined ? { colorIndex } : {}), ...(condition ? { condition } : {}) };
  });
}

function meets(value: number, condition: { op: string; operand: number }): boolean {
  switch (condition.op) {
    case '<':
      return value < condition.operand;
    case '<=':
      return value <= condition.operand;
    case '>':
      return value > condition.operand;
    case '>=':
      return value >= condition.operand;
    case '=':
      return value === condition.operand;
    default:
      return value !== condition.operand;
  }
}

/**
 * Which section of a format code a value is printed with, as Excel picks it: for a number, positive;negative;zero
 * (two sections: the first for zero and up), or the first section whose `[<0]`-style condition holds; for text, the
 * fourth section, or a lone section that prints text (`@`). Null: the value is printed with no section's colour.
 */
export function pickFormatSection(code: string, value: number | string | boolean): FormatSection | null {
  const sections = formatSections(code);
  if (typeof value === 'boolean') return null;
  if (typeof value === 'string') {
    if (sections.length >= 4) return sections[3]!;
    if (sections.length === 1 && sections[0]!.text.includes('@')) return sections[0]!;
    return null;
  }
  const numeric = sections.slice(0, 3);
  if (numeric.some((s) => s.condition !== undefined)) {
    for (let i = 0; i < numeric.length; i += 1) {
      const s = numeric[i]!;
      if (s.condition === undefined) return s;
      if (meets(value, s.condition)) return s;
    }
    return null;
  }
  if (numeric.length === 1 || value > 0) return numeric[0]!;
  if (value < 0) return numeric[1]!;
  return numeric.length >= 3 ? numeric[2]! : numeric[0]!;
}

/** The colour a format code gives a value (`[Red]`, `[Color10]` through the indexed palette), or undefined. */
export function formatSectionColor(code: string, value: number | string | boolean, indexed: (index: number) => string | undefined): string | undefined {
  if (!code.includes('[')) return undefined;
  const section = pickFormatSection(code, value);
  if (section === null) return undefined;
  if (section.color !== undefined) return section.color;
  if (section.colorIndex !== undefined && section.colorIndex >= 1 && section.colorIndex <= 56) {
    // `[Color1]` is the palette's ninth entry: indices 0–7 repeat the eight named colours.
    const hex = indexed(section.colorIndex + 7)?.replace(/^#/u, '').slice(-6);
    return hex && HEX6.test(hex) ? `#${hex.toUpperCase()}` : undefined;
  }
  return undefined;
}

/** The widest digit of Calibri 11, Excel's default font, in pixels: the unit column widths are counted in. */
export const MAX_DIGIT_WIDTH = 7;

/** A stored column width (character units, padding included) in pixels: Excel's own rounding. */
export function columnWidthToPx(width: number, mdw: number = MAX_DIGIT_WIDTH): number {
  if (!(width > 0)) return 0;
  return Math.trunc(((256 * width + Math.trunc(128 / mdw)) / 256) * mdw);
}

/** A sheet's default column width in pixels: its `defaultColWidth`, else `baseColWidth` digits plus padding, on Excel's 8-pixel step. */
export function defaultColumnPx(defaultColWidth: number | undefined, baseColWidth: number | undefined, mdw: number = MAX_DIGIT_WIDTH): number {
  if (typeof defaultColWidth === 'number' && defaultColWidth > 0) return columnWidthToPx(defaultColWidth, mdw);
  const base = typeof baseColWidth === 'number' && baseColWidth > 0 ? baseColWidth : 8;
  return Math.ceil((base * mdw + 5) / 8) * 8;
}

/** Points (row heights, font sizes) in CSS pixels. */
export function pointsToPx(points: number): number {
  return Math.round((points * 4) / 3);
}

/** Excel's border styles as CSS: width and line. */
const BORDER_CSS: Readonly<Record<string, readonly [width: number, line: string]>> = {
  thin: [1, 'solid'],
  medium: [2, 'solid'],
  thick: [3, 'solid'],
  hair: [1, 'dotted'],
  dotted: [1, 'dotted'],
  dashed: [1, 'dashed'],
  dashDot: [1, 'dashed'],
  dashDotDot: [1, 'dashed'],
  double: [3, 'double'],
  mediumDashed: [2, 'dashed'],
  mediumDashDot: [2, 'dashed'],
  mediumDashDotDot: [2, 'dashed'],
  slantDashDot: [2, 'dashed'],
};

/** One side of a cell's border as a CSS `border` value (`2px dashed #FF0000`), or undefined for none. */
export function borderSideCss(style: string | undefined, color: string | undefined): string | undefined {
  if (style === undefined || style === 'none') return undefined;
  const [width, line] = BORDER_CSS[style] ?? [1, 'solid'];
  return `${width}px ${line} ${color ?? '#000000'}`;
}

/** The built-in formats whose display follows the system's locale, as in Excel: 14 short date, 22 short date and time. */
export const LOCALE_DATE_FORMATS: ReadonlySet<number> = new Set([14, 22]);

/** An Excel date serial (1900 or 1904 system) as a UTC timestamp, or null outside Excel's calendar. */
export function serialToUtcMs(serial: number, date1904: boolean): number | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_466) return null;
  // The 1900 system counts a 29 February 1900 that never was: serials before it are one day early.
  const days = date1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  return Math.round((days - 25_569) * 86_400_000);
}

/** A built-in locale date format (14, 22) as every reader's computer writes it: `2025-12-09`, `2025-12-09 13:30`. */
export function plainDateText(serial: number, numFmtId: number | undefined, date1904: boolean): string | null {
  if (numFmtId === undefined || !LOCALE_DATE_FORMATS.has(numFmtId)) return null;
  const ms = serialToUtcMs(serial, date1904);
  return ms === null ? null : new Date(ms).toISOString().slice(0, numFmtId === 22 ? 16 : 10).replace('T', ' ');
}

/** A built-in locale date format (14, 22) in the reader's locale, as Excel follows the system; null for any other. */
export function localeDateText(serial: number, numFmtId: number | undefined, date1904: boolean, locale: string | undefined): string | null {
  if (numFmtId === undefined || !LOCALE_DATE_FORMATS.has(numFmtId)) return null;
  const ms = serialToUtcMs(serial, date1904);
  if (ms === null) return null;
  const options: Intl.DateTimeFormatOptions = { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' };
  if (numFmtId === 22) Object.assign(options, { hour: 'numeric', minute: '2-digit' });
  try {
    return new Intl.DateTimeFormat(locale, options).format(new Date(ms));
  } catch {
    return new Intl.DateTimeFormat('en-US', options).format(new Date(ms));
  }
}
