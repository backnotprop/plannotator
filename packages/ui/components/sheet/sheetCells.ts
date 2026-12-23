/**
 * A sheet's cells as flat arrays. An object per cell froze the page while a big sheet was copied over from the worker
 * (a 100,000-row sheet is a million cells); arrays change hands without a copy, and a cell is made when it is drawn.
 */
import { sheetFingerprint } from '@plannotator/core/sheet-anchor';
import type { SheetCell } from './sheetModel';

export interface SheetCells {
  /** `cellKey` of each cell, ascending. */
  readonly keys: Float64Array;
  /** Each cell's strings, as indices into the pool; 0 is none. */
  readonly text: Uint32Array;
  readonly plain: Uint32Array;
  readonly formula: Uint32Array;
  readonly link: Uint32Array;
  readonly color: Uint32Array;
  /** `SheetCell.s` plus one; 0 is none. */
  readonly look: Uint32Array;
  /** An index into `KINDS`, plus `NO_RESULT`. */
  readonly kind: Uint8Array;
  /** Every different string once, end to end: string `i` is `pool.slice(ends[i - 1], ends[i])`. */
  readonly pool: string;
  readonly ends: Uint32Array;
}

const KINDS: readonly SheetCell['kind'][] = [undefined, 'n', 'b', 'e'];
const NO_RESULT = 4;

/** One number per cell, in reading order: rows, then columns (Excel's 16,384 at most). */
export const cellKey = (r: number, c: number): number => (r - 1) * 16_384 + (c - 1);

export function packCells(cells: readonly SheetCell[]): SheetCells {
  const sorted = cells.every((cell, i) => i === 0 || cellKey(cells[i - 1]!.r, cells[i - 1]!.c) < cellKey(cell.r, cell.c)) ? cells : [...cells].sort((a, b) => cellKey(a.r, a.c) - cellKey(b.r, b.c));
  const n = sorted.length;
  const out = {
    keys: new Float64Array(n), text: new Uint32Array(n), plain: new Uint32Array(n), formula: new Uint32Array(n), link: new Uint32Array(n), color: new Uint32Array(n), look: new Uint32Array(n), kind: new Uint8Array(n),
  };
  const strings: string[] = [];
  const at = new Map<string, number>();
  const indexOf = (value: string | undefined): number => {
    if (value === undefined || value === '') return 0;
    let index = at.get(value);
    if (index === undefined) {
      index = strings.push(value);
      at.set(value, index);
    }
    return index;
  };
  sorted.forEach((cell, i) => {
    out.keys[i] = cellKey(cell.r, cell.c);
    out.text[i] = indexOf(cell.text);
    out.plain[i] = indexOf(cell.plain);
    out.formula[i] = indexOf(cell.formula);
    out.link[i] = indexOf(cell.link);
    out.color[i] = indexOf(cell.color);
    out.look[i] = cell.s === undefined ? 0 : cell.s + 1;
    out.kind[i] = KINDS.indexOf(cell.kind) + (cell.noResult ? NO_RESULT : 0);
  });
  const ends = new Uint32Array(strings.length + 1);
  strings.forEach((value, i) => (ends[i + 1] = ends[i]! + value.length));
  return { ...out, pool: strings.join(''), ends };
}

/** The buffers to hand over with `postMessage`. */
export function cellBuffers(cells: SheetCells): ArrayBuffer[] {
  return [cells.keys, cells.text, cells.plain, cells.formula, cells.link, cells.color, cells.look, cells.kind, cells.ends].map((array) => array.buffer as ArrayBuffer);
}

function find(cells: SheetCells, r: number, c: number): number {
  const key = cellKey(r, c);
  let lo = 0;
  let hi = cells.keys.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const k = cells.keys[mid]!;
    if (k === key) return mid;
    if (k < key) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

const stringAt = (cells: SheetCells, index: number): string => (index === 0 ? '' : cells.pool.slice(cells.ends[index - 1]!, cells.ends[index]!));

/** The cell's text in no reader's language (`SheetCell.plain`, else what it shows). */
export function cellText(cells: SheetCells, r: number, c: number): string {
  const i = find(cells, r, c);
  return i === -1 ? '' : stringAt(cells, cells.plain[i]! || cells.text[i]!);
}

/** The cells whose text (`cellText`) has this fingerprint. */
export function cellsShowing(cells: SheetCells, fingerprint: string): { row: number; col: number }[] {
  const wanted = new Set<number>();
  for (let i = 1; i < cells.ends.length; i += 1) {
    if (cells.pool.startsWith(fingerprint, cells.ends[i - 1]!) && sheetFingerprint(stringAt(cells, i)) === fingerprint) wanted.add(i);
  }
  const out: { row: number; col: number }[] = [];
  if (wanted.size === 0) return out;
  for (let i = 0; i < cells.keys.length; i += 1) {
    if (!wanted.has(cells.plain[i]! || cells.text[i]!)) continue;
    const key = cells.keys[i]!;
    out.push({ row: Math.floor(key / 16_384) + 1, col: (key % 16_384) + 1 });
  }
  return out;
}

/** The same for cells with the same texts at the same addresses. */
export function cellsPrint(cells: SheetCells): string {
  let a = 0x811c9dc5;
  let b = 5381;
  const add = (n: number) => {
    a = Math.imul(a ^ n, 0x01000193);
    b = (Math.imul(b, 33) + n) | 0;
  };
  for (let i = 0; i < cells.pool.length; i += 1) add(cells.pool.charCodeAt(i));
  for (const end of cells.ends) add(end);
  for (let i = 0; i < cells.keys.length; i += 1) {
    add(cells.keys[i]! % 0x1_0000_0000);
    add(cells.plain[i]! || cells.text[i]!);
  }
  return `${cells.keys.length}:${a >>> 0}:${b >>> 0}`;
}

/** Whether nothing is written in the cell (a formula with no saved result is written). */
export function cellBlank(cells: SheetCells, r: number, c: number): boolean {
  const i = find(cells, r, c);
  return i === -1 || (cells.text[i] === 0 && cells.kind[i]! < NO_RESULT);
}

export function readCell(cells: SheetCells, r: number, c: number): SheetCell | undefined {
  const i = find(cells, r, c);
  if (i === -1) return undefined;
  const kind = KINDS[cells.kind[i]! % NO_RESULT];
  return {
    r,
    c,
    text: stringAt(cells, cells.text[i]!),
    ...(cells.plain[i] ? { plain: stringAt(cells, cells.plain[i]!) } : {}),
    ...(cells.formula[i] ? { formula: stringAt(cells, cells.formula[i]!) } : {}),
    ...(cells.link[i] ? { link: stringAt(cells, cells.link[i]!) } : {}),
    ...(cells.kind[i]! >= NO_RESULT ? { noResult: true as const } : {}),
    ...(cells.look[i] ? { s: cells.look[i]! - 1 } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(cells.color[i] ? { color: stringAt(cells, cells.color[i]!) } : {}),
  };
}
