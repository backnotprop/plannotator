/**
 * The look's plain rules, against values Excel itself shows. What regresses if these fail: a theme colour or its tint
 * comes out another colour than Excel's swatch; a `[Red]` or `[Color10]` number format colours the wrong section
 * (or none); a column width or row height is not Excel's pixel size; a border style draws as another line; a built-in
 * short date ignores the reader's locale or is off by Excel's 1900 leap-year quirk.
 */
import { describe, expect, test } from 'bun:test';
import {
  applyTint,
  borderSideCss,
  columnWidthToPx,
  DEFAULT_THEME_COLORS,
  defaultColumnPx,
  formatSectionColor,
  localeDateText,
  parseThemeColors,
  pickFormatSection,
  pointsToPx,
  resolveSheetColor,
  serialToUtcMs,
} from './sheetStyle';
import { TEST_THEME_XML } from '../../test-setup/sheetWorkbook';

const channels = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16));
/** Within `tolerance` per channel of Excel's swatch (Excel's internal rounding is not documented). */
function near(got: string, want: string, tolerance = 2) {
  const a = channels(got);
  const b = channels(want);
  for (let i = 0; i < 3; i += 1) expect(Math.abs(a[i]! - b[i]!)).toBeLessThanOrEqual(tolerance);
}

describe('theme colours and tint', () => {
  test("a theme part's scheme is read in Excel's index order (lt1, dk1, lt2, dk2, accents, links)", () => {
    const theme = parseThemeColors(TEST_THEME_XML)!;
    expect(theme.slice(0, 5)).toEqual(['FFFFFF', '000000', 'E7E6E6', '44546A', '2E8B57']);
    expect(theme[10]).toBe('0563C1');
    expect(parseThemeColors('<a:theme/>')).toBeNull();
  });

  test("tints land on Excel's swatches (Office theme)", () => {
    const swatches: Array<[string, number, string]> = [
      ['4472C4', 0.7999, 'D9E1F2'],
      ['4472C4', 0.5999, 'B4C6E7'],
      ['4472C4', 0.3999, '8EA9DB'],
      ['4472C4', -0.2499, '305496'],
      ['4472C4', -0.4999, '203764'],
      ['ED7D31', 0.7999, 'FCE4D6'],
      ['ED7D31', -0.2499, 'C65911'],
      ['FFFFFF', -0.0499, 'F2F2F2'],
      ['FFFFFF', -0.1499, 'D9D9D9'],
      ['000000', 0.3499, '595959'],
      ['70AD47', 0.5999, 'C6E0B4'],
    ];
    for (const [hex, tint, excel] of swatches) near(applyTint(hex, tint), excel);
    expect(applyTint('FFFFFF', -0.4999)).toBe('808080');
    expect(applyTint('5B9BD5', 0)).toBe('5B9BD5');
  });

  test('a stored colour resolves: ARGB, theme with tint, indexed, the system colours, auto', () => {
    const indexed = (i: number) => (i === 10 ? '#FF0000' : undefined);
    expect(resolveSheetColor({ rgb: 'FF1F4E78' }, DEFAULT_THEME_COLORS, indexed)).toBe('#1F4E78');
    expect(resolveSheetColor({ theme: 1 }, DEFAULT_THEME_COLORS, indexed)).toBe('#000000');
    near(resolveSheetColor({ theme: 4, tint: 0.3999 }, DEFAULT_THEME_COLORS, indexed)!, '8EA9DB');
    expect(resolveSheetColor({ indexed: 10 }, DEFAULT_THEME_COLORS, indexed)).toBe('#FF0000');
    expect(resolveSheetColor({ indexed: 64 }, DEFAULT_THEME_COLORS, indexed)).toBe('#000000');
    expect(resolveSheetColor({ auto: true }, DEFAULT_THEME_COLORS, indexed)).toBeUndefined();
    expect(resolveSheetColor({ theme: 40 }, DEFAULT_THEME_COLORS, indexed)).toBeUndefined();
  });
});

describe('number format section colours', () => {
  const palette = (i: number) => (i === 17 ? '#008000' : i === 8 ? '#000000' : undefined);

  test('positive;negative;zero;text pick their section', () => {
    const code = '#,##0.00;[Red]-#,##0.00;[Blue]0;[Magenta]@';
    expect(formatSectionColor(code, 5, palette)).toBeUndefined();
    expect(formatSectionColor(code, -5, palette)).toBe('#FF0000');
    expect(formatSectionColor(code, 0, palette)).toBe('#0000FF');
    expect(formatSectionColor(code, 'text', palette)).toBe('#FF00FF');
    // Two sections: zero goes with the first.
    expect(formatSectionColor('[Green]0;[Red]0', 0, palette)).toBe('#00FF00');
    // One section: every number.
    expect(formatSectionColor('[Cyan]0.0', -3, palette)).toBe('#00FFFF');
  });

  test('conditions pick the first section that holds', () => {
    const code = '[Blue][>=100]0;[Red][<0]0;0';
    expect(formatSectionColor(code, 150, palette)).toBe('#0000FF');
    expect(formatSectionColor(code, -1, palette)).toBe('#FF0000');
    expect(formatSectionColor(code, 50, palette)).toBeUndefined();
    expect(pickFormatSection(code, 50)?.text).toBe('0');
  });

  test('[ColorN] is the indexed palette (Color1 is index 8); quoted and escaped text is not a colour', () => {
    expect(formatSectionColor('[Color10]0', 1, palette)).toBe('#008000');
    expect(formatSectionColor('[Color1]0', 1, palette)).toBe('#000000');
    expect(formatSectionColor('"[Red]"0;"a;b"0', -1, palette)).toBeUndefined();
    expect(formatSectionColor('0', 1, palette)).toBeUndefined();
  });
});

describe('sizes, borders and locale dates', () => {
  test("column widths and row heights are Excel's pixels", () => {
    // Stored widths include the padding: Excel's default 8.43 characters is stored as 9.140625.
    expect(columnWidthToPx(9.140625)).toBe(64);
    expect(columnWidthToPx(30)).toBe(210);
    expect(columnWidthToPx(0)).toBe(0);
    expect(defaultColumnPx(undefined, undefined)).toBe(64);
    expect(defaultColumnPx(undefined, 10)).toBe(80);
    expect(pointsToPx(15)).toBe(20);
    expect(pointsToPx(45)).toBe(60);
  });

  test('border styles map to CSS lines', () => {
    expect(borderSideCss('thin', undefined)).toBe('1px solid #000000');
    expect(borderSideCss('medium', '#FF0000')).toBe('2px solid #FF0000');
    expect(borderSideCss('thick', undefined)).toBe('3px solid #000000');
    expect(borderSideCss('double', undefined)).toBe('3px double #000000');
    expect(borderSideCss('dashed', undefined)).toBe('1px dashed #000000');
    expect(borderSideCss('hair', undefined)).toBe('1px dotted #000000');
    expect(borderSideCss('mediumDashDot', undefined)).toBe('2px dashed #000000');
    expect(borderSideCss('none', undefined)).toBeUndefined();
  });

  test('built-in formats 14 and 22 follow the locale; others are left alone', () => {
    expect(localeDateText(46000, 14, false, 'en-US')).toBe('12/9/2025');
    expect(localeDateText(46000, 14, false, 'de-DE')).toBe('9.12.2025');
    expect(localeDateText(46037.5625, 22, false, 'en-GB')).toBe('15/01/2026, 13:30');
    expect(localeDateText(46000, 165, false, 'en-US')).toBeNull();
    // The 1904 system counts from 1 January 1904.
    expect(localeDateText(0, 14, true, 'en-US')).toBe('1/1/1904');
    // Excel's 29 February 1900 that never was: serial 61 is 1 March, serial 59 is 28 February.
    expect(new Date(serialToUtcMs(61, false)!).toISOString().slice(0, 10)).toBe('1900-03-01');
    expect(new Date(serialToUtcMs(59, false)!).toISOString().slice(0, 10)).toBe('1900-02-28');
  });
});
