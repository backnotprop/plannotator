/** What part of the film the strip shows: `zoom` 1 is all of it, `scroll` the pixels scrolled past its start. */
export interface StripView {
  zoom: number;
  scroll: number;
}

/** Zoomed in all the way, a second is this wide. */
const PX_PER_SECOND_MAX = 320;
const LABEL_ROOM = 76;
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200] as const;
/** A stretch shorter than this is a moment. */
export const STRETCH_MIN = 0.1;

export const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

export function maxZoom(span: number, width: number): number {
  return width > 0 ? Math.max(1, (span * PX_PER_SECOND_MAX) / width) : 1;
}

export function clampView({ zoom, scroll }: StripView, span: number, width: number): StripView {
  const z = clamp(zoom, 1, maxZoom(span, width));
  return { zoom: z, scroll: clamp(scroll, 0, width * (z - 1)) };
}

/** Zoom by `factor` with the moment under `x` staying there. */
export function zoomAt(view: StripView, factor: number, x: number, span: number, width: number): StripView {
  const zoom = clamp(view.zoom * factor, 1, maxZoom(span, width));
  return clampView({ zoom, scroll: ((view.scroll + x) / view.zoom) * zoom - x }, span, width);
}

export const xOf = (time: number, view: StripView, span: number, width: number) => (time / span) * width * view.zoom - view.scroll;

export const timeAt = (x: number, view: StripView, span: number, width: number) => clamp(((x + view.scroll) / (width * view.zoom)) * span, 0, span);

/** Seconds between two labels, and how many small ticks share them. */
export function tickStep(pxPerSecond: number): { step: number; parts: number } {
  const step = STEPS.find((s) => s * pxPerSecond >= LABEL_ROOM) ?? STEPS.at(-1)!;
  return { step, parts: step === 15 || step === 30 || step === 900 || step === 1800 ? 3 : step === 60 || step === 120 || step === 3600 || step === 7200 ? 4 : 5 };
}

/** `m:ss`, `h:mm:ss` from an hour; with `tenths`, `m:ss.t`. Floored, so it never names a moment after the frame. */
export function clock(seconds: number, tenths = false): string {
  const all = Math.floor(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 10 + 1e-6);
  const total = Math.floor(all / 10);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return `${h > 0 ? `${h}:${String(m).padStart(2, '0')}` : m}:${s}${tenths ? `.${all % 10}` : ''}`;
}

/** "1 minute 42 seconds", for a screen reader. */
export function spokenTime(seconds: number): string {
  const total = Math.floor(Math.max(0, seconds));
  const parts = [
    [Math.floor(total / 3600), 'hour'],
    [Math.floor((total % 3600) / 60), 'minute'],
    [total % 60, 'second'],
  ] as const;
  const said = parts.filter(([n], i) => n > 0 || (i === 2 && total < 60)).map(([n, unit]) => `${n} ${unit}${n === 1 ? '' : 's'}`);
  return said.join(' ');
}

/** Where markers sit so each stays clickable: at their moment, moved apart only as far as `gap` asks. `xs` ascends. */
export function spread(xs: readonly number[], gap: number, low: number, high: number): number[] {
  if (xs.length === 0) return [];
  const room = Math.min(gap, (high - low) / Math.max(1, xs.length - 1));
  const out: number[] = [];
  for (const x of xs) out.push(Math.max(clamp(x, low, high), out.length ? out.at(-1)! + room : low));
  let limit = high;
  for (let i = out.length - 1; i >= 0; i--) {
    out[i] = Math.min(out[i]!, limit);
    limit = out[i]! - room;
  }
  return out;
}

/** The moments whose frames fill the visible strip, a few across it first. `tile` is one frame's width. */
export function wantedFrames(view: StripView, span: number, width: number, tile: number): number[] {
  const content = width * view.zoom;
  const tileSpan = (tile / content) * span;
  const first = Math.floor(view.scroll / tile);
  const last = Math.min(Math.ceil((view.scroll + width) / tile), Math.ceil(content / tile)) - 1;
  const order: number[] = [];
  const seen = new Set<number>();
  for (let step = Math.max(1, 2 ** Math.floor(Math.log2(Math.max(1, last - first)))); step >= 1; step /= 2) {
    for (let i = first; i <= last; i += step) {
      if (seen.has(i)) continue;
      seen.add(i);
      order.push(frameTime(i, tileSpan, span));
    }
  }
  return order;
}

/** The moment tile `i` shows: its middle, on a grid that halves as the strip zooms, so a frame serves many zooms. */
export function frameTime(i: number, tileSpan: number, span: number): number {
  const grid = span / 2 ** Math.max(0, Math.ceil(Math.log2(span / (tileSpan / 2))));
  return clamp(Math.round(((i + 0.5) * tileSpan) / grid) * grid, 0, Math.max(0, span - 0.05));
}
