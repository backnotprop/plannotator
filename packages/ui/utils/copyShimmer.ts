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
 * Nothing is written to the page during the copy event: the browser turns the
 * selection into the clipboard's text after the handlers return, so a node
 * added then could be copied with it. The handler only checks the copy and
 * keeps copies of the selection's ranges; the measuring and the layer come in
 * the next animation frame, the band's start delay shortened by the wait. So
 * the band starts 75 ms after the copy when the frame comes within 75 ms (as
 * it does on a page that is not busy); a frame 75 to 275 ms late starts the
 * whole 200 ms sweep at once, so the band starts late; a frame later than
 * that plays nothing.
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

interface Seg extends Box {
  /** The element whose hit test says the piece is not covered (its text's block). */
  owner?: Element;
}

interface Line extends Box {
  /** The block the line's text sits in: lines of one block join into one surface. */
  block: Element | null;
  segs: Seg[];
  /** The widest space on the line (the newline or wrap space the engine highlights after it). */
  space?: number;
}

interface Measured {
  rect: DOMRect;
  el: Element;
  block: Element | null;
  metrics?: Metrics;
}

/** Marks the layer while it plays (and names its geometry for tests). */
export const COPY_SHIMMER_ATTR = 'data-pn-copy-shimmer';

/** The band starts this long after the copy... */
export const COPY_SHIMMER_DELAY_MS = 75;
/** ...and crosses the whole selection, its soft tails included, in this long (linear). */
export const COPY_SHIMMER_SWEEP_MS = 200;
/** Reduced motion: one even brighten that settles in this long. */
export const COPY_SHIMMER_REDUCED_MS = 300;

/*
 * Caps, so a select-all costs little: a long page plays nothing, a mid-size
 * one (under the early caps) plays over the part that is on screen when that
 * is at most MAX_SEGMENTS line pieces. The early ones bound the work before anything is merged: at most twice
 * MAX_TEXT_PIECES text nodes walked, MAX_TEXT_CHARS characters measured (one
 * long <pre> is one text node), MAX_RECTS client rects. The last is the one a
 * person sees: the visible line pieces after a line's touching rects (the
 * spans of syntax colour) are merged into one.
 */
/** More text pieces than this (about ten syntax tokens a line over 200 lines) and the copy plays nothing. */
const MAX_TEXT_PIECES = 2000;
/** More selected characters than this and the copy plays nothing. */
const MAX_TEXT_CHARS = 40_000;
/** More client rects than this, before merging, and the copy plays nothing. */
const MAX_RECTS = 2000;
/** More visible line pieces than this, after merging per line, and the copy plays nothing. */
const MAX_SEGMENTS = 200;

/** The host turned the shimmer on (`configurePlannotatorUI({ copyShimmer })`). */
let hostOn = false;
/** The person's switch (Settings' "Copy shimmer", `followCopyShimmerSetting`): on unless turned off. */
let personOn = true;
/** Both: the shimmer plays only while this is true. */
let enabled = false;
let listening = false;
let playing: { end: () => void } | null = null;
/** A copy's light waiting for its frame (a newer copy, or turning it off, cancels it). */
let pending: { cancel: () => void } | null = null;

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
  } else if (!on) {
    if (listening) window.removeEventListener('copy', onCopy);
    listening = false;
    pending?.cancel();
    pending = null;
    endShimmer();
  }
}

/** Whether the shimmer plays now: the host turned it on and the person has not turned it off. */
export function getCopyShimmer(): boolean {
  return enabled;
}

/** Whether the host turned the shimmer on, whatever the person's switch says (Settings shows the switch only then). */
export function getCopyShimmerOffered(): boolean {
  return hostOn;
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
  if (!enabled || !elements || elements.length === 0 || elements.length > MAX_RECTS) return;
  try {
    // Called inside the copy event: keep the list, draw in the next frame.
    const marks = Array.from(elements);
    later(now(), (copiedAt) => {
      const connected = marks.filter((el) => el.isConnected);
      const rects: Measured[] = [];
      for (const el of connected) {
        for (const rect of Array.from(el.getClientRects())) if (rect.width >= 1 && rect.height >= 1) rects.push({ rect, el, block: null });
        if (rects.length > MAX_RECTS) return;
      }
      if (rects.length === 0) return;
      if (prefersReducedMotion()) play(rects, connected[0]!, 'boxes', copiedAt);
      else playUnderMarks(connected.filter((el): el is HTMLElement => el instanceof HTMLElement), rects, connected[0]!, copiedAt);
    });
  } catch {
    // Nothing was written: the light is decoration.
  }
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

/**
 * Runs `job` in the next animation frame, out of the copy event (see the top
 * of this file). A newer copy replaces a job still waiting; a frame that comes
 * after the light would have ended (a tab hidden at once) plays nothing; a
 * throw ends whatever the job had started.
 */
function later(copiedAt: number, job: (copiedAt: number) => void): void {
  pending?.cancel();
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    pending = null;
    if (!enabled || now() - copiedAt > COPY_SHIMMER_DELAY_MS + COPY_SHIMMER_SWEEP_MS) return;
    try {
      job(copiedAt);
    } catch {
      endShimmer();
    }
  };
  if (typeof window.requestAnimationFrame === 'function') {
    const id = window.requestAnimationFrame(go);
    pending = { cancel: () => { done = true; window.cancelAnimationFrame?.(id); } };
  } else {
    const id = window.setTimeout(go, 0);
    pending = { cancel: () => { done = true; window.clearTimeout(id); } };
  }
}

/** The band's start delay, less the time already gone since the copy, so the light starts when it always did. */
function delaySince(copiedAt: number): number {
  return Math.max(0, COPY_SHIMMER_DELAY_MS - (now() - copiedAt));
}

const MARK_PROPS = ['background-image', 'background-attachment', 'background-repeat', 'background-size', 'background-position'] as const;

function playUnderMarks(candidates: HTMLElement[], rects: Measured[], from: Node, copiedAt: number): void {
  endShimmer();
  if (candidates.length === 0 || typeof HTMLElement.prototype.animate !== 'function') return;
  const area = visibleArea(from);
  const visible = rects.filter(({ rect: r }) => r.right > area.l && r.left < area.r && r.bottom > area.t && r.top < area.b);
  if (visible.length === 0) return;
  // The cap counts what the light covers: a line's touching rects (one per mark) are one piece.
  const lines = linesOf(visible, 'boxes');
  if (lines.reduce((n, line) => n + line.segs.length, 0) > MAX_SEGMENTS) return;
  // Only the marks the light can be seen on are restyled and animated: a long
  // highlight scrolled mostly out of view (one mark per syntax token) costs
  // what the screen shows.
  const shown = new Set(visible.map(({ el }) => el));
  const marks = candidates.filter((el) => shown.has(el));
  if (marks.length === 0) return;
  const seen = visible.map(({ rect }) => rect);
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
  const marker = marks[0]!;
  const delay = delaySince(copiedAt);
  // The undo is registered before the first write: a throw from here on gives every mark its style back.
  const { animations, settle } = begin(delay + COPY_SHIMMER_SWEEP_MS, () => {
    marker.removeAttribute(COPY_SHIMMER_ATTR);
    marker.removeAttribute('data-lines');
    marks.forEach((el, i) => MARK_PROPS.forEach((p, j) => {
      const [value, priority] = saved[i]![j]!;
      if (value) el.style.setProperty(p, value, priority);
      else el.style.removeProperty(p);
    }));
  });
  marker.setAttribute(COPY_SHIMMER_ATTR, 'marks');
  marker.setAttribute('data-lines', String(lines.length));
  marks.forEach((el) => {
    el.style.setProperty('background-image', image);
    el.style.setProperty('background-attachment', 'fixed');
    el.style.setProperty('background-repeat', 'no-repeat');
    el.style.setProperty('background-size', `${boxW}px ${h}px`);
    el.style.setProperty('background-position', `${x0 - boxW / 2 + ox}px ${oy}px`);
    animations.push(el.animate(
      [{ backgroundPosition: `${x0 - boxW / 2 + ox}px ${oy}px` }, { backgroundPosition: `${x1 - boxW / 2 + ox}px ${oy}px` }],
      { duration: COPY_SHIMMER_SWEEP_MS, delay, easing: 'linear', fill: 'both' },
    ));
  });
  settle();
}

function onCopy(event: Event): void {
  if (!enabled) return;
  try {
    // Reads only: nothing here writes to the page (see the top of this file).
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    // A field draws its own selection (and has no text rects in the page); a
    // contenteditable composer is being written in: neither shimmers.
    if (isEditable(event.target) || isEditable(document.activeElement)) return;
    const ranges: Range[] = [];
    for (let i = 0; i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i).cloneRange());
    if (ranges.some((range) => isEditable(range.commonAncestorContainer))) return;
    // Another handler wrote the clipboard itself: shimmer only when what it
    // wrote is still the selection's text (the Inbox keeps a cut file name
    // whole), never for a Copy button's own text. The clipboard is readable
    // only now, inside the event.
    if (event.defaultPrevented && !wroteTheSelection(event, selection)) return;
    later(now(), (copiedAt) => {
      const pieces: Piece[] = [];
      const count = { chars: 0 };
      for (const range of ranges) if (!collectPieces(range, pieces, count)) return;
      if (pieces.length === 0) return;
      play(measurePieces(pieces), ranges[0]!.commonAncestorContainer, 'selection', copiedAt);
    });
  } catch {
    // Nothing was written: the light is decoration.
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

/** The selected parts of the range's text nodes; false when there are too many, or too many characters. */
function collectPieces(range: Range, out: Piece[], count: { chars: number }): boolean {
  if (range.collapsed) return true;
  const root = range.commonAncestorContainer;
  const push = (piece: Piece) => {
    out.push(piece);
    count.chars += piece.end - piece.start;
  };
  if (root.nodeType === Node.TEXT_NODE) {
    push({ node: root as Text, start: range.startOffset, end: range.endOffset });
    return count.chars <= MAX_TEXT_CHARS;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  // Start at the range's start rather than the top of a long container.
  const first = range.startContainer;
  if (first.nodeType === Node.TEXT_NODE) {
    walker.currentNode = first;
    push({ node: first as Text, start: range.startOffset, end: first === range.endContainer ? range.endOffset : (first as Text).length });
  } else if (root.contains(first)) {
    walker.currentNode = first;
  }
  let visited = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++visited > MAX_TEXT_PIECES * 2 || out.length > MAX_TEXT_PIECES || count.chars > MAX_TEXT_CHARS) return false;
    // Past the range's end: done. Before its start (an element start's earlier children): skip.
    if (range.comparePoint(node, 0) > 0) break;
    if (!range.intersectsNode(node)) continue;
    const text = node as Text;
    const start = text === range.startContainer ? range.startOffset : 0;
    const end = text === range.endContainer ? range.endOffset : text.length;
    if (end > start) push({ node: text, start, end });
    if (text === range.endContainer) break;
  }
  return out.length <= MAX_TEXT_PIECES && count.chars <= MAX_TEXT_CHARS;
}

interface Metrics {
  lineHeight: number;
  space: number;
  block: Element | null;
  unselectable: boolean;
}

/** The pieces' client rects; none when there are more than MAX_RECTS (merging comes later, in `linesOf`). */
function measurePieces(pieces: Piece[]): Measured[] {
  const caches: MetricCaches = { metrics: new Map(), blocks: new Map(), spaces: new Map() };
  const out: Measured[] = [];
  const range = document.createRange();
  for (const piece of pieces) {
    const el = piece.node.parentElement;
    if (!el) continue;
    let metrics = caches.metrics.get(el);
    if (!metrics) {
      metrics = metricsOf(el, caches);
      caches.metrics.set(el, metrics);
    }
    // Text the browser does not select (line numbers) gets no highlight, so no light.
    if (metrics.unselectable) continue;
    range.setStart(piece.node, piece.start);
    range.setEnd(piece.node, piece.end);
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width >= 1 && rect.height >= 1) out.push({ rect, el, block: metrics.block, metrics });
    }
    if (out.length > MAX_RECTS) return [];
  }
  return out;
}

interface MetricCaches {
  metrics: Map<Element, Metrics>;
  /** Each element's block (a line of syntax spans asks for its line once). */
  blocks: Map<Element, Element | null>;
  /** A space's width per font. */
  spaces: Map<string, number>;
}

let measureCanvas: CanvasRenderingContext2D | null | undefined;

function metricsOf(el: Element, caches: MetricCaches): Metrics {
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize) || 16;
  const lineHeight = parseFloat(style.lineHeight);
  const userSelect = style.userSelect || (style as unknown as Record<string, string>).webkitUserSelect;
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  let space = caches.spaces.get(font);
  if (space === undefined) {
    space = fontSize * 0.25;
    try {
      if (measureCanvas === undefined) measureCanvas = document.createElement('canvas').getContext('2d');
      if (measureCanvas) {
        measureCanvas.font = font;
        const width = measureCanvas.measureText(' ').width;
        if (width > 0) space = width;
      }
    } catch {
      // keep the estimate
    }
    caches.spaces.set(font, space);
  }
  return { lineHeight: Number.isFinite(lineHeight) ? lineHeight : NaN, space, block: blockOf(el, caches.blocks), unselectable: userSelect === 'none' };
}

/** The nearest ancestor (or `el`) that is not inline: the box the line's highlight belongs to. */
function blockOf(el: Element, cache: Map<Element, Element | null>): Element | null {
  const walked: Element[] = [];
  let block: Element | null = el;
  while (block && block !== document.body) {
    if (cache.has(block)) {
      block = cache.get(block)!;
      break;
    }
    walked.push(block);
    const display = getComputedStyle(block).display;
    if (display && !display.startsWith('inline') && display !== 'contents') break;
    block = block.parentElement;
  }
  for (const e of walked) cache.set(e, block);
  return block;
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
function linesOf(rects: Measured[], mode: 'selection' | 'boxes'): Line[] {
  const engine = engineOf();
  const lines: Line[] = [];
  // reach[i]: the largest bottom (furthest down) of lines[0..i]. Searching
  // back, once it is at or above a rect's middle no line from there back can
  // hold the rect (a line holds it only when its bottom is below the middle):
  // stop there. The result is the same as searching every line.
  const reach: number[] = [];
  const sorted = [...rects].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  for (const { rect, el, block, metrics } of sorted) {
    let t = rect.top;
    let b = rect.bottom;
    if (mode === 'selection' && engine === 'blink' && metrics && metrics.lineHeight > rect.height) {
      const mid = (rect.top + rect.bottom) / 2;
      t = mid - metrics.lineHeight / 2;
      b = mid + metrics.lineHeight / 2;
    }
    const mid = (rect.top + rect.bottom) / 2;
    // Sorted by top, so the line is almost always the last one: search from the end.
    let line: Line | undefined;
    let at = -1;
    for (let i = lines.length - 1; i >= 0 && reach[i]! > mid; i--) {
      const l = lines[i]!;
      if (l.block === block && mid > l.t && mid < l.b) {
        line = l;
        at = i;
        break;
      }
    }
    if (!line) {
      line = { l: rect.left, r: rect.right, t, b, block, segs: [] };
      lines.push(line);
      at = lines.length - 1;
      reach.push(Math.max(reach[at - 1] ?? -Infinity, b));
    }
    line.t = Math.min(line.t, t);
    line.b = Math.max(line.b, b);
    // reach never falls along the list: raise it from this line on while it is below the line's new bottom.
    for (let j = at; j < reach.length && reach[j]! < line.b; j++) reach[j] = line.b;
    line.l = Math.min(line.l, rect.left);
    line.r = Math.max(line.r, rect.right);
    // Pieces of one line that touch (spans of syntax colour) become one.
    const seg = line.segs.find((s) => rect.left <= s.r + 1 && rect.right >= s.l - 1);
    if (seg) {
      seg.l = Math.min(seg.l, rect.left);
      seg.r = Math.max(seg.r, rect.right);
    } else {
      // The hit test asks about the text's block (a line of syntax spans is one piece; the point may land on any of them).
      line.segs.push({ l: rect.left, r: rect.right, t: 0, b: 0, owner: block ?? el });
    }
    if (mode === 'selection' && metrics) line.space = Math.max(line.space ?? 0, metrics.space);
  }
  lines.sort((a, b) => a.t - b.t);
  if (mode === 'selection') {
    const rights = new Map<Element, number>();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const next = lines[i + 1];
      const lastOfAll = !next;
      const rightmost = line.segs.reduce((a, s) => (s.r > a.r ? s : a), line.segs[0]!);
      if (!lastOfAll && engine === 'webkit' && line.block && next.block === line.block) {
        let box = rights.get(line.block);
        if (box === undefined) rights.set(line.block, (box = contentRight(line.block)));
        if (box > rightmost.r) rightmost.r = box;
      } else if (!lastOfAll) {
        // The newline or wrap space after the line's last character (Blink paints it a hair short of a space).
        rightmost.r += 0.95 * (line.space ?? 0);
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

function play(rects: Measured[], from: Node, mode: 'selection' | 'boxes', copiedAt: number): void {
  endShimmer();
  if (rects.length === 0 || rects.length > MAX_RECTS) return;
  if (typeof HTMLElement.prototype.animate !== 'function') return;
  const area = visibleArea(from);
  const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  // Read everything first (rects, styles, hit tests), then write once.
  const lines = linesOf(rects, mode);
  const inView: Array<{ line: Line; segs: Seg[] }> = [];
  let count = 0;
  for (const line of lines) {
    const segs: Seg[] = [];
    for (const seg of line.segs) {
      // Inward to whole device pixels: a row the highlight only half covers stays unlit (no hairline).
      const clipped: Seg = {
        l: Math.ceil(Math.max(seg.l, area.l) * dpr) / dpr,
        r: Math.floor(Math.min(seg.r, area.r) * dpr) / dpr,
        t: Math.ceil(Math.max(seg.t, area.t) * dpr) / dpr,
        b: Math.floor(Math.min(seg.b, area.b) * dpr) / dpr,
        owner: seg.owner,
      };
      if (clipped.r - clipped.l < 1 || clipped.b - clipped.t < 1) continue;
      segs.push(clipped);
    }
    count += segs.length;
    // The cap is on the merged pieces the light would cover, counted before any hit test.
    if (count > MAX_SEGMENTS) return;
    if (segs.length) inView.push({ line, segs });
  }
  const visibleLines: Line[] = [];
  for (const { line, segs: candidates } of inView) {
    // Something drawn over either end or the middle of a piece (a header, a
    // menu, a popover over part of a line): that piece gets no light.
    const segs = candidates.filter((seg) => {
      if (!seg.owner) return true;
      const y = (seg.t + seg.b) / 2;
      const inset = Math.min(1, (seg.r - seg.l) / 4);
      return [seg.l + inset, (seg.l + seg.r) / 2, seg.r - inset].every((x) => onTop(x, y, seg.owner!));
    });
    if (segs.length) visibleLines.push({ ...line, t: Math.max(line.t, area.t), b: Math.min(line.b, area.b), segs });
  }
  const segs: Box[] = visibleLines.flatMap((l) => l.segs);
  if (segs.length === 0) return;
  const reduced = prefersReducedMotion();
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
  // Safari and WKWebView may ignore the unprefixed one: the layer is never part of a selection.
  layer.style.setProperty('-webkit-user-select', 'none');
  setMask(layer, shapeMask(segs, ox, oy, w, h), '100% 100%');

  const delay = delaySince(copiedAt);
  // The undo is registered before the layer goes into the page: a throw from here on takes it out again.
  const { animations, settle } = begin(reduced ? COPY_SHIMMER_REDUCED_MS : delay + COPY_SHIMMER_SWEEP_MS, () => layer.remove());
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
        { duration: COPY_SHIMMER_SWEEP_MS, delay, easing: 'linear', fill: 'both' },
      ));
    }
  }
  settle();
}

/**
 * Starts an effect: from now on `endShimmer` (a newer copy, the switch, a
 * throw) and its own end run `cleanup` and cancel the animations pushed to the
 * returned list. Call it before the first write to the page. It ends a moment
 * after `total` whatever happens, and on scroll, resize, a press or the page
 * hiding; `settle()`, called once they are all pushed, ends it as soon as they finish.
 */
function begin(total: number, cleanup: () => void): { animations: Animation[]; settle: () => void } {
  const animations: Animation[] = [];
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
    if (playing?.end === stop) playing = null;
  };
  // The light is fixed to the viewport: a scroll would leave it behind, so it ends.
  window.addEventListener('scroll', stop, { capture: true, passive: true });
  window.addEventListener('resize', stop);
  window.addEventListener('pointerdown', stop, { capture: true, passive: true });
  document.addEventListener('visibilitychange', stop);
  playing = { end: stop };
  return {
    animations,
    // Ends as soon as every animation has finished (or one was cancelled).
    settle: () => void Promise.all(animations.map((a) => a.finished)).then(stop, stop),
  };
}

function endShimmer(): void {
  playing?.end();
  playing = null;
}
