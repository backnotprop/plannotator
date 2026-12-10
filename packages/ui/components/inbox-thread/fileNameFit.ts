import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * A FileName's `ext` cut drawn as one run of text ("credentials-mi….sql"), for plan tiles. CSS can only end the
 * start part with an ellipsis that drops whole glyphs, so the start's box keeps a blank of up to a glyph before
 * the extension ("credenti… .sql"). Here the start is cut to what fits beside "…" and the extension, measured in
 * the element's own font, and drawn over the CSS cut (which still sizes the tile, so the tile never moves).
 */

/**
 * The name as it fits in `width`: whole when it fits, else the longest start of the stem (whole characters, no
 * trailing spaces) then "…" then the extension. `measure` gives a string's drawn width.
 */
export function cutNameToFit(stem: string, ext: string, width: number, measure: (text: string) => number): string {
  if (measure(`${stem}${ext}`) <= width) return `${stem}${ext}`;
  const chars = Array.from(stem);
  const at = (n: number) => `${chars.slice(0, n).join('').trimEnd()}…${ext}`;
  let [low, high] = [0, chars.length - 1];
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(at(mid)) <= width) low = mid;
    else high = mid - 1;
  }
  return at(low);
}

/**
 * What the overlay draws: null (no overlay, the CSS parts show) unless the CSS cut is really in effect (`cut`: the
 * start part's text overflows its box) and the name can be measured; else the name as it fits in the box's own width
 * (fractional, never rounded down: a name exactly as wide as its tile is whole). Half a pixel spare: a canvas's width
 * can round apart from the page's by a fraction.
 */
export function fittedNameOf(stem: string, ext: string, box: { cut: boolean; width: number }, measure: ((text: string) => number) | null): string | null {
  return box.cut && measure && box.width > 0 ? cutNameToFit(stem, ext, box.width - 0.5, measure) : null;
}

let canvas: HTMLCanvasElement | null = null;

/** The element's font, as a canvas reads it; null where the page cannot measure (no canvas). */
function measurer(el: HTMLElement): ((text: string) => number) | null {
  canvas ??= document.createElement('canvas');
  const context = canvas.getContext?.('2d') ?? null;
  if (!context) return null;
  const style = getComputedStyle(el);
  context.font = style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return (text) => context.measureText(text).width;
}

/**
 * The cut to draw over `ref`'s name, measured before the first paint and again whenever its box changes size; null
 * while off, or where it cannot be measured (the CSS cut shows).
 */
export function useFittedName(ref: RefObject<HTMLElement | null>, on: boolean, stem: string, ext: string): string | null {
  const [fitted, setFitted] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return void setFitted(null);
    const fit = () => {
      // The start part keeps its layout under the overlay (visibility only), so this reads the CSS cut either way.
      const start = el.querySelector<HTMLElement>('.ib-fname-h');
      const cut = !!start && start.scrollWidth > start.clientWidth;
      setFitted(fittedNameOf(stem, ext, { cut, width: el.getBoundingClientRect().width }, cut ? measurer(el) : null));
    };
    fit();
    let live = true;
    // A web font that loads later draws other widths: measured again then.
    void document.fonts?.ready.then(() => live && fit());
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watch?.observe(el);
    return () => {
      live = false;
      watch?.disconnect();
    };
  }, [ref, on, stem, ext]);
  return fitted;
}
