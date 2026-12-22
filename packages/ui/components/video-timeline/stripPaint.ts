import type { FilmFrames } from './frames';
import { clock, frameTime, tickStep, xOf, type StripView } from './scale';

/** One frame's width on a strip this high; a very wide or very tall film is cut to stay readable. */
export const tileWidth = (ratio: number, height: number) => Math.round(Math.min(3, Math.max(0.5, ratio)) * height);

/** The visible part of the strip, each tile the frame nearest its moment; a tile with none near stays the strip's own grey. */
export function paintFrames(canvas: HTMLCanvasElement, frames: FilmFrames | null, view: StripView, span: number, width: number, height: number, ratio: number): void {
  const scale = Math.min(2, globalThis.devicePixelRatio || 1);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const context = canvas.getContext('2d');
  if (!context) return;
  context.clearRect(0, 0, w, h);
  if (!frames || frames.count === 0) return;
  const tile = tileWidth(ratio, height);
  const content = width * view.zoom;
  const tileSpan = (tile / content) * span;
  const reach = frames.partial || frames.count < 3 ? tileSpan : Number.POSITIVE_INFINITY;
  for (let i = Math.floor(view.scroll / tile); i * tile < Math.min(content, view.scroll + width); i++) {
    const time = frameTime(i, tileSpan, span);
    const frame = frames.nearest(time);
    if (!frame?.picture || Math.abs(frame.time - time) > reach) continue;
    const { picture } = frame;
    const from = Math.min(picture.width, (picture.height * tile) / height);
    context.drawImage(picture, (picture.width - from) / 2, 0, from, picture.height, (i * tile - view.scroll) * scale, 0, tile * scale, h);
  }
}

/** A label starting this far left of the strip still shows its end. */
const LABEL_REACH = 48;
const LABEL_WIDTH = 34;
/** A comment's bubble: a label under one is left out. */
export const MARKER = 20;

/** The ruler's labels and ticks, written into a pool of elements: no render as the strip scrolls. */
export function paintRuler(ruler: HTMLElement, looks: { label: string; tick: string }, view: StripView, span: number, width: number, markers: readonly number[]): void {
  const perSecond = (width * view.zoom) / span;
  const { step, parts } = tickStep(perSecond);
  const small = step / parts;
  let used = 0;
  for (let i = Math.floor(view.scroll / perSecond / small); i * small <= Math.min(span, (view.scroll + width) / perSecond); i++) {
    const at = xOf(i * small, view, span, width);
    if (at < -LABEL_REACH) continue;
    const label = i % parts === 0;
    let tick = ruler.children[used] as HTMLElement | undefined;
    if (!tick) {
      tick = document.createElement('span');
      ruler.append(tick);
    }
    used += 1;
    tick.className = label ? looks.label : looks.tick;
    tick.style.transform = `translateX(${Math.round(at)}px)`;
    tick.style.display = '';
    const words = label && at < width - LABEL_WIDTH && !markers.some((x) => x < at + LABEL_WIDTH && x + MARKER > at) ? clock(i * small, step < 1) : '';
    if (tick.dataset.label !== words) tick.dataset.label = words;
  }
  for (let i = used; i < ruler.children.length; i++) (ruler.children[i] as HTMLElement).style.display = 'none';
}
