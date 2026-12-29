/**
 * Changed words shown as small dots that become letters again. The words are hidden with a CSS highlight, never by
 * touching the document, so a comment's marks and a selection stay whole. Without the Highlight API they just appear.
 */
import type { Span } from './diff';

interface Word {
  span: Span;
  range: Range;
  rects: { x: number; y: number; w: number; h: number }[];
  shown: boolean;
}
interface Cells {
  block: HTMLElement;
  canvas: HTMLCanvasElement;
  words: Word[];
}
export interface Change {
  block: HTMLElement;
  spans: readonly Span[];
}

const RESHUFFLE_MS = 70;
const FIRST_WORD_MS = 90;
const WORD_MS = 26;
const BLOCK_MS = 460;
/** A taller block takes its new text at once. */
const MAX_HEIGHT = 2_000;
export const DECODE_MS = 650;

export const makeHighlight = (name: string): Highlight | null => {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight !== 'function') return null;
  const made = new Highlight();
  CSS.highlights.set(name, made);
  return made;
};
const hidden = makeHighlight('ib-live-hidden');

/** The block's text nodes and where each starts in `textOf`: a table's cells stand apart, or their words run together. */
function nodesOf(block: HTMLElement): { node: Text; start: number }[] {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number }[] = [];
  let length = 0;
  let cell: Element | null | undefined;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const own = node.parentElement?.closest('td, th') ?? null;
    if (cell !== undefined && own !== cell) length += 1;
    cell = own;
    nodes.push({ node, start: length });
    length += node.length;
  }
  return nodes;
}

export function textOf(block: HTMLElement): string {
  return nodesOf(block).reduce((text, { node, start }) => text.padEnd(start) + node.data, '');
}

export function rangesOf(block: HTMLElement, spans: readonly Span[]): Range[] {
  const nodes = nodesOf(block);
  const at = (offset: number, end: boolean): [Text, number] | null => {
    const found = nodes.findLast((each) => (end ? each.start < offset : each.start <= offset)) ?? nodes[0];
    return found ? [found.node, Math.min(offset - found.start, found.node.length)] : null;
  };
  return spans.map(([start, end]) => {
    const range = document.createRange();
    const from = at(start, false);
    const to = at(end, true);
    if (from && to) {
      range.setStart(...from);
      range.setEnd(...to);
    }
    return range;
  });
}

export function colorOf(host: HTMLElement, css: string): string {
  const probe = document.createElement('i');
  probe.style.cssText = `position:absolute;visibility:hidden;color:${css}`;
  host.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}

export function sizeCanvas(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const ratio = devicePixelRatio;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const pen = canvas.getContext('2d');
  pen?.setTransform(ratio, 0, 0, ratio, 0, 0);
  return pen;
}

function paint(cells: Cells, quiet: string, bright: string): void {
  const pen = cells.canvas.getContext('2d');
  if (!pen) return;
  pen.clearRect(0, 0, cells.canvas.width, cells.canvas.height);
  for (const [level, color] of [[1, quiet], [2, bright]] as const) {
    pen.beginPath();
    for (const word of cells.words) {
      if (word.shown) continue;
      for (const rect of word.rects) {
        const cols = Math.max(2, Math.round(rect.w / 3.4));
        const pitch = rect.w / cols;
        const y = rect.y + rect.h / 2 + 1;
        for (let k = 0; k < cols * 4; k += 1) {
          const r = Math.random();
          if ((r < 0.25 ? 0 : r < 0.62 ? 1 : 2) !== level) continue;
          const x = rect.x + pitch * ((k % cols) + 0.5);
          const dy = y + (Math.floor(k / cols) - 1.5) * 2.6;
          pen.moveTo(x + 0.7, dy);
          pen.arc(x, dy, 0.7, 0, Math.PI * 2);
        }
      }
    }
    pen.fillStyle = color;
    pen.fill();
  }
}

/** The document's own marks (a comment painted after it was drawn) move text nodes: the ranges are found again. */
function rebuild(cells: Cells): void {
  const fresh = rangesOf(cells.block, cells.words.map((word) => word.span));
  cells.words.forEach((word, i) => {
    if (word.shown) return;
    hidden?.delete(word.range);
    word.range = fresh[i]!;
    hidden?.add(word.range);
  });
}

/** `glide(block)`: how far the block is drawn from its place now, and how it moves there; its dots go with it. */
export function decode(layer: HTMLElement, view: DOMRect, changes: readonly Change[], glide: (block: HTMLElement) => { dy: number; join(el: HTMLElement): void } | null): () => void {
  if (!hidden) return () => {};
  const all = changes
    .filter(({ block, spans }) => {
      if (spans.length === 0) return false;
      const rect = block.getBoundingClientRect();
      return rect.height <= MAX_HEIGHT && rect.bottom > view.top - view.height / 2 && rect.top < view.bottom + view.height / 2;
    })
    .map(({ block, spans }): Cells => {
      const ranges = rangesOf(block, spans);
      return { block, canvas: document.createElement('canvas'), words: spans.map((span, i) => ({ span, range: ranges[i]!, rects: [], shown: false })) };
    });
  if (all.length === 0) return () => {};
  for (const cells of all) for (const word of cells.words) hidden.add(word.range);

  let start = 0;
  let shuffled = -1;
  let rebuilt = false;
  let quiet = '';
  let bright = '';

  const step = (now: number) => {
    const t = now - start;
    const tick = Math.floor(t / RESHUFFLE_MS);
    let pending = false;
    if (!rebuilt && t > 50) {
      rebuilt = true;
      all.forEach(rebuild);
    }
    all.forEach((cells, n) => {
      const first = Math.min(n * 50, 120) + FIRST_WORD_MS;
      const gap = Math.min(WORD_MS, BLOCK_MS / Math.max(1, cells.words.length));
      let changed = tick !== shuffled;
      let left = false;
      cells.words.forEach((word, i) => {
        if (word.shown) return;
        if (t < first + i * gap) return void (left = true);
        word.shown = true;
        changed = true;
        hidden.delete(word.range);
      });
      if (!left) cells.canvas.remove();
      else if (changed) paint(cells, quiet, bright);
      pending ||= left;
    });
    shuffled = tick;
    frame = pending ? requestAnimationFrame(step) : 0;
  };
  let frame = requestAnimationFrame((now) => {
    quiet = colorOf(layer, 'color-mix(in oklab, var(--foreground) 30%, transparent)');
    bright = colorOf(layer, 'color-mix(in oklab, var(--primary) 75%, var(--foreground))');
    all.forEach(rebuild);
    const origin = layer.getBoundingClientRect();
    const places = all.map((cells) => {
      const rect = cells.block.getBoundingClientRect();
      for (const word of cells.words)
        word.rects = [...word.range.getClientRects()].filter((each) => each.width > 0).map((each) => ({ x: each.left - rect.left, y: each.top - rect.top, w: each.width, h: each.height }));
      return { rect, glide: glide(cells.block) };
    });
    all.forEach((cells, i) => {
      const { rect, glide: moving } = places[i]!;
      cells.canvas.style.cssText = `position:absolute;left:${rect.left - origin.left}px;top:${rect.top - origin.top - (moving?.dy ?? 0)}px`;
      sizeCanvas(cells.canvas, rect.width, rect.height);
      layer.append(cells.canvas);
      moving?.join(cells.canvas);
      paint(cells, quiet, bright);
    });
    start = now;
    frame = requestAnimationFrame(step);
  });

  return () => {
    cancelAnimationFrame(frame);
    for (const cells of all) {
      cells.canvas.remove();
      for (const word of cells.words) hidden.delete(word.range);
    }
  };
}
