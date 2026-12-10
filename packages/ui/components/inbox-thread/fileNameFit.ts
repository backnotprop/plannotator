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
 * When to fit again after a resize: never inside the ResizeObserver's delivery (a write there that changes a size
 * the observer watches is WebKit's "ResizeObserver loop completed with undelivered notifications" page error), only
 * on the next frame, and only when the name's width, rounded to a whole pixel, is not the one last fitted. `first()`
 * fits at once (the layout effect: no flash on the first paint); `resized()` is the observer's callback.
 */
export function fitOnWidthChange(
  width: () => number,
  fit: () => void,
  frame: (run: () => void) => number = requestAnimationFrame,
  cancel: (id: number) => void = cancelAnimationFrame,
): { first: () => void; resized: () => void; stop: () => void } {
  let fitted: number | null = null;
  let pending: number | null = null;
  const now = () => {
    fitted = Math.round(width());
    fit();
  };
  return {
    first: now,
    resized: () => {
      if (pending !== null) return;
      pending = frame(() => {
        pending = null;
        if (Math.round(width()) !== fitted) now();
      });
    },
    stop: () => {
      if (pending !== null) cancel(pending);
      pending = null;
    },
  };
}

/**
 * The cut to draw over `ref`'s name, measured before the first paint and again on the frame after its width
 * changes; null while off, or where it cannot be measured (the CSS cut shows). The observer watches the box the name
 * sits in (its width comes from the tile's layout, not from the name), never the name it rewrites.
 */
export function useFittedName(ref: RefObject<HTMLElement | null>, on: boolean, stem: string, ext: string): string | null {
  const [fitted, setFitted] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return void setFitted(null);
    const width = () => el.getBoundingClientRect().width;
    const fit = () => {
      // The start part keeps its layout under the overlay (visibility only), so this reads the CSS cut either way.
      const start = el.querySelector<HTMLElement>('.ib-fname-h');
      const cut = !!start && start.scrollWidth > start.clientWidth;
      setFitted(fittedNameOf(stem, ext, { cut, width: width() }, cut ? measurer(el) : null));
    };
    const when = fitOnWidthChange(width, fit);
    when.first();
    let live = true;
    // A web font that loads later draws other widths: measured again then.
    void document.fonts?.ready.then(() => live && fit());
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(when.resized);
    watch?.observe(el.parentElement ?? el);
    return () => {
      live = false;
      watch?.disconnect();
      when.stop();
    };
  }, [ref, on, stem, ext]);
  return fitted;
}
