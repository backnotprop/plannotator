/**
 * The grid's geometry and cell CSS, from the reader's plain model (`sheetModel.ts`): no reader behind it.
 *
 * `SheetAxis` places rows or columns of differing sizes (hidden ones are 0 wide) and finds the one at a pixel offset
 * in log time, so a sheet of 500,000 rows with a few custom heights still draws only what is in view.
 * `cellCss` turns a cell's look into inline CSS, with Excel's defaults: numbers and dates right, text left, booleans
 * and errors centred, bottom-aligned, one line unless wrapped.
 */
import type { CSSProperties } from 'react';
import type { SheetCell, SheetStyle, SheetWorkbookModel } from './sheetModel';

export class SheetAxis {
  /** Indices with their own size, ascending, and the pixel offset each starts at. */
  private readonly at: number[] = [];
  private readonly px: number[] = [];
  private readonly startOf: number[] = [];
  readonly total: number;

  constructor(
    readonly count: number,
    readonly defaultPx: number,
    sizes: readonly (readonly [number, number])[],
  ) {
    let extra = 0;
    for (const [index, px] of sizes) {
      if (index < 1 || index > count) continue;
      this.at.push(index);
      this.px.push(px);
      this.startOf.push((index - 1) * defaultPx + extra);
      extra += px - defaultPx;
    }
    this.total = count * defaultPx + extra;
  }

  /** How many indices with their own size come before `index`. */
  private before(index: number): number {
    let lo = 0;
    let hi = this.at.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.at[mid]! < index) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  size(index: number): number {
    const k = this.before(index);
    return this.at[k] === index ? this.px[k]! : this.defaultPx;
  }

  /** Where `index` (1-based) starts, in pixels from the first. */
  start(index: number): number {
    const k = this.before(index);
    if (k === 0) return (index - 1) * this.defaultPx;
    const prev = k - 1;
    return this.startOf[prev]! + this.px[prev]! + (index - this.at[prev]! - 1) * this.defaultPx;
  }

  /** The index whose span holds `pos` (the last one for a position past the end; hidden ones are never hit). */
  indexAt(pos: number): number {
    if (pos <= 0) return 1;
    let lo = 1;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.start(mid) <= pos) lo = mid;
      else hi = mid - 1;
    }
    // A run of hidden indices starts where the next shown one does: step back to the one that is drawn.
    while (lo > 1 && this.size(lo) === 0) lo -= 1;
    return lo;
  }

  hidden(index: number): boolean {
    return this.size(index) === 0;
  }
}

/**
 * The tallest the grid's scrolled area is made. Past about 17.9 million px Firefox no longer sizes an element (Chromium
 * about 33.5 million): a sheet of a million 20 px rows is 21 million. A taller sheet scrolls through this height, its
 * scroll position scaled to the sheet, so every row is still drawn and reached.
 */
export const GRID_HEIGHT_MAX = 15_000_000;

/** How many px of the sheet one px of the scroller's scroll is: 1 unless the sheet is taller than `GRID_HEIGHT_MAX`. */
export function scrollScale(fullHeight: number, viewHeight: number): number {
  if (fullHeight <= GRID_HEIGHT_MAX) return 1;
  return (fullHeight - viewHeight) / Math.max(1, GRID_HEIGHT_MAX - viewHeight);
}

/** One indent level, in pixels (Excel's is about three spaces of the default font). */
export const INDENT_PX = 9;
/** The space between a cell's edge and its text. */
export const CELL_PAD_PX = 3;

/** The horizontal alignment a cell's text gets: its own, or Excel's default for the kind of value. */
export function cellAlign(cell: SheetCell | undefined, style: SheetStyle | undefined): 'left' | 'center' | 'right' | 'justify' {
  const h = style?.align?.h;
  if (h === 'center' || h === 'centerContinuous' || h === 'distributed') return 'center';
  if (h === 'right') return 'right';
  if (h === 'left' || h === 'fill') return 'left';
  if (h === 'justify') return 'justify';
  if (cell?.kind === 'n') return 'right';
  if (cell?.kind === 'b' || cell?.kind === 'e') return 'center';
  return 'left';
}

/** The cell box's CSS: its font, colour, fill, own borders and alignment (gridlines are the caller's). */
export function cellCss(cell: SheetCell | undefined, style: SheetStyle | undefined, base: SheetWorkbookModel['base']): CSSProperties {
  const font = style?.font;
  const align = style?.align;
  const h = cellAlign(cell, style);
  const v = align?.v ?? 'bottom';
  const decoration = [font?.underline ? 'underline' : '', font?.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  const css: CSSProperties = {
    fontFamily: font?.family ?? base.family,
    fontSize: font?.sizePx ?? base.sizePx,
    color: cell?.color ?? font?.color ?? base.color,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: v === 'top' ? 'flex-start' : v === 'center' || v === 'justify' || v === 'distributed' ? 'center' : 'flex-end',
    textAlign: h,
    paddingLeft: CELL_PAD_PX + (h === 'left' ? (align?.indent ?? 0) * INDENT_PX : 0),
    paddingRight: CELL_PAD_PX + (h === 'right' ? (align?.indent ?? 0) * INDENT_PX : 0),
    whiteSpace: align?.wrap ? 'pre-wrap' : 'pre',
    overflowWrap: align?.wrap ? 'anywhere' : undefined,
    lineHeight: 1.2,
  };
  if (font?.bold) css.fontWeight = 700;
  if (font?.italic) css.fontStyle = 'italic';
  if (decoration !== '') css.textDecoration = decoration;
  if (font?.underline === 'double') css.textDecorationStyle = 'double';
  if (style?.fill) css.backgroundColor = style.fill;
  const border = style?.border;
  if (border?.top) css.borderTop = border.top;
  if (border?.right) css.borderRight = border.right;
  if (border?.bottom) css.borderBottom = border.bottom;
  if (border?.left) css.borderLeft = border.left;
  return css;
}

/** A rotated or stacked text's CSS (on the text, not the box). */
export function textCss(style: SheetStyle | undefined, boxWidth: number, text: string, sizePx: number): CSSProperties | undefined {
  const rotation = style?.align?.rotation;
  if (rotation === 255) return { writingMode: 'vertical-rl', textOrientation: 'upright', alignSelf: 'center' };
  if (rotation !== undefined && rotation !== 0) return { display: 'inline-block', transform: `rotate(${-rotation}deg)`, transformOrigin: 'center', alignSelf: 'center' };
  if (style?.align?.shrink && !style.align.wrap && text !== '') {
    // Shrink to fit: an estimate of the text's width (half an em a character) against the box.
    const room = Math.max(1, boxWidth - 2 * CELL_PAD_PX);
    const wide = text.length * sizePx * 0.55;
    if (wide > room) return { fontSize: Math.max(6, Math.floor((sizePx * room) / wide)) };
  }
  return undefined;
}

let measurer: CanvasRenderingContext2D | null | undefined;

/** The text's width in pixels in the cell's font: measured on a canvas where there is one, else estimated. */
export function textWidthPx(text: string, css: CSSProperties): number {
  const size = typeof css.fontSize === 'number' ? css.fontSize : 15;
  if (measurer === undefined) {
    try {
      measurer = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    } catch {
      measurer = null;
    }
  }
  if (measurer) {
    measurer.font = `${css.fontStyle ?? 'normal'} ${css.fontWeight ?? 400} ${size}px ${css.fontFamily ?? 'sans-serif'}`;
    return measurer.measureText(text).width;
  }
  // No canvas (a test DOM): Calibri-like widths, half an em a character, a quarter for punctuation.
  let ems = 0;
  for (const ch of text) ems += /[,.:;' ]/u.test(ch) ? 0.25 : 0.5;
  return ems * size;
}

/**
 * What a number or a date shows when it is wider than its cell: Excel never cuts a value, it fills the cell with
 * "#" instead. Null when the text fits: its width within the cell's room, padding taken off, with 2 px of slack (Excel
 * keeps about 5 px of margin in all, this grid 6).
 */
export function numberFillText(text: string, css: CSSProperties, boxWidth: number): string | null {
  if (text === '') return null;
  const pad = (typeof css.paddingLeft === 'number' ? css.paddingLeft : CELL_PAD_PX) + (typeof css.paddingRight === 'number' ? css.paddingRight : CELL_PAD_PX);
  const room = boxWidth - pad;
  if (textWidthPx(text, css) <= room + 2) return null;
  return '#'.repeat(Math.max(1, Math.floor(room / Math.max(1, textWidthPx('#', css)))));
}
