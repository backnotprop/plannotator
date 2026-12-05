/**
 * The info row under a Swipe or Onion picture ("Before … → After … (+2 KB)
 * sizes differ · 1.2% of pixels differ"). It wraps like any text row. In All
 * files its height must be known before the card is drawn, so it is laid out
 * off screen with these same classes at the card's width, and the card reserves
 * that height.
 */

export const IMAGE_META_ROW_CLASS = 'mt-1 flex flex-wrap items-center gap-x-2 text-xs leading-5 text-muted-foreground tabular-nums';
export const ONION_SLIDER_CLASS = 'h-1 w-28 accent-[var(--primary)]';
export const SIZES_DIFFER_CLASS = 'rounded border border-border px-1 leading-4';
/** One line of the row (`leading-5`). */
export const IMAGE_META_LINE_HEIGHT = 20;
/** The widest "% of pixels differ" text: its room is kept while the real one is computed. */
export const WIDEST_DIFFERENCES_TEXT = '· 100.0% of pixels differ';

export interface ImageMetaRow {
  mode: 'swipe' | 'onion';
  /** `imageCaption` of each side. */
  before: string;
  after: string;
  /** `sizeChange` of the pair. */
  delta: string;
  sizesDiffer: boolean;
  /** Whether a "% of pixels differ" item will show (Show differences on). */
  differences: boolean;
}

let measurer: HTMLDivElement | null = null;
const cache = new Map<string, number>();

function span(text: string, className = 'whitespace-nowrap'): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

/**
 * The row's height in px at `width` (a line where nothing can lay it out). Not
 * lines × 20: a line holding only the "sizes differ" box is 18 px.
 */
export function imageMetaRowHeight(row: ImageMetaRow, width: number): number {
  if (width <= 0 || typeof document === 'undefined' || !document.body) return IMAGE_META_LINE_HEIGHT;
  if (!measurer || !measurer.isConnected) {
    measurer = document.createElement('div');
    measurer.setAttribute('aria-hidden', 'true');
    measurer.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;pointer-events:none';
    document.body.appendChild(measurer);
  }
  measurer.className = IMAGE_META_ROW_CLASS;
  // The font is part of the key: a theme that changes `--font-sans` (or the
  // text size) lays the same words out differently.
  const key = `${width}|${fontKey(measurer)}|${row.mode}|${row.before}|${row.after}|${row.delta}|${row.sizesDiffer}|${row.differences}`;
  const hit = cache.get(key);
  if (hit != null) return hit;
  measurer.style.width = `${width}px`;
  const items: HTMLElement[] = [span(`Before ${row.before}`)];
  if (row.mode === 'onion') {
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = ONION_SLIDER_CLASS;
    items.push(slider);
  } else {
    items.push(span('→', ''));
  }
  items.push(span(`After ${row.after}`), span(row.delta));
  if (row.sizesDiffer) items.push(span('sizes differ', SIZES_DIFFER_CLASS));
  if (row.differences) items.push(span(WIDEST_DIFFERENCES_TEXT));
  measurer.replaceChildren(...items);
  const measured = measurer.offsetHeight;
  measurer.replaceChildren();
  const height = measured > 0 ? measured : IMAGE_META_LINE_HEIGHT;
  if (cache.size > 500) cache.clear();
  cache.set(key, height);
  return height;
}

/**
 * Bumped when a font can have changed: a class or style on the root or the
 * body (the theme is a `theme-*` class on the root) or a stylesheet added to
 * the head. Until then a font read is reused, so a scroll asks for no style.
 */
let fontEpoch = 0;
let fontWatch: MutationObserver | null = null;
let watchedBody: HTMLElement | null = null;
let fontKeys = new WeakMap<HTMLElement, { epoch: number; key: string }>();

function currentFontEpoch(): number {
  if (typeof MutationObserver === 'undefined') return ++fontEpoch;
  if (!fontWatch || watchedBody !== document.body) {
    fontWatch?.disconnect();
    fontWatch = new MutationObserver(() => {
      fontEpoch++;
    });
    fontWatch.observe(document.documentElement, { attributes: true });
    fontWatch.observe(document.body, { attributes: true });
    if (document.head) fontWatch.observe(document.head, { childList: true });
    watchedBody = document.body;
    fontEpoch++;
  }
  // A change made earlier in this same task has not reached the callback yet.
  if (fontWatch.takeRecords().length > 0) fontEpoch++;
  return fontEpoch;
}

/** The computed font of `el` (family, size, weight): what the text is laid out with. */
function fontKey(el: HTMLElement): string {
  const epoch = currentFontEpoch();
  const known = fontKeys.get(el);
  if (known?.epoch === epoch) return known.key;
  const style = getComputedStyle(el);
  const key = `${style.fontFamily}|${style.fontSize}|${style.fontWeight}`;
  fontKeys.set(el, { epoch, key });
  return key;
}

/** A side that cannot be shown: its one-line reason. Its placeholder uses the same classes. */
export const IMAGE_ERROR_ROW_CLASS = 'py-6 text-xs';
/** `py-6` around a 16 px line, where nothing can lay it out (the theme's `text-xs` line is taller). */
const IMAGE_ERROR_ROW_FALLBACK = 64;
let errorRowHeight: { font: string; height: number } | null = null;

/** The drawn height of a side's one-line reason (fractional, as the browser lays it out). */
export function imageErrorRowHeight(): number {
  if (typeof document === 'undefined' || !document.body) return IMAGE_ERROR_ROW_FALLBACK;
  // `text-xs` is sized from the root, the family inherited through the body:
  // read both without adding a probe.
  const font = `${fontKey(document.body)}|${fontKey(document.documentElement)}`;
  if (errorRowHeight?.font === font) return errorRowHeight.height;
  const probe = document.createElement('p');
  probe.setAttribute('aria-hidden', 'true');
  probe.className = IMAGE_ERROR_ROW_CLASS;
  probe.style.cssText = 'position:absolute;left:-10000px;top:0;width:400px;visibility:hidden;pointer-events:none;margin:0';
  probe.textContent = 'After: could not be loaded';
  document.body.appendChild(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  if (height <= 0) return IMAGE_ERROR_ROW_FALLBACK;
  errorRowHeight = { font, height };
  return height;
}

/** Test seam: the next measurement lays the row out again. */
export function resetImageMetaRowForTests(): void {
  cache.clear();
  errorRowHeight = null;
  fontKeys = new WeakMap();
}
