/**
 * The colour a scrolled table's pinned column and sticky header paint, so the cells scrolling under them never
 * show through: what the table sits on, as one opaque colour. Every translucent fill between the table and the
 * first opaque one (a tinted question card, a tinted Inbox surface) is laid over that one; a page with no opaque
 * fill at all is laid over the theme's --background.
 */

export type Rgba = [number, number, number, number];

const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i;

let canvas: CanvasRenderingContext2D | null | undefined;
function paintContext(): CanvasRenderingContext2D | null {
  if (canvas !== undefined) return canvas;
  try {
    const el = document.createElement('canvas');
    el.width = 1;
    el.height = 1;
    canvas = el.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null;
  } catch {
    canvas = null;
  }
  return canvas;
}

/** Any CSS colour a computed style gives (rgb, oklch, color(), color-mix results) as sRGB 0..255 and alpha 0..1. */
export function parseCssColor(value: string): Rgba | null {
  const v = value.trim();
  if (!v || v === 'transparent') return [0, 0, 0, 0];
  const m = RGB.exec(v);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
  }
  // Other notations: let the browser read it, by painting one pixel.
  const ctx = paintContext();
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = 'transparent';
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
}

/** `layers` nearest first, laid one over the other on `base` (opaque): one opaque colour. */
export function composite(layers: Rgba[], base: Rgba): Rgba {
  let [r, g, b] = base;
  for (let i = layers.length - 1; i >= 0; i--) {
    const [lr, lg, lb, a] = layers[i]!;
    r = lr * a + r * (1 - a);
    g = lg * a + g * (1 - a);
    b = lb * a + b * (1 - a);
  }
  return [r, g, b, 1];
}

/** What `frame` sits on, as an opaque `rgb()`; null when it cannot be read (the CSS falls back to --background). */
export function surfaceColor(frame: HTMLElement): string | null {
  const layers: Rgba[] = [];
  let base: Rgba | null = null;
  for (let n = frame.parentElement; n; n = n.parentElement) {
    const c = parseCssColor(getComputedStyle(n).backgroundColor);
    // A fill that cannot be read might be the one the table sits on: guess nothing, let the CSS fall back.
    if (!c) return null;
    if (c[3] <= 0) continue;
    if (c[3] >= 1) {
      base = c;
      break;
    }
    layers.push(c);
  }
  if (!base) {
    const page = parseCssColor(getComputedStyle(frame.ownerDocument.documentElement).getPropertyValue('--background'));
    if (!page || page[3] < 1) return null;
    base = page;
  }
  const [r, g, b] = composite(layers, base).map((x) => Math.round(x));
  return `rgb(${r}, ${g}, ${b})`;
}

/** Attributes a page switches its theme with (pageColorMode.ts reads the same). */
const THEME_ATTRIBUTES = ['class', 'style', 'data-theme', 'data-color-mode'];

/** Calls `onChange` whenever the page may have changed theme (light/dark, or another theme). */
export function watchTheme(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => onChange()) : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRIBUTES });
  if (document.body) observer?.observe(document.body, { attributes: true, attributeFilter: THEME_ATTRIBUTES });
  const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  media?.addEventListener?.('change', onChange);
  return () => {
    observer?.disconnect();
    media?.removeEventListener?.('change', onChange);
  };
}
