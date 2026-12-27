/**
 * Syntax highlighting for markdown fences and suggestion snippets.
 *
 * There is exactly ONE highlighter in the app: the Shiki instance
 * `@pierre/diffs` already runs for the code-review diff pane
 * (`getSharedHighlighter`, driven by Shiki's JavaScript regex engine). Reusing
 * it rather than standing up a second one buys three things:
 *
 *   - Fences render in the SAME resolved theme as the diff pane, so a code
 *     block and a diff hunk finally agree about what "Kanagawa Wave" looks
 *     like. See `./syntaxTheme.ts`.
 *   - Zero added bundle weight. Pierre imports Shiki's full bundle, so every
 *     grammar and theme is already inlined; a separate fine-grained highlighter
 *     would have duplicated a subset of what is already there.
 *   - Every language Shiki bundles, not a hand-curated shortlist.
 *
 * The API is deliberately imperative (`applyHighlight(el, ...)`) because that is
 * exactly the shape the removed `hljs.highlightElement(el)` had. The annotation
 * layer reaches into these `<code>` elements to wrap `<mark>`s and to restore
 * plain text afterwards, so keeping the DOM contract identical keeps that code
 * working untouched.
 *
 * Language-less fences are never highlighted and never guessed at — see #1212.
 * There is no auto-detection anywhere in this module.
 */

import { connectCustomSyntaxThemes, type CustomSyntaxPierre } from './customSyntaxThemes';
import { escapeHtml, themedLinesToHtml, tokenizeInFull, tokenStyle, type ThemedTokenish } from './codeHighlightHtml';

type PierreModule = typeof import('@pierre/diffs');

/**
 * Structural class on every fenced-code `<code>` element.
 *
 * `blockTargeting`, the vim navigation layer and the print stylesheet all
 * address code blocks through `pre > code.pn-code`. It used to be `.hljs`,
 * which named a library the app no longer ships; the hook itself is unchanged,
 * only the name is. The `language-*` class alongside it is still how
 * `blockTargeting` reads a block's language back out of the DOM.
 */
export const CODE_BLOCK_CLASS = 'pn-code';

export function codeBlockClassName(language?: string): string {
  return `${CODE_BLOCK_CLASS} font-mono${language ? ` language-${language}` : ''}`;
}

/**
 * Code wraps its long lines, but a row laid out as a grid (a box-drawing
 * diagram, a `+---+` box, space-aligned columns) is unreadable once it wraps.
 * So a code box is never narrower than its widest such row: those rows stay
 * whole and scroll sideways when the view is narrower, and every other line
 * wraps at the box's edge.
 *
 * Signals: any box-drawing or block-element character, a tab between two
 * words, or a run of two or more spaces between two words (column alignment).
 * A double space after sentence punctuation is prose, not alignment, and
 * leading indentation is never interior, so ordinary code still wraps.
 */
const ALIGNED_ROW = /[\u2500-\u259F]|\S\t+\S|[^\s.!?] {2,}\S/;

/** A longer line is text or minified code whatever spaces it holds, so it always wraps. */
const ALIGNED_ROW_MAX_CHARS = 1000;

const TWO_COLUMNS_WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Emoji_Presentation}/u;

function columnsOf(row: string, tabSize: number): number {
  let columns = 0;
  for (const char of row) {
    if (char === '\t') columns += tabSize - (columns % tabSize);
    else columns += TWO_COLUMNS_WIDE.test(char) ? 2 : 1;
  }
  return columns;
}

/** The width in characters of the widest grid row in `content`, 0 when it has none. `tabSize`: the view's CSS `tab-size`. */
export function alignedColumns(content: string, tabSize = 8): number {
  let widest = 0;
  let start = 0;
  while (start < content.length) {
    let end = content.indexOf('\n', start);
    if (end === -1) end = content.length;
    if (end - start <= ALIGNED_ROW_MAX_CHARS) {
      const row = content.slice(start, end).trimEnd();
      if (ALIGNED_ROW.test(row)) widest = Math.max(widest, columnsOf(row, tabSize));
    }
    start = end + 1;
  }
  return widest;
}

/** A fence's style: its text is at least as wide as its widest grid row. */
export function codeBlockStyle(content: string): { boxSizing: 'content-box'; minWidth: string } | undefined {
  const columns = alignedColumns(content);
  return columns > 0 ? { boxSizing: 'content-box', minWidth: `${columns}ch` } : undefined;
}

let pierre: PierreModule | undefined;
let pierreLoad: Promise<PierreModule | undefined> | undefined;

/** `${lang} ${theme}` pairs attached to the shared highlighter. */
const ready = new Set<string>();
/** Pairs the highlighter refused (unknown grammar or theme), with the error it gave. Never retried. */
const rejected = new Map<string, unknown>();
const inflight = new Map<string, Promise<boolean>>();

/**
 * Fence labels Shiki does not know, each to the grammar of the language it
 * names. Shiki knows none of these keys, so a fence that is coloured with its
 * own label keeps that grammar; any other unknown label stays plain.
 */
const FENCE_LANGUAGE_ALIASES: ReadonlyMap<string, string> = new Map([
  ['patch', 'diff'],
  ['env', 'dotenv'],
  ['postgresql', 'sql'],
  ['mysql', 'sql'],
  ['gradle', 'groovy'],
  ['hpp', 'cpp'],
]);

/** The grammar `lang` is highlighted with: its alias when it has one, else itself. */
export function fenceGrammar(lang: string): string {
  return FENCE_LANGUAGE_ALIASES.get(lang) ?? lang;
}

const pairKey = (lang: string, theme: string) => `${fenceGrammar(lang)} ${theme}`;

function loadPierre(): Promise<PierreModule | undefined> {
  pierreLoad ??= import('@pierre/diffs').then(
    (mod) => {
      pierre = mod;
      return mod;
    },
    () => undefined,
  );
  return pierreLoad;
}

/**
 * Highlighted markup for `code`, or `null` when it cannot be produced right now
 * (highlighter not loaded yet, grammar/theme not attached yet, or the tokens do
 * not reconstruct the input exactly).
 *
 * Synchronous by design: once a (lang, theme) pair is attached, every later
 * block using it highlights during the same tick, so there is no flicker on
 * cached highlights.
 */
export function highlightToHtml(code: string, lang: string, theme: string): string | null {
  const lines = themedLines(code, lang, theme);
  if (!lines) return null;
  return themedLinesToHtml(lines, code);
}

/** Shiki's tokens for `code`, or null when the pair is not attached (or the tokenizer threw). */
function themedLines(code: string, lang: string, theme: string): ThemedTokenish[][] | null {
  const mod = pierre;
  lang = fenceGrammar(lang);
  if (!mod || !ready.has(pairKey(lang, theme))) return null;
  const highlighter = mod.getHighlighterIfLoaded();
  if (!highlighter) {
    // The shared highlighter was disposed out from under us; everything we
    // believed was attached is gone with it.
    ready.clear();
    return null;
  }
  try {
    return tokenizeInFull((tokenizeTimeLimit) => highlighter.codeToTokens(code, { lang, theme, tokenizeTimeLimit }).tokens as ThemedTokenish[][]);
  } catch {
    ready.delete(pairKey(lang, theme));
    return null;
  }
}

/** One styled stretch of a highlighted string: `code.slice(start, end)` drawn in `style`. */
export interface HighlightRun {
  start: number;
  end: number;
  style: string;
}

/**
 * `highlightToHtml` as data: the styled runs over `code`, by offset, or null
 * under the same conditions. For a renderer that lays its own marks over the
 * colours (the config-file diff view), where an HTML string cannot be split.
 * Unstyled text has no run.
 */
export function highlightToRuns(code: string, lang: string, theme: string): HighlightRun[] | null {
  const lines = themedLines(code, lang, theme);
  if (!lines) return null;
  const runs: HighlightRun[] = [];
  let at = 0;
  let plain = '';
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) {
      at += 1;
      plain += '\n';
    }
    for (const token of lines[i]!) {
      const style = tokenStyle(token);
      if (style) runs.push({ start: at, end: at + token.content.length, style });
      at += token.content.length;
      plain += token.content;
    }
  }
  // The same invariant as highlightToHtml: offsets must name the source's own characters.
  return plain === code ? runs : null;
}

/**
 * Attach `lang` + `theme` to the shared highlighter. Resolves `false` for
 * grammars or themes Shiki does not know, which is a normal outcome for a fence
 * tagged with something made up: that block simply stays plain.
 */
export function ensureHighlight(lang: string, theme: string): Promise<boolean> {
  lang = fenceGrammar(lang);
  const key = pairKey(lang, theme);
  if (ready.has(key)) return Promise.resolve(true);
  if (rejected.has(key)) return Promise.resolve(false);
  const existing = inflight.get(key);
  if (existing) return existing;

  const load = loadPierre()
    .then(async (mod) => {
      if (!mod) return false;
      // A custom theme's code colours are themes Pierre resolves by name (customSyntaxThemes.ts).
      connectCustomSyntaxThemes(mod as unknown as CustomSyntaxPierre);
      await mod.getSharedHighlighter({
        themes: [theme],
        langs: [lang],
        preferredHighlighter: 'shiki-js',
      });
      ready.add(key);
      return true;
    })
    .catch((cause: unknown) => {
      rejected.set(key, cause);
      return false;
    })
    .then((ok) => {
      inflight.delete(key);
      return ok;
    });

  inflight.set(key, load);
  return load;
}

/**
 * Let a pair that failed to attach try again on its next `ensureHighlight`.
 *
 * A host whose grammars are fetched on first use (a code-split build) can lose
 * one to a server that was away for a moment; without this the pair stays
 * plain for the life of the page. Nothing in ui calls it: a pair that failed
 * stays rejected unless the host asks.
 */
export function forgetHighlightRejection(lang: string, theme: string): void {
  rejected.delete(pairKey(lang, theme));
}

/**
 * Why a pair failed to attach: `{ cause }`, the error its load gave, or null
 * when it has not failed. A host whose grammars are fetched on first use can
 * tell a chunk its server no longer has (asking again cannot help) from one a
 * dropped link lost. Nothing in ui calls it.
 */
export function highlightRejection(lang: string, theme: string): { cause: unknown } | null {
  const key = pairKey(lang, theme);
  return rejected.has(key) ? { cause: rejected.get(key) } : null;
}

/** Monotonic stamp per element so a slow async highlight from a previous
 *  content/theme never lands on top of a newer one. */
const renderSeq = new WeakMap<HTMLElement, number>();
let seqCounter = 0;

type HighlightSwapListener = (el: HTMLElement) => void;
const swapListeners = new Set<HighlightSwapListener>();

/**
 * Observe every write `applyHighlight` makes to a `<code>` element.
 *
 * Each write REPLACES the element's children, which destroys anything the
 * annotation layer wrapped inside it — a whole-fence `<mark data-bind-id>` is
 * gone the moment the palette changes or the first async grammar attach lands.
 * Listeners run SYNCHRONOUSLY, immediately after the write, so re-applying a
 * mark from a listener is ordered by construction rather than by a timer: a
 * restore that ran before the swap is re-established in the same task the swap
 * happened in, and a restore that runs after it finds the mark already there.
 *
 * Returns an unsubscribe function.
 */
export function onCodeHighlightSwap(listener: HighlightSwapListener): () => void {
  swapListeners.add(listener);
  return () => {
    swapListeners.delete(listener);
  };
}

function notifyHighlightSwap(el: HTMLElement): void {
  if (swapListeners.size === 0) return;
  for (const listener of Array.from(swapListeners)) {
    // A misbehaving observer must never take syntax highlighting down with it.
    try {
      listener(el);
    } catch {}
  }
}

// ── Fences off screen (opt-in: configurePlannotatorUI({ deferOffscreenCodeHighlight: true })) ──
//
// Highlighted markup costs far more than the code's own text: Shiki's tokens
// (~5 ms per 100 lines with the JavaScript engine) and then a span per token
// for the browser to parse, style and lay out (a long agent thread with a
// few hundred fences is ~400K spans, ~2 s of layout). With this on, a fence
// keeps its plain text (the same characters, the same size) until it comes
// near the screen, and is highlighted before the frame that first draws it:
//
//   - A ResizeObserver watches each waiting fence. Its first notice comes
//     after layout and before paint, a scroll anywhere (capture) before the
//     frame that shows the new place: both look for the fences near.
//   - Markup already made is written then, so a fence that was coloured once
//     is never seen plain again.
//   - With a worker (`setCodeHighlightWorker`) no tokens are made on the page:
//     a fence near is asked for at once and shows its plain text until the
//     answer. The rest are asked for a few at a time, nearest first, so one
//     that comes near never waits behind a long queue.
//   - Without one, or for a fence it answers null for, the page makes the
//     markup: before the frame for a fence near, in idle time for the rest.
//
// A swap replaces the text nodes, so it waits while the person selects or
// presses in the fence, or has a comment open on it (`holdHighlight`). A host that does not turn this on keeps the
// synchronous highlight.

let deferOffscreen = false;

/** Turn the off-screen deferral on or off (configurePlannotatorUI). Off finishes every waiting fence now. */
export function setDeferOffscreenCodeHighlight(on: boolean): void {
  deferOffscreen = on;
  if (!on) flushPendingHighlights();
}

/**
 * A maker of a fence's markup off the main thread (a host's Web Worker): the
 * same characters `highlightToHtml` gives (`./codeHighlightHtml` from the same
 * tokens). A waiting fence stays plain until it answers, so it must always
 * answer: null when it cannot, and the page highlights the fence.
 */
export interface CodeHighlightWorker {
  html(code: string, lang: string, theme: string): Promise<string | null>;
}

let highlightWorker: CodeHighlightWorker | null = null;

/** Set (or clear) the background maker of waiting fences' markup (configurePlannotatorUI). */
export function setCodeHighlightWorker(next: CodeHighlightWorker | null): void {
  highlightWorker = next;
}

interface PendingHighlight {
  code: string;
  lang: string;
  theme: string;
  seq: number;
  /** The worker's markup: undefined while it is being made (or with no worker), null when it could not. */
  html?: string | null;
  /** Sent to the worker. */
  asked?: boolean;
}

/** Fences drawn plain, waiting for the worker, to come near the screen or for idle time. */
const pending = new Map<HTMLElement, PendingHighlight>();
/** Sent to the worker and not answered yet. */
const asking = new Set<PendingHighlight>();
/** Fences away from the view are asked for while fewer than this are being made. */
const ASK_AHEAD = 4;

type Fence = Pick<PendingHighlight, 'code' | 'lang' | 'theme'>;
/** Markup already made. The least recently used goes first, past either limit. */
const made = new Map<string, string>();
const MADE_FENCES = 200;
const MADE_CHARS = 2_000_000;
let madeChars = 0;
const madeKey = ({ code, lang, theme }: Fence) => `${theme}\n${lang}\n${code}`;

function forgetMade(key: string): void {
  const html = made.get(key);
  if (html === undefined) return;
  made.delete(key);
  madeChars -= key.length + html.length;
}

function keepMade(fence: Fence, html: string): void {
  const key = madeKey(fence);
  forgetMade(key);
  if (key.length + html.length > MADE_CHARS) return;
  made.set(key, html);
  madeChars += key.length + html.length;
  for (const oldest of made.keys()) {
    if (made.size <= MADE_FENCES && madeChars <= MADE_CHARS) break;
    forgetMade(oldest);
  }
}

function findMade(fence: Fence): string | undefined {
  const key = madeKey(fence);
  const html = made.get(key);
  if (html !== undefined) {
    made.delete(key);
    made.set(key, html);
  }
  return html;
}

/** The fence whose colours an element last showed. */
const coloured = new WeakMap<HTMLElement, Fence>();

/**
 * What `el` shows until `fence` is highlighted: its text, in the colours the element already has for the text that
 * did not change (a new theme, an answer still being written).
 */
function writeInterim(el: HTMLElement, fence: Fence): void {
  const before = coloured.get(el);
  const html = before?.lang === fence.lang ? made.get(madeKey(before)) : undefined;
  if (!before || html === undefined) {
    el.textContent = fence.code;
    return;
  }
  const text = before.code.split('\n');
  const colours = html.split('\n');
  el.innerHTML = fence.code
    .split('\n')
    .map((line, i) => (text[i] && line.startsWith(text[i]!) ? colours[i]! + escapeHtml(line.slice(text[i]!.length)) : escapeHtml(line)))
    .join('\n');
}

/** `fence` gets no colours: `el` shows its text, not the ones `writeInterim` left. */
function writeUncoloured(el: HTMLElement, fence: Fence): void {
  if (!coloured.delete(el)) return;
  el.textContent = fence.code;
  notifyHighlightSwap(el);
}

/** What the person is pressing: a swap under the pointer would move where the selection they start begins. */
let pressed: Node | null = null;
/** Fences with something open on their text, once per holder. */
const holds = new Set<{ el: Node }>();
/** Keep the fence `el` as it is until the returned release: what is open on its marks would move with them. */
export function holdHighlight(el: Node): () => void {
  const hold = { el };
  holds.add(hold);
  return () => {
    if (holds.delete(hold) && pending.size > 0) highlightNear();
  };
}

function inUse(el: HTMLElement): boolean {
  for (const hold of holds) if (hold.el === el) return true;
  if (pressed && el.contains(pressed)) return true;
  const selection = document.getSelection();
  return !!selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(el);
}
let sizes: ResizeObserver | null = null;
let watching = false;
let backlog: { cancel: () => void } | null = null;

/** How far beyond the window's own height (above and below) a fence counts as near: one more screen each way. */
const NEAR_SCREENS = 1;
/** Idle work per slice; one fence is always done even when it takes longer. */
const BACKLOG_SLICE_MS = 8;
/** requestIdleCallback's timeout, and the pause between slices where there is no requestIdleCallback (Safari). */
const BACKLOG_TIMEOUT_MS = 1000;
const BACKLOG_GAP_MS = 32;

function canDefer(): boolean {
  return deferOffscreen && typeof window !== 'undefined' && typeof ResizeObserver === 'function';
}

function viewHeight(): number {
  return window.innerHeight || document.documentElement?.clientHeight || 0;
}

/** Distance from the window's view (0 inside it), or null when the fence is not drawn (hidden, detached). */
function distanceFromView(el: HTMLElement, height: number): number | null {
  const box = el.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return null;
  if (box.bottom < 0) return -box.bottom;
  if (box.top > height) return box.top - height;
  return 0;
}

function forgetPending(el: HTMLElement): void {
  pending.delete(el);
  sizes?.unobserve(el);
}

function highlightPending(el: HTMLElement, job: PendingHighlight): void {
  forgetPending(el);
  if (renderSeq.get(el) !== job.seq || !el.isConnected) return;
  let html = job.html ?? null;
  if (html === null) {
    html = highlightToHtml(job.code, job.lang, job.theme);
    if (html === null) return writeUncoloured(el, job);
    keepMade(job, html);
  }
  writeColoured(el, job, html);
}

function writeColoured(el: HTMLElement, fence: Fence, html: string): void {
  el.innerHTML = html;
  coloured.set(el, fence);
  notifyHighlightSwap(el);
}

/** Safari 27 and later: Safari's engine, with scroll anchoring of its own. */
const safariAnchors = () => navigator.vendor?.startsWith('Apple') === true && typeof CSS !== 'undefined' && CSS.supports?.('overflow-anchor', 'none') === true;

/**
 * Swaps made while the person scrolls: Safari's scroll anchoring can answer one by putting back an older scroll
 * position, though the fence keeps its size. Off while the swaps are laid out, it starts again from where the view is.
 * The switch is laid out on its own, before and after: in one layout with the swap, WebKit takes the view for shorter by
 * the fence and pulls it up.
 * Not for the page's own scroll: it was never seen there, and the change would repaint the whole page.
 */
function swapInPlace(fences: HTMLElement[], swap: () => void): void {
  const views = new Map<HTMLElement, string>();
  if (safariAnchors()) {
    for (const fence of fences) {
      for (let el = fence.parentElement; el && !views.has(el); el = el.parentElement) {
        if (el !== document.scrollingElement && el.scrollTop > 0 && el.style.overflowAnchor !== 'none') views.set(el, el.style.overflowAnchor);
      }
    }
  }
  const layOut = () => {
    for (const view of views.keys()) void view.offsetHeight;
  };
  try {
    for (const view of views.keys()) view.style.overflowAnchor = 'none';
    layOut();
    swap();
    layOut();
  } finally {
    for (const [view, was] of views) view.style.overflowAnchor = was;
    layOut();
  }
}

function ask(worker: CodeHighlightWorker, el: HTMLElement, job: PendingHighlight): void {
  if (job.asked) return;
  job.asked = true;
  asking.add(job);
  const landed = (html: string | null) => {
    asking.delete(job);
    job.html = html;
    if (html !== null) keepMade(job, html);
    if (pending.get(el) === job) highlightNear();
    scheduleBacklog();
  };
  worker.html(job.code, job.lang, job.theme).then(landed, () => landed(null));
}

/**
 * Highlight every waiting fence near the view. All reads first, then the writes: one layout, not one per fence.
 * Fences drawn but farther away are left to the idle backlog.
 */
function highlightNear(): void {
  const height = viewHeight();
  const reach = height * NEAR_SCREENS;
  const due: [HTMLElement, PendingHighlight][] = [];
  let farther = false;
  for (const [el, job] of pending) {
    if (!el.isConnected) {
      forgetPending(el);
      continue;
    }
    const distance = distanceFromView(el, height);
    if (distance === null) continue;
    if (distance > reach) farther = true;
    else if (highlightWorker && job.html === undefined) ask(highlightWorker, el, job);
    else if (!inUse(el)) due.push([el, job]);
  }
  if (due.length > 0) swapInPlace(due.map(([el]) => el), () => {
    for (const [el, job] of due) highlightPending(el, job);
  });
  if (farther) scheduleBacklog();
  settle();
}

/** One idle slice: the nearest waiting fences until the slice's time is used. Whether drawn fences are left. */
function drainBacklog(): boolean {
  const height = viewHeight();
  const order: [HTMLElement, PendingHighlight, number][] = [];
  const ahead: [HTMLElement, PendingHighlight, number][] = [];
  for (const [el, job] of pending) {
    if (!el.isConnected) {
      forgetPending(el);
      continue;
    }
    const distance = distanceFromView(el, height);
    // The worker makes a fence not drawn now (inside a hidden part) too; its ResizeObserver notice writes it.
    if (highlightWorker && job.html === undefined) {
      if (!job.asked) ahead.push([el, job, distance ?? Infinity]);
    } else if (distance !== null && !inUse(el)) order.push([el, job, distance]);
  }
  const nearest = (a: { 2: number }, b: { 2: number }) => (a[2] === b[2] ? 0 : a[2] - b[2]);
  order.sort(nearest);
  if (highlightWorker) {
    for (const [el, job] of ahead.sort(nearest).slice(0, Math.max(0, ASK_AHEAD - asking.size))) ask(highlightWorker, el, job);
  }
  const end = performance.now() + BACKLOG_SLICE_MS;
  let done = 0;
  if (order.length > 0) swapInPlace(order.map(([el]) => el), () => {
    for (const [el, job] of order) {
      highlightPending(el, job);
      done++;
      if (performance.now() >= end) break;
    }
  });
  return done < order.length;
}

function scheduleBacklog(): void {
  if (backlog !== null || pending.size === 0) return;
  const run = () => {
    backlog = null;
    if (drainBacklog()) scheduleBacklog();
    settle();
  };
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  const cancelIdle = (globalThis as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
  if (typeof idle === 'function') {
    const id = idle(run, { timeout: BACKLOG_TIMEOUT_MS });
    backlog = { cancel: () => cancelIdle?.(id) };
  } else {
    const id = setTimeout(run, BACKLOG_GAP_MS);
    backlog = { cancel: () => clearTimeout(id) };
  }
}

const onViewMoved = () => highlightNear();
const onPress = (event: Event) => {
  pressed = event.target as Node | null;
};
const onRelease = () => {
  pressed = null;
  // After the release has made its selection.
  setTimeout(highlightNear);
};
const onBeforePrint = () => flushPendingHighlights();

/** Listen while fences wait, stop when none is left. Reads no layout (it runs once per fence as fences mount). */
function settle(): void {
  if (pending.size > 0 && !watching) {
    watching = true;
    document.addEventListener('scroll', onViewMoved, { capture: true, passive: true });
    window.addEventListener('resize', onViewMoved);
    document.addEventListener('selectionchange', onViewMoved);
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('pointerup', onRelease, true);
    document.addEventListener('pointercancel', onRelease, true);
    window.addEventListener('beforeprint', onBeforePrint);
  } else if (pending.size === 0) {
    backlog?.cancel();
    backlog = null;
    if (watching) {
      watching = false;
      document.removeEventListener('scroll', onViewMoved, { capture: true });
      window.removeEventListener('resize', onViewMoved);
      document.removeEventListener('selectionchange', onViewMoved);
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('pointerup', onRelease, true);
      document.removeEventListener('pointercancel', onRelease, true);
      pressed = null;
      window.removeEventListener('beforeprint', onBeforePrint);
    }
  }
}

function waitForView(el: HTMLElement, job: PendingHighlight): void {
  sizes ??= new ResizeObserver(() => highlightNear());
  pending.set(el, job);
  job.html = findMade(job);
  if (highlightWorker) scheduleBacklog();
  // Observed again, so its first notice (after the next layout, before that paint) decides whether it is near.
  sizes.unobserve(el);
  sizes.observe(el);
  settle();
}

/**
 * Highlight now every fence still waiting (all of them, or those inside `root`), for a reader of the
 * DOM that needs the finished markup: print, or a host that lays ranges over the text (search hits).
 */
export function flushPendingHighlights(root?: Node): void {
  for (const [el, job] of [...pending]) {
    if (root && !root.contains(el)) continue;
    highlightPending(el, job);
  }
  if (typeof window !== 'undefined') settle();
}

/** Whether `el` waits for the view (tests). */
export function isHighlightPending(el: HTMLElement): boolean {
  return pending.has(el);
}

/**
 * Drop-in replacement for `hljs.highlightElement(el)`.
 *
 * Writes plain text immediately so the block has its final size and content on
 * the very first paint (no layout shift, no empty flash), then swaps in
 * highlighted markup when the grammar is attached. When the grammar is already
 * attached the highlighted markup is written straight away with no intermediate
 * plain state. With `deferOffscreenCodeHighlight` on, a fence away from the
 * view stays plain until it comes near, and one the worker makes until its
 * answer; markup made before is there from the first paint.
 */
export function applyHighlight(
  el: HTMLElement,
  code: string,
  lang: string | undefined,
  theme: string,
): void {
  const seq = ++seqCounter;
  renderSeq.set(el, seq);

  // #1212: a fence with no language stays plain. Never guess.
  if (!lang) {
    if (pending.has(el)) forgetPending(el);
    el.textContent = code;
    notifyHighlightSwap(el);
    return;
  }
  const grammar = fenceGrammar(lang);

  if (canDefer()) {
    // What it waited to show is not what it shows now (a new theme waits for its own attach first).
    if (pending.has(el)) forgetPending(el);
    const job = { code, lang: grammar, theme, seq };
    const before = coloured.get(el);
    const html = before && madeKey(before) === madeKey(job) ? findMade(job) : undefined;
    if (html !== undefined) return writeColoured(el, job, html);
    writeInterim(el, job);
    notifyHighlightSwap(el);
    if (pierre && ready.has(pairKey(grammar, theme))) waitForView(el, job);
    else
      void ensureHighlight(grammar, theme).then((ok) => {
        if (renderSeq.get(el) !== seq || !el.isConnected) return;
        if (ok) waitForView(el, job);
        else writeUncoloured(el, job);
      });
    return;
  }
  if (pending.has(el)) forgetPending(el);

  const immediate = highlightToHtml(code, grammar, theme);
  if (immediate !== null) {
    el.innerHTML = immediate;
    notifyHighlightSwap(el);
    return;
  }

  el.textContent = code;
  notifyHighlightSwap(el);
  void ensureHighlight(grammar, theme).then((ok) => {
    if (!ok || renderSeq.get(el) !== seq || !el.isConnected) return;
    const html = highlightToHtml(code, grammar, theme);
    if (html === null) return;
    el.innerHTML = html;
    notifyHighlightSwap(el);
  });
}

/** Test seam: forget every cached attachment and module handle (and every fence waiting for the view). */
export function __resetCodeHighlightCacheForTests(): void {
  for (const el of [...pending.keys()]) forgetPending(el);
  backlog?.cancel();
  backlog = null;
  if (watching && typeof window !== 'undefined') settle();
  asking.clear();
  made.clear();
  madeChars = 0;
  ready.clear();
  rejected.clear();
  inflight.clear();
  pierre = undefined;
  pierreLoad = undefined;
}

/**
 * Test seam: stand in for `@pierre/diffs` so a test can drive real swaps
 * (including WHEN the async one lands) without loading Shiki's full bundle.
 * Pass `undefined` to go back to the real dynamic import.
 */
export function __setCodeHighlightModuleForTests(mod: PierreModule | undefined): void {
  ready.clear();
  rejected.clear();
  inflight.clear();
  pierre = mod;
  pierreLoad = mod ? Promise.resolve(mod) : undefined;
}
