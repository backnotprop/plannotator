/**
 * Copy shimmer: when the person copies selected text (Ctrl/Cmd+C, the
 * browser's Copy), a soft band of light crosses the selection's highlight
 * once. The letters never move and nothing about the copy changes: the
 * listener is passive (it never prevents the event or touches the clipboard)
 * and the selection stays exactly as it was.
 *
 * The browser draws the selection (`::selection`), so the light is a layer
 * over it: fixed on `document.body`, `pointer-events: none`, `aria-hidden`,
 * shaped like the highlight from the text's client rects (merged per line so
 * the lines read as one surface), its edges feathered so no clip line shows
 * where the browser's highlight and the layer's shape differ by a pixel. In a
 * dark theme the light is a pale tint of `--primary` laid over the highlight
 * (the letters are already light, so they stay as they were); in a light
 * theme the highlight deepens for a moment instead (`multiply`: dark letters
 * stay dark). With reduced motion nothing travels: the highlight brightens
 * once, evenly, and settles.
 *
 * Off by default (a host that does not opt in sees nothing new). Plannotator's
 * own apps pass `configurePlannotatorUI({ copyShimmer: true })`.
 */

type Engine = 'blink' | 'webkit' | 'gecko';

interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

interface Line extends Box {
  /** The block the line's text sits in: lines of one block join into one surface. */
  block: Element | null;
  segs: Box[];
}

/** Marks the layer while it plays (and names its geometry for tests). */
export const COPY_SHIMMER_ATTR = 'data-pn-copy-shimmer';

/** The band starts this long after the copy... */
export const COPY_SHIMMER_DELAY_MS = 75;
/** ...and crosses the whole selection, its soft tails included, in this long (linear). */
export const COPY_SHIMMER_SWEEP_MS = 200;
/** Reduced motion: one even brighten that settles in this long. */
export const COPY_SHIMMER_REDUCED_MS = 300;

/** More text pieces than this (a select-all of a long page) and the copy plays nothing. */
const MAX_TEXT_PIECES = 400;
/** More visible line pieces than this and the copy plays nothing. */
const MAX_SEGMENTS = 200;

/** The host turned the shimmer on (`configurePlannotatorUI({ copyShimmer })`). */
let hostOn = false;
/** The person's switch (Settings' "Copy shimmer", `followCopyShimmerSetting`): on unless turned off. */
let personOn = true;
/** Both: the shimmer plays only while this is true. */
let enabled = false;
let listening = false;
let playing: { owner: Element; end: () => void } | null = null;

/** Turn the shimmer on or off for this page (installs or removes one `copy` listener on `window`). */
export function setCopyShimmer(on: boolean): void {
  hostOn = on;
  apply();
}

/**
 * The person's own switch (Settings → Display → Copy shimmer). Off, nothing
 * plays and no listener is installed, even where the host turned it on.
 */
export function setCopyShimmerPreference(on: boolean): void {
  personOn = on;
  apply();
}

function apply(): void {
  const on = hostOn && personOn;
  enabled = on;
  if (typeof window === 'undefined') return;
  if (on && !listening) {
    // Bubble phase on window: after the page's own copy handlers, so a copy
    // that one of them took over (a Copy button's execCommand fallback) is
    // seen as taken (`defaultPrevented`), and one that stopped propagation
    // (rich copy) is never seen at all.
    window.addEventListener('copy', onCopy);
    listening = true;
  } else if (!on && listening) {
    window.removeEventListener('copy', onCopy);
    listening = false;
    endShimmer();
  }
}

/** Whether the shimmer plays now: the host turned it on and the person has not turned it off. */
export function getCopyShimmer(): boolean {
  return enabled;
}

export function resetCopyShimmer(): void {
  personOn = true;
  setCopyShimmer(false);
}

/**
 * Play the shimmer over elements that stand in for the person's selection
 * (an annotation surface's pending highlight marks, which the copy put on the
 * clipboard through `writeHighlightCopy`). A no-op while off.
 *
 * Marks paint their own background under their text, so the band goes there:
 * one gradient fixed to the viewport (`background-attachment: fixed`) laid on
 * every mark at once, so the marks' lines read as one surface, and taken off
 * again when it has passed. The letters are never covered, so on a bright
 * mark (a yellow highlight with black letters) the light is real light and
 * the letters stay black. Reduced motion takes the layer's even brighten.
 */
export function shimmerCopiedElements(elements: readonly Element[] | null | undefined): void {
  if (!enabled || !elements || elements.length === 0) return;
  try {
    const rects: Array<{ rect: DOMRect; el: Element; block: null }> = [];
    for (const el of elements) {
      if (!el.isConnected) continue;
      for (const rect of Array.from(el.getClientRects())) if (rect.width >= 1 && rect.height >= 1) rects.push({ rect, el, block: null });
      if (rects.length > MAX_SEGMENTS) return;
    }
    if (rects.length === 0) return;
    if (prefersReducedMotion()) play(rects, elements[0]!, 'boxes');
    else playUnderMarks(elements.filter((el): el is HTMLElement => el instanceof HTMLElement && el.isConnected), rects, elements[0]!);
  } catch {
    endShimmer();
  }
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const MARK_PROPS = ['background-image', 'background-attachment', 'background-repeat', 'background-size', 'background-position'] as const;

function playUnderMarks(marks: HTMLElement[], rects: Array<{ rect: DOMRect }>, from: Node): void {
  endShimmer();
  if (marks.length === 0 || typeof HTMLElement.prototype.animate !== 'function') return;
  const area = visibleArea(from);
  const seen = rects.map(({ rect }) => rect).filter((r) => r.right > area.l && r.left < area.r && r.bottom > area.t && r.top < area.b);
  if (seen.length === 0) return;
  const ox = Math.min(...seen.map((r) => r.left));
  const oy = Math.min(...seen.map((r) => r.top));
  const w = Math.max(...seen.map((r) => r.right)) - ox;
  const h = Math.max(...seen.map((r) => r.bottom)) - oy;
  const lineHeight = Math.max(...seen.map((r) => r.height));
  const { fwhm, half, slant, from: x0, to: x1 } = sweepOf(w, h, lineHeight);
  // One band along a gradient line tilted like the layer's: stops in px along
  // that line, from the same profile.
  const angle = 90 + SKEW_DEG;
  const sin = Math.sin((angle * Math.PI) / 180);
  const cos = Math.abs(Math.cos((angle * Math.PI) / 180));
  const boxW = 2 * half + slant;
  const lineLength = boxW * sin + h * cos;
  const stops: string[] = [];
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const along = -lineLength / 2 + (lineLength * i) / n;
    stops.push(`rgb(255 255 255 / ${(profileAt(along / sin, fwhm, half) * 0.5).toFixed(4)}) ${((i / n) * 100).toFixed(2)}%`);
  }
  const image = `linear-gradient(${angle}deg, ${stops.join(', ')})`;
  const saved = marks.map((el) => MARK_PROPS.map((p) => [el.style.getPropertyValue(p), el.style.getPropertyPriority(p)] as const));
  const animations: Animation[] = [];
  marks.forEach((el) => {
    el.style.setProperty('background-image', image);
    el.style.setProperty('background-attachment', 'fixed');
    el.style.setProperty('background-repeat', 'no-repeat');
    el.style.setProperty('background-size', `${boxW}px ${h}px`);
    el.style.setProperty('background-position', `${x0 - boxW / 2 + ox}px ${oy}px`);
    animations.push(el.animate(
      [{ backgroundPosition: `${x0 - boxW / 2 + ox}px ${oy}px` }, { backgroundPosition: `${x1 - boxW / 2 + ox}px ${oy}px` }],
      { duration: COPY_SHIMMER_SWEEP_MS, delay: COPY_SHIMMER_DELAY_MS, easing: 'linear', fill: 'both' },
    ));
  });
  const marker = marks[0]!;
  marker.setAttribute(COPY_SHIMMER_ATTR, 'marks');
  marker.setAttribute('data-lines', String(seen.length));
  run(animations, COPY_SHIMMER_DELAY_MS + COPY_SHIMMER_SWEEP_MS, marker, () => {
    marker.removeAttribute(COPY_SHIMMER_ATTR);
    marker.removeAttribute('data-lines');
    marks.forEach((el, i) => MARK_PROPS.forEach((p, j) => {
      const [value, priority] = saved[i]![j]!;
      if (value) el.style.setProperty(p, value, priority);
      else el.style.removeProperty(p);
    }));
  });
}

function onCopy(event: Event): void {
  if (!enabled) return;
  try {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    // A field draws its own selection (and has no text rects in the page); a
    // contenteditable composer is being written in: neither shimmers.
    if (isEditable(event.target) || isEditable(document.activeElement)) return;
    const ranges: Range[] = [];
    for (let i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i));
    if (ranges.some((range) => isEditable(range.commonAncestorContainer))) return;
    // Another handler wrote the clipboard itself: shimmer only when what it
    // wrote is still the selection's text (the Inbox keeps a cut file name
    // whole), never for a Copy button's own text.
    if (event.defaultPrevented && !wroteTheSelection(event, selection)) return;
    const pieces: Piece[] = [];
    for (const range of ranges) if (!collectPieces(range, pieces)) return;
    if (pieces.length === 0) return;
    play(measurePieces(pieces), ranges[0]!.commonAncestorContainer, 'selection');
  } catch {
    endShimmer();
  }
}

function isEditable(node: unknown): boolean {
  const el = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return (el as HTMLElement).isContentEditable === true;
}

function wroteTheSelection(event: Event, selection: Selection): boolean {
  const data = (event as ClipboardEvent).clipboardData;
  if (!data) return false;
  const written = data.getData('text/plain');
  const squash = (text: string) => text.replace(/\s+/g, '');
  return written.length > 0 && squash(written) === squash(selection.toString());
}

// ---------------------------------------------------------------------------
// Geometry: the selection's text, line by line, in viewport coordinates.

interface Piece {
  node: Text;
  start: number;
  end: number;
}

/** The selected parts of the range's text nodes; false when there are too many. */
function collectPieces(range: Range, out: Piece[]): boolean {
  if (range.collapsed) return true;
  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) {
    out.push({ node: root as Text, start: range.startOffset, end: range.endOffset });
    return true;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  // Start at the range's start rather than the top of a long container.
  const first = range.startContainer;
  if (first.nodeType === Node.TEXT_NODE) {
    walker.currentNode = first;
    out.push({ node: first as Text, start: range.startOffset, end: first === range.endContainer ? range.endOffset : (first as Text).length });
  } else if (root.contains(first)) {
    walker.currentNode = first;
  }
  let visited = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++visited > MAX_TEXT_PIECES * 2 || out.length > MAX_TEXT_PIECES) return false;
    // Past the range's end: done. Before its start (an element start's earlier children): skip.
    if (range.comparePoint(node, 0) > 0) break;
    if (!range.intersectsNode(node)) continue;
    const text = node as Text;
    const start = text === range.startContainer ? range.startOffset : 0;
    const end = text === range.endContainer ? range.endOffset : text.length;
    if (end > start) out.push({ node: text, start, end });
    if (text === range.endContainer) break;
  }
  return out.length <= MAX_TEXT_PIECES;
}

interface Metrics {
  lineHeight: number;
  space: number;
  block: Element | null;
  unselectable: boolean;
}

function measurePieces(pieces: Piece[]): Array<{ rect: DOMRect; el: Element; block: Element | null; metrics?: Metrics }> {
  const cache = new Map<Element, Metrics>();
  const out: Array<{ rect: DOMRect; el: Element; block: Element | null; metrics?: Metrics }> = [];
  const range = document.createRange();
  for (const piece of pieces) {
    const el = piece.node.parentElement;
    if (!el) continue;
    let metrics = cache.get(el);
    if (!metrics) {
      metrics = metricsOf(el);
      cache.set(el, metrics);
    }
    // Text the browser does not select (line numbers) gets no highlight, so no light.
    if (metrics.unselectable) continue;
    range.setStart(piece.node, piece.start);
    range.setEnd(piece.node, piece.end);
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width >= 1 && rect.height >= 1) out.push({ rect, el, block: metrics.block, metrics });
    }
    if (out.length > MAX_SEGMENTS) return [];
  }
  return out;
}

let measureCanvas: CanvasRenderingContext2D | null | undefined;

function metricsOf(el: Element): Metrics {
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize) || 16;
  const lineHeight = parseFloat(style.lineHeight);
  const userSelect = style.userSelect || (style as unknown as Record<string, string>).webkitUserSelect;
  let space = fontSize * 0.25;
  try {
    if (measureCanvas === undefined) measureCanvas = document.createElement('canvas').getContext('2d');
    if (measureCanvas) {
      measureCanvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const width = measureCanvas.measureText(' ').width;
      if (width > 0) space = width;
    }
  } catch {
    // keep the estimate
  }
  let block: Element | null = el;
  while (block && block !== document.body) {
    const display = getComputedStyle(block).display;
    if (display && !display.startsWith('inline') && display !== 'contents') break;
    block = block.parentElement;
  }
  return { lineHeight: Number.isFinite(lineHeight) ? lineHeight : NaN, space, block, unselectable: userSelect === 'none' };
}

function engineOf(): Engine {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/Firefox\//.test(ua)) return 'gecko';
  if (/Chrome\/|Chromium\/|Edg\//.test(ua)) return 'blink';
  return 'webkit';
}

/**
 * Lines of the highlight as the engine paints it, never larger: Blink fills
 * each line box and joins the lines; WebKit joins the lines of a block and
 * runs a wrapped line to the block's edge; Gecko paints each line's text box
 * alone. A wrapped line's trailing space is highlighted in Blink and Gecko.
 */
function linesOf(rects: Array<{ rect: DOMRect; block: Element | null; metrics?: Metrics }>, mode: 'selection' | 'boxes'): Line[] {
  const engine = engineOf();
  const lines: Line[] = [];
  const sorted = [...rects].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  for (const { rect, block, metrics } of sorted) {
    let t = rect.top;
    let b = rect.bottom;
    if (mode === 'selection' && engine === 'blink' && metrics && metrics.lineHeight > rect.height) {
      const mid = (rect.top + rect.bottom) / 2;
      t = mid - metrics.lineHeight / 2;
      b = mid + metrics.lineHeight / 2;
    }
    const mid = (rect.top + rect.bottom) / 2;
    let line = lines.find((l) => l.block === block && mid > l.t && mid < l.b);
    if (!line) {
      line = { l: rect.left, r: rect.right, t, b, block, segs: [] };
      lines.push(line);
    }
    line.t = Math.min(line.t, t);
    line.b = Math.max(line.b, b);
    line.l = Math.min(line.l, rect.left);
    line.r = Math.max(line.r, rect.right);
    // Pieces of one line that touch (spans of syntax colour) become one.
    const seg = line.segs.find((s) => rect.left <= s.r + 1 && rect.right >= s.l - 1);
    if (seg) {
      seg.l = Math.min(seg.l, rect.left);
      seg.r = Math.max(seg.r, rect.right);
    } else {
      line.segs.push({ l: rect.left, r: rect.right, t: 0, b: 0 });
    }
    if (mode === 'selection' && metrics) (line as Line & { space?: number }).space = Math.max((line as Line & { space?: number }).space ?? 0, metrics.space);
  }
  lines.sort((a, b) => a.t - b.t);
  if (mode === 'selection') {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const next = lines[i + 1];
      const lastOfAll = !next;
      const rightmost = line.segs.reduce((a, s) => (s.r > a.r ? s : a), line.segs[0]!);
      if (!lastOfAll && engine === 'webkit' && line.block && next.block === line.block) {
        const box = contentRight(line.block);
        if (box > rightmost.r) rightmost.r = box;
      } else if (!lastOfAll) {
        // The newline or wrap space after the line's last character (Blink paints it a hair short of a space).
        rightmost.r += 0.95 * ((line as Line & { space?: number }).space ?? 0);
      }
      line.r = Math.max(line.r, rightmost.r);
      if (next && next.block === line.block && engine !== 'gecko') {
        const gap = next.t - line.b;
        // Blink's line boxes touch; WebKit fills the leading between a block's lines.
        if (gap > -2 && (engine === 'webkit' ? gap < Math.max(4, (next.b - next.t)) : gap < 1.5)) {
          line.b = next.t + 1;
        }
      }
    }
  }
  for (const line of lines) for (const seg of line.segs) {
    seg.t = line.t;
    seg.b = line.b;
  }
  return lines;
}

function contentRight(block: Element): number {
  const box = block.getBoundingClientRect();
  const style = getComputedStyle(block);
  return box.right - (parseFloat(style.borderRightWidth) || 0) - (parseFloat(style.paddingRight) || 0);
}

const CLIPS = new Set(['hidden', 'auto', 'scroll', 'clip']);

/** The part of the viewport the selection can be seen in: inside every clipping ancestor. */
function visibleArea(from: Node): Box {
  const area: Box = { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight };
  let el = from instanceof Element ? from : from.parentElement;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = getComputedStyle(el);
    if (CLIPS.has(style.overflowX) || CLIPS.has(style.overflowY)) {
      const box = el.getBoundingClientRect();
      const l = box.left + el.clientLeft;
      const t = box.top + el.clientTop;
      area.l = Math.max(area.l, l);
      area.t = Math.max(area.t, t);
      area.r = Math.min(area.r, l + (el.clientWidth || box.width));
      area.b = Math.min(area.b, t + (el.clientHeight || box.height));
    }
    el = el.parentElement;
  }
  return area;
}

/** False when something else (a header, a menu, a dialog) is drawn over the point. */
function onTop(x: number, y: number, el: Element): boolean {
  if (typeof document.elementFromPoint !== 'function') return true;
  const hit = document.elementFromPoint(x, y);
  if (!hit) return true;
  return hit === el || el.contains(hit) || hit.contains(el);
}

// ---------------------------------------------------------------------------
// The layer and its light.

/** The band leans this far from vertical, its top to the right. */
const SKEW_DEG = 24;

/**
 * The band's size and path for a shape `w` wide and `h` tall: a bright core
 * (full width at half its peak) about 23 % of the selection wide, at least
 * two and a half lines wide on a short one; the faint tail reaches twice
 * that each side. It starts and ends wholly off the shape, so it never pops.
 */
function sweepOf(w: number, h: number, lineHeight: number): { fwhm: number; half: number; slant: number; from: number; to: number } {
  const fwhm = Math.min(420, Math.max(0.23 * w, 2.5 * lineHeight));
  const half = 2 * fwhm;
  const slant = h * Math.tan((SKEW_DEG * Math.PI) / 180);
  return { fwhm, half, slant, from: -(half + slant / 2), to: w + half + slant / 2 };
}

/** The light's profile at `x` from the band's centre (1 at the centre): a core, a long faint skirt, no edge anywhere. */
function profileAt(x: number, fwhm: number, half: number): number {
  const s1 = fwhm / 2.3548;
  const s2 = 0.85 * fwhm;
  const skirt = 0.22;
  const core = (1 - skirt) * Math.exp((-x * x) / (2 * s1 * s1)) + skirt * Math.exp((-x * x) / (2 * s2 * s2));
  const u = Math.min(1, Math.max(0, (Math.abs(x) - 0.55 * half) / (0.45 * half)));
  return core * (1 - u * u * (3 - 2 * u));
}

function bandStops(alpha: number, fwhm: number, half: number): string {
  const stops: string[] = [];
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const x = -half + (2 * half * i) / n;
    stops.push(`rgb(0 0 0 / ${(profileAt(x, fwhm, half) * alpha).toFixed(4)}) ${((i / n) * 100).toFixed(2)}%`);
  }
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

function shapeMask(segs: Box[], ox: number, oy: number, w: number, h: number): string {
  // White where the light may fall: the segments, softened by well under a
  // pixel and kept inside them, so the light reaches the highlight's edge
  // (a wider feather leaves an unlit rim that reads as a border) and never
  // passes it. Touching segments overlap by a pixel: no seam between lines.
  const rects = segs
    .map((s) => `<rect x="${(s.l - ox).toFixed(2)}" y="${(s.t - oy).toFixed(2)}" width="${(s.r - s.l).toFixed(2)}" height="${(s.b - s.t).toFixed(2)}"/>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
    + `<defs><clipPath id="c">${rects}</clipPath>`
    + `<filter id="f" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="0.35"/></filter></defs>`
    + `<g clip-path="url(#c)"><g filter="url(#f)" fill="#fff">${rects}</g></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The outer top edges of the shape (not where a line sits under the one above), for the top feather. */
function topEdges(lines: Line[]): Box[] {
  const edges: Box[] = [];
  lines.forEach((line, i) => {
    const above = lines[i - 1];
    const covering = above && above.b >= line.t - 0.5 && above.block === line.block ? above.segs : [];
    for (const seg of line.segs) {
      let parts: Array<[number, number]> = [[seg.l, seg.r]];
      for (const c of covering) {
        parts = parts.flatMap(([l, r]) => [[l, Math.min(r, c.l)], [Math.max(l, c.r), r]] as Array<[number, number]>).filter(([l, r]) => r - l > 0.5);
      }
      for (const [l, r] of parts) edges.push({ l, r, t: line.t, b: line.t });
    }
  });
  return edges;
}

function setMask(el: HTMLElement, value: string, size?: string): void {
  el.style.setProperty('mask-image', value);
  el.style.setProperty('-webkit-mask-image', value);
  if (size) {
    el.style.setProperty('mask-size', size);
    el.style.setProperty('-webkit-mask-size', size);
  }
  el.style.setProperty('mask-repeat', 'no-repeat');
  el.style.setProperty('-webkit-mask-repeat', 'no-repeat');
}

/**
 * How the light shows on this highlight. Over a dark highlight (the selection
 * in a dark theme) a pale tint of its hue is laid on: the letters are light
 * already. Over a light one (the selection in a light theme, a yellow pending
 * mark) light would wash the dark letters grey, so the highlight deepens in
 * its own hue instead (`multiply`: dark letters stay dark).
 */
function toneOf(mode: 'selection' | 'boxes', el: Element): { deepen: boolean; color: string } {
  const lightTheme = document.documentElement.classList.contains('light');
  let base = 'var(--primary)';
  let deepen = lightTheme;
  if (mode === 'boxes') {
    const bg = getComputedStyle(el).backgroundColor;
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?/.exec(bg);
    const alpha = m ? (m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])) : 0;
    if (m && alpha > 0.05) {
      const lum = (0.2126 * +m[1]! + 0.7152 * +m[2]! + 0.0722 * +m[3]!) / 255;
      const seen = alpha * lum + (1 - alpha) * (lightTheme ? 0.95 : 0.08);
      deepen = seen > 0.45;
      base = `rgb(${m[1]} ${m[2]} ${m[3]})`;
    }
  }
  return {
    deepen,
    color: deepen
      ? `oklch(from ${base} 0.74 calc(c * 0.7) ${mode === 'boxes' ? 'calc(h - 12)' : 'h'} / 1)`
      : `oklch(from ${base} 0.93 0.05 h / 1)`,
  };
}

function play(rects: Array<{ rect: DOMRect; el: Element; block: Element | null; metrics?: Metrics }>, from: Node, mode: 'selection' | 'boxes'): void {
  endShimmer();
  if (rects.length === 0 || rects.length > MAX_SEGMENTS) return;
  if (typeof HTMLElement.prototype.animate !== 'function') return;
  const area = visibleArea(from);
  const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  // Read everything first (rects, styles, hit tests), then write once.
  const owners = new Map<Box, Element>();
  const lines = linesOf(rects.map((r) => ({ ...r, metrics: r.metrics })), mode);
  // A segment's owner for the hit test: its text's block (a line of syntax
  // spans is one segment; the point may land on any of them), else the element.
  rects.forEach(({ rect, el, block }) => {
    for (const line of lines) for (const seg of line.segs) {
      if (!owners.has(seg) && rect.left >= seg.l - 1 && rect.right <= seg.r + 40 && (rect.top + rect.bottom) / 2 > seg.t && (rect.top + rect.bottom) / 2 < seg.b) owners.set(seg, block ?? el);
    }
  });
  const visibleLines: Line[] = [];
  for (const line of lines) {
    const segs: Box[] = [];
    for (const seg of line.segs) {
      // Inward to whole device pixels: a row the highlight only half covers stays unlit (no hairline).
      const clipped = {
        l: Math.ceil(Math.max(seg.l, area.l) * dpr) / dpr,
        r: Math.floor(Math.min(seg.r, area.r) * dpr) / dpr,
        t: Math.ceil(Math.max(seg.t, area.t) * dpr) / dpr,
        b: Math.floor(Math.min(seg.b, area.b) * dpr) / dpr,
      };
      if (clipped.r - clipped.l < 1 || clipped.b - clipped.t < 1) continue;
      const owner = owners.get(seg);
      const cx = (clipped.l + clipped.r) / 2;
      const cy = (clipped.t + clipped.b) / 2;
      if (owner && !onTop(cx, cy, owner)) continue;
      segs.push(clipped);
    }
    if (segs.length) visibleLines.push({ ...line, t: Math.max(line.t, area.t), b: Math.min(line.b, area.b), segs });
  }
  const segs = visibleLines.flatMap((l) => l.segs);
  if (segs.length === 0 || segs.length > MAX_SEGMENTS) return;
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const { deepen: light, color } = toneOf(mode, rects[0]!.el);
  const lineHeight = Math.max(...visibleLines.map((l) => l.b - l.t));

  const ox = Math.floor(Math.min(...segs.map((s) => s.l)));
  const oy = Math.floor(Math.min(...segs.map((s) => s.t)));
  const w = Math.ceil(Math.max(...segs.map((s) => s.r))) - ox;
  const h = Math.ceil(Math.max(...segs.map((s) => s.b))) - oy;

  const layer = document.createElement('div');
  layer.setAttribute(COPY_SHIMMER_ATTR, reduced ? 'reduced' : 'sweep');
  layer.setAttribute('data-lines', String(visibleLines.length));
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'fixed',
    left: `${ox}px`,
    top: `${oy}px`,
    width: `${w}px`,
    height: `${h}px`,
    pointerEvents: 'none',
    userSelect: 'none',
    overflow: 'hidden',
    zIndex: '2147483000',
    contain: 'strict',
    mixBlendMode: light ? 'multiply' : 'normal',
  } satisfies Partial<CSSStyleDeclaration>);
  setMask(layer, shapeMask(segs, ox, oy, w, h), '100% 100%');

  const animations: Animation[] = [];
  if (reduced) {
    const flat = document.createElement('div');
    Object.assign(flat.style, { position: 'absolute', inset: '0', background: color, opacity: '0' });
    layer.appendChild(flat);
    document.body.appendChild(layer);
    animations.push(flat.animate(
      [{ opacity: 0 }, { opacity: light ? 0.32 : 0.13, offset: 0.3 }, { opacity: 0 }],
      { duration: COPY_SHIMMER_REDUCED_MS, easing: 'ease-out', fill: 'both' },
    ));
  } else {
    const skew = SKEW_DEG;
    const { fwhm, half, from, to } = sweepOf(w, h, lineHeight);
    const track = (peak: number, width: number, profileWidth: number): HTMLElement => {
      const t = document.createElement('div');
      Object.assign(t.style, { position: 'absolute', left: '0', top: '0', height: '100%', width: `${2 * width}px`, willChange: 'transform' });
      // A little brighter toward the top of the shape.
      setMask(t, 'linear-gradient(to bottom, #000, rgb(0 0 0 / 0.72))');
      const band = document.createElement('div');
      Object.assign(band.style, { position: 'absolute', inset: '0', background: color, transform: `skewX(${-skew}deg)` });
      setMask(band, bandStops(peak, profileWidth, width));
      t.appendChild(band);
      return t;
    };
    const main = track(light ? 0.3 : 0.22, half, fwhm);
    layer.appendChild(main);
    const tracks: Array<[HTMLElement, number]> = [[main, half]];
    // The top edge catches a little more light as the band passes: a soft
    // feather that fades downward, with no line of its own.
    const edges = topEdges(visibleLines);
    if (edges.length && !light) {
      const sheen = document.createElement('div');
      Object.assign(sheen.style, { position: 'absolute', inset: '0' });
      const px = 12;
      const layers = edges.map((e) => `linear-gradient(to bottom, rgb(0 0 0 / 0.55), #000 3px, rgb(0 0 0 / 0.6) 5.5px, rgb(0 0 0 / 0.25) 8.5px, transparent ${px}px) ${(e.l - ox).toFixed(1)}px ${(e.t - oy).toFixed(1)}px / ${(e.r - e.l).toFixed(1)}px ${px}px no-repeat`).join(', ');
      sheen.style.setProperty('mask', layers);
      sheen.style.setProperty('-webkit-mask', layers);
      const sheenHalf = 1.6 * half;
      const st = track(0.08, sheenHalf, 1.8 * fwhm);
      sheen.appendChild(st);
      layer.appendChild(sheen);
      tracks.push([st, sheenHalf]);
    }
    document.body.appendChild(layer);
    for (const [t, width] of tracks) {
      animations.push(t.animate(
        [{ transform: `translateX(${from - width}px)` }, { transform: `translateX(${to - width}px)` }],
        { duration: COPY_SHIMMER_SWEEP_MS, delay: COPY_SHIMMER_DELAY_MS, easing: 'linear', fill: 'both' },
      ));
    }
  }

  run(animations, reduced ? COPY_SHIMMER_REDUCED_MS : COPY_SHIMMER_DELAY_MS + COPY_SHIMMER_SWEEP_MS, layer, () => layer.remove());
}

/** Ends the effect when its animations finish (or a moment after, whatever happens), and on scroll, resize, a press or the page hiding. */
function run(animations: Animation[], total: number, owner: Element, cleanup: () => void): void {
  let ended = false;
  const timer = window.setTimeout(() => stop(), total + 400);
  const stop = () => {
    if (ended) return;
    ended = true;
    window.clearTimeout(timer);
    window.removeEventListener('scroll', stop, true);
    window.removeEventListener('resize', stop);
    window.removeEventListener('pointerdown', stop, true);
    document.removeEventListener('visibilitychange', stop);
    for (const a of animations) {
      try {
        a.cancel();
      } catch {
        // already gone
      }
    }
    try {
      cleanup();
    } catch {
      // nothing more to undo
    }
    if (playing?.owner === owner) playing = null;
  };
  // The light is fixed to the viewport: a scroll would leave it behind, so it ends.
  window.addEventListener('scroll', stop, { capture: true, passive: true });
  window.addEventListener('resize', stop);
  window.addEventListener('pointerdown', stop, { capture: true, passive: true });
  document.addEventListener('visibilitychange', stop);
  playing = { owner, end: stop };
  Promise.all(animations.map((a) => a.finished)).then(stop, stop);
}

function endShimmer(): void {
  playing?.end();
  playing = null;
}
