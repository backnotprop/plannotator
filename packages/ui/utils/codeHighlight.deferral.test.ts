/**
 * DOM-gated (DOM_TESTS=1): `deferOffscreenCodeHighlight`, the opt-in that highlights a code fence when it comes
 * near the screen instead of when it mounts (a long Inbox thread's few hundred fences blocked the page for
 * seconds when they were all highlighted at once).
 *
 * happy-dom lays nothing out, so each fence is given its place on the page (getBoundingClientRect) and the
 * ResizeObserver is a stand-in whose `notice()` is the browser's first notice after layout, before paint.
 * The highlighter is a stand-in too (one coloured token per line), so the markup is known.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import {
  __resetCodeHighlightCacheForTests,
  __setCodeHighlightModuleForTests,
  applyHighlight,
  ensureHighlight,
  flushPendingHighlights,
  holdHighlight,
  isHighlightPending,
  setCodeHighlightWorker,
  setDeferOffscreenCodeHighlight,
  type CodeHighlightWorker,
} from './codeHighlight';

const hasDom = typeof document !== 'undefined';

const LANG = 'typescript';
const THEME = 'pierre-dark';
const OTHER_THEME = 'pierre-light';
const COLOR: Record<string, string> = { [THEME]: '#79c0ff', [OTHER_THEME]: '#0550ae' };

/** The markup the stand-in highlighter gives for `code` (what `highlightToHtml` writes). */
function markupFor(code: string, theme = THEME): string {
  return code
    .split('\n')
    .map((line) => (line ? `<span style="color:${COLOR[theme]}">${line}</span>` : ''))
    .join('\n');
}

const fakePierre = {
  getSharedHighlighter: () => Promise.resolve(undefined),
  getHighlighterIfLoaded: () => ({
    codeToTokens: (code: string, { theme }: { theme: string }) => ({
      tokens: code.split('\n').map((line) => (line ? [{ content: line, color: COLOR[theme] }] : [])),
    }),
  }),
} as unknown as typeof import('@pierre/diffs');

class StandInResizeObserver {
  static all: StandInResizeObserver[] = [];
  readonly observed = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    StandInResizeObserver.all.push(this);
  }
  observe(el: Element): void {
    this.observed.add(el);
  }
  unobserve(el: Element): void {
    this.observed.delete(el);
  }
  disconnect(): void {
    this.observed.clear();
  }
  notice(): void {
    if (this.observed.size === 0) return;
    const entries = [...this.observed].map((target) => ({ target }) as unknown as ResizeObserverEntry);
    this.callback(entries, this as unknown as ResizeObserver);
  }
}

/** The browser's first notice to every observed fence: after layout, before the frame paints. */
function layoutNotice(): void {
  for (const observer of StandInResizeObserver.all) observer.notice();
}

let idleQueue: Array<() => void> = [];
/** Run idle callbacks until none is asked for again. */
function runIdle(): void {
  for (let round = 0; round < 100 && idleQueue.length > 0; round++) {
    const due = idleQueue;
    idleQueue = [];
    for (const callback of due) callback();
  }
}

const saved: Record<string, unknown> = {};
const fences: HTMLElement[] = [];

/** A fence on the page whose box is at `top` (px from the window's top), `height` tall; 0x0 when hidden. */
function fence(top: number, height = 120): HTMLElement {
  const el = document.createElement('code');
  document.body.appendChild(el);
  fences.push(el);
  place(el, top, height);
  return el;
}

function place(el: HTMLElement, top: number, height = 120): void {
  const width = height === 0 ? 0 : 600;
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
}

const highlighted = (el: HTMLElement) => el.querySelector('span') !== null;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe.if(hasDom)('deferOffscreenCodeHighlight', () => {
  const screen = () => window.innerHeight;

  beforeAll(() => {
    const g = globalThis as Record<string, unknown>;
    saved.ResizeObserver = g.ResizeObserver;
    saved.requestIdleCallback = g.requestIdleCallback;
    saved.cancelIdleCallback = g.cancelIdleCallback;
    g.ResizeObserver = StandInResizeObserver;
    g.requestIdleCallback = (callback: () => void) => {
      idleQueue.push(callback);
      return idleQueue.length;
    };
    g.cancelIdleCallback = () => {
      idleQueue = [];
    };
  });

  afterAll(() => {
    const g = globalThis as Record<string, unknown>;
    g.ResizeObserver = saved.ResizeObserver;
    g.requestIdleCallback = saved.requestIdleCallback;
    g.cancelIdleCallback = saved.cancelIdleCallback;
    __setCodeHighlightModuleForTests(undefined);
    __resetCodeHighlightCacheForTests();
  });

  beforeEach(async () => {
    __resetCodeHighlightCacheForTests();
    __setCodeHighlightModuleForTests(fakePierre);
    expect(await ensureHighlight(LANG, THEME)).toBe(true);
  });

  afterEach(() => {
    setDeferOffscreenCodeHighlight(false);
    setCodeHighlightWorker(null);
    idleQueue = [];
    for (const el of fences.splice(0)) el.remove();
  });

  test('a host that does not turn it on highlights every fence as it mounts', () => {
    const far = fence(screen() * 10);
    applyHighlight(far, 'const far = 1;', LANG, THEME);
    expect(far.innerHTML).toBe(markupFor('const far = 1;'));
    expect(isHighlightPending(far)).toBe(false);
  });

  test('a fence on screen is highlighted at its first layout notice, before it paints', () => {
    setDeferOffscreenCodeHighlight(true);
    const el = fence(100);
    applyHighlight(el, 'const onScreen = 1;', LANG, THEME);
    // Its own text at its own size from the first layout.
    expect(el.textContent).toBe('const onScreen = 1;');
    layoutNotice();
    expect(el.innerHTML).toBe(markupFor('const onScreen = 1;'));
  });

  test('a fence a screen away counts as near and is highlighted too', () => {
    setDeferOffscreenCodeHighlight(true);
    const below = fence(screen() + screen() / 2);
    const above = fence(-screen() / 2 - 120);
    applyHighlight(below, 'const below = 1;', LANG, THEME);
    applyHighlight(above, 'const above = 1;', LANG, THEME);
    layoutNotice();
    expect(highlighted(below)).toBe(true);
    expect(highlighted(above)).toBe(true);
  });

  test('a fence far off screen keeps its plain text until a scroll brings it near', () => {
    setDeferOffscreenCodeHighlight(true);
    const el = fence(screen() * 8);
    const code = 'export function far() {\n  return 1;\n}';
    applyHighlight(el, code, LANG, THEME);
    layoutNotice();
    expect(highlighted(el)).toBe(false);
    expect(el.textContent).toBe(code);
    expect(isHighlightPending(el)).toBe(true);

    place(el, 200);
    // Any scroll on the page (capture), before the frame that shows the new place.
    document.dispatchEvent(new Event('scroll'));
    expect(el.innerHTML).toBe(markupFor(code));
    expect(isHighlightPending(el)).toBe(false);
  });

  test('the fences left off screen are highlighted in idle time', () => {
    setDeferOffscreenCodeHighlight(true);
    const far = [fence(screen() * 5), fence(screen() * 9), fence(screen() * 20)];
    far.forEach((el, i) => applyHighlight(el, `const n${i} = ${i};`, LANG, THEME));
    layoutNotice();
    expect(far.some(highlighted)).toBe(false);
    runIdle();
    far.forEach((el, i) => expect(el.innerHTML).toBe(markupFor(`const n${i} = ${i};`)));
  });

  test('a fence in a hidden part waits until it is shown, then is highlighted before it paints', () => {
    setDeferOffscreenCodeHighlight(true);
    const el = fence(100, 0);
    applyHighlight(el, 'const folded = 1;', LANG, THEME);
    layoutNotice();
    runIdle();
    expect(highlighted(el)).toBe(false);
    place(el, 100);
    layoutNotice();
    expect(highlighted(el)).toBe(true);
  });

  test('printing highlights every waiting fence first', () => {
    setDeferOffscreenCodeHighlight(true);
    const far = fence(screen() * 30);
    const hidden = fence(0, 0);
    applyHighlight(far, 'const printed = 1;', LANG, THEME);
    applyHighlight(hidden, 'const alsoPrinted = 1;', LANG, THEME);
    layoutNotice();
    window.dispatchEvent(new Event('beforeprint'));
    expect(highlighted(far)).toBe(true);
    expect(highlighted(hidden)).toBe(true);
  });

  test('flushPendingHighlights(root) finishes the waiting fences inside root only', () => {
    setDeferOffscreenCodeHighlight(true);
    const inside = fence(screen() * 6);
    const outside = fence(screen() * 7);
    const root = document.createElement('div');
    document.body.appendChild(root);
    fences.push(root);
    root.appendChild(inside);
    applyHighlight(inside, 'const hit = 1;', LANG, THEME);
    applyHighlight(outside, 'const other = 1;', LANG, THEME);
    layoutNotice();
    flushPendingHighlights(root);
    expect(highlighted(inside)).toBe(true);
    expect(highlighted(outside)).toBe(false);
  });

  test('turning it off highlights every waiting fence', () => {
    setDeferOffscreenCodeHighlight(true);
    const el = fence(screen() * 12);
    applyHighlight(el, 'const waiting = 1;', LANG, THEME);
    layoutNotice();
    setDeferOffscreenCodeHighlight(false);
    expect(el.innerHTML).toBe(markupFor('const waiting = 1;'));
  });

  test('markup made by a worker is written as it is; a fence it could not make is highlighted on the page', async () => {
    const asked: string[] = [];
    const worker: CodeHighlightWorker = {
      html: async (code) => {
        asked.push(code);
        // Distinguishable from the page's own markup: one span over the whole line, in another colour.
        return code === 'const fromWorker = 1;' ? `<span style="color:#00ff00">${code}</span>` : null;
      },
    };
    setCodeHighlightWorker(worker);
    setDeferOffscreenCodeHighlight(true);
    const made = fence(screen() * 6);
    const refused = fence(screen() * 7);
    applyHighlight(made, 'const fromWorker = 1;', LANG, THEME);
    applyHighlight(refused, 'const onPage = 1;', LANG, THEME);
    layoutNotice();
    await tick();
    runIdle();
    await tick();
    runIdle();
    expect(asked.sort()).toEqual(['const fromWorker = 1;', 'const onPage = 1;']);
    expect(made.innerHTML).toBe('<span style="color:#00ff00">const fromWorker = 1;</span>');
    expect(refused.innerHTML).toBe(markupFor('const onPage = 1;'));
  });

  /** A worker answered by hand: `asked` in order, `answer(code)` settles it in green. */
  function heldWorker() {
    const asked: string[] = [];
    const answers = new Map<string, (html: string | null) => void>();
    setCodeHighlightWorker({
      html: (code) => {
        asked.push(code);
        return new Promise((resolve) => answers.set(code, resolve));
      },
    });
    const green = (code: string) => `<span style="color:#00ff00">${code}</span>`;
    return { asked, green, answer: (code: string, html: string | null = green(code)) => (answers.get(code)!(html), tick()) };
  }

  test('a fence on screen shows its text until the worker answers, and is never tokenized on the page', async () => {
    const worker = heldWorker();
    setDeferOffscreenCodeHighlight(true);
    const el = fence(50);
    applyHighlight(el, 'const soon = 1;', LANG, THEME);
    layoutNotice();
    document.dispatchEvent(new Event('scroll'));
    runIdle();
    expect(el.innerHTML).toBe('const soon = 1;');
    await worker.answer('const soon = 1;');
    expect(el.innerHTML).toBe(worker.green('const soon = 1;'));
  });

  test('a fence on screen the worker could not make is highlighted on the page', async () => {
    const worker = heldWorker();
    setDeferOffscreenCodeHighlight(true);
    const el = fence(50);
    applyHighlight(el, 'const refused = 1;', LANG, THEME);
    layoutNotice();
    await worker.answer('const refused = 1;', null);
    expect(el.innerHTML).toBe(markupFor('const refused = 1;'));
  });

  test('the worker gets the fence on screen first, then the nearest few, folded ones last', async () => {
    const worker = heldWorker();
    setDeferOffscreenCodeHighlight(true);
    const folded = fence(0, 0);
    applyHighlight(folded, 'folded', LANG, THEME);
    for (const n of [9, 8, 7, 6, 5]) applyHighlight(fence(screen() * n), `far${n}`, LANG, THEME);
    applyHighlight(fence(50), 'seen', LANG, THEME);
    layoutNotice();
    runIdle();
    expect(worker.asked).toEqual(['seen', 'far5', 'far6', 'far7']);
    for (let i = 0; i < worker.asked.length; i++) {
      await worker.answer(worker.asked[i]!);
      runIdle();
    }
    expect(worker.asked).toEqual(['seen', 'far5', 'far6', 'far7', 'far8', 'far9', 'folded']);
    place(folded, 60);
    layoutNotice();
    expect(folded.innerHTML).toBe(worker.green('folded'));
  });

  test('code made once is there at its first paint when it is drawn again', async () => {
    const worker = heldWorker();
    setDeferOffscreenCodeHighlight(true);
    const first = fence(50);
    applyHighlight(first, 'const again = 1;', LANG, THEME);
    layoutNotice();
    // The thread closes before the answer: the markup is kept all the same.
    first.remove();
    await worker.answer('const again = 1;');
    const second = fence(50);
    applyHighlight(second, 'const again = 1;', LANG, THEME);
    layoutNotice();
    expect(second.innerHTML).toBe(worker.green('const again = 1;'));
    expect(worker.asked).toEqual(['const again = 1;']);
  });

  test('while a fence is still being written, what was coloured stays coloured', async () => {
    const worker = heldWorker();
    setDeferOffscreenCodeHighlight(true);
    const el = fence(50);
    applyHighlight(el, 'const a', LANG, THEME);
    layoutNotice();
    await worker.answer('const a');
    applyHighlight(el, 'const a = 1 < 2;\nnext', LANG, THEME);
    expect(el.innerHTML).toBe(`${worker.green('const a')} = 1 &lt; 2;\nnext`);
    layoutNotice();
    await worker.answer('const a = 1 < 2;\nnext', 'done');
    expect(el.innerHTML).toBe('done');
  });

  test('a selection made in the plain text keeps its words: the colours wait until it is let go', async () => {
    const worker = heldWorker();
    setDeferOffscreenCodeHighlight(true);
    const el = fence(50);
    const other = fence(200);
    applyHighlight(el, 'const picked = 1;', LANG, THEME);
    applyHighlight(other, 'const free = 1;', LANG, THEME);
    layoutNotice();
    const selection = document.getSelection()!;
    selection.setBaseAndExtent(el.firstChild!, 6, el.firstChild!, 12);
    await worker.answer('const picked = 1;');
    await worker.answer('const free = 1;');
    runIdle();
    expect(selection.toString()).toBe('picked');
    expect(highlighted(el)).toBe(false);
    expect(highlighted(other)).toBe(true);
    selection.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
    expect(highlighted(el)).toBe(true);
  });

  test('a comment open on plain text stays where it is: the colours come once the last one closes', async () => {
    const worker = heldWorker();
    setDeferOffscreenCodeHighlight(true);
    const el = fence(50);
    applyHighlight(el, 'const held = 1;', LANG, THEME);
    layoutNotice();
    const closeToolbar = holdHighlight(el);
    const closeBox = holdHighlight(el);
    await worker.answer('const held = 1;');
    runIdle();
    closeToolbar();
    expect(highlighted(el)).toBe(false);
    closeBox();
    expect(highlighted(el)).toBe(true);
  });

  test('markup for an older version of a fence never lands on the newer one', async () => {
    const answers = new Map<string, (html: string) => void>();
    setCodeHighlightWorker({ html: (code) => new Promise((resolve) => answers.set(code, resolve)) });
    setDeferOffscreenCodeHighlight(true);
    const el = fence(50);
    applyHighlight(el, 'const before = 1;', LANG, THEME);
    layoutNotice();
    applyHighlight(el, 'const after = 2;', LANG, THEME);
    layoutNotice();
    answers.get('const before = 1;')!('<span style="color:#00ff00">const before = 1;</span>');
    await tick();
    runIdle();
    expect(el.textContent).toBe('const after = 2;');
    answers.get('const after = 2;')!('<span style="color:#00ff00">const after = 2;</span>');
    await tick();
    runIdle();
    expect(el.innerHTML).toBe('<span style="color:#00ff00">const after = 2;</span>');
  });

  test('a fence redrawn in a theme not attached yet never shows the old theme, and takes the new one near', async () => {
    setDeferOffscreenCodeHighlight(true);
    const el = fence(screen() * 6);
    applyHighlight(el, 'const themed = 1;', LANG, THEME);
    layoutNotice();
    applyHighlight(el, 'const themed = 1;', LANG, OTHER_THEME);
    place(el, 100);
    document.dispatchEvent(new Event('scroll'));
    expect(highlighted(el)).toBe(false);
    await tick();
    layoutNotice();
    expect(el.innerHTML).toBe(markupFor('const themed = 1;', OTHER_THEME));
  });

  test('a new theme that cannot be loaded leaves plain text, not the old colours', async () => {
    const pierre = {
      ...fakePierre,
      getSharedHighlighter: ({ themes }: { themes: string[] }) => (themes[0] === THEME ? Promise.resolve() : Promise.reject(new Error('no theme'))),
    } as unknown as typeof import('@pierre/diffs');
    __setCodeHighlightModuleForTests(pierre);
    await ensureHighlight(LANG, THEME);
    setDeferOffscreenCodeHighlight(true);
    const el = fence(50);
    applyHighlight(el, 'const themed = 1;', LANG, THEME);
    layoutNotice();
    expect(el.innerHTML).toBe(markupFor('const themed = 1;'));
    applyHighlight(el, 'const themed = 1;', LANG, OTHER_THEME);
    await tick();
    expect(el.innerHTML).toBe('const themed = 1;');
  });

  test('a fence that loses its language while waiting stays plain', () => {
    setDeferOffscreenCodeHighlight(true);
    const el = fence(screen() * 6);
    applyHighlight(el, 'const tagged = 1;', LANG, THEME);
    layoutNotice();
    applyHighlight(el, 'plain words', undefined, THEME);
    runIdle();
    window.dispatchEvent(new Event('beforeprint'));
    expect(el.textContent).toBe('plain words');
    expect(highlighted(el)).toBe(false);
  });

  test('in Safari the scrolled view has its anchoring off for the swap, and back on when the swap removes the fence or fails; the page itself is left alone', () => {
    const vendor = Object.getOwnPropertyDescriptor(navigator, 'vendor');
    const supports = CSS.supports;
    Object.defineProperty(navigator, 'vendor', { configurable: true, value: 'Apple Computer, Inc.' });
    CSS.supports = () => true;
    const page = document.documentElement;
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: page });
    try {
      setDeferOffscreenCodeHighlight(true);
      for (const how of ['lands', 'removes', 'fails', 'page']) {
        const view = how === 'page' ? page : document.createElement('div');
        const el = fence(100);
        if (view !== page) {
          document.body.appendChild(view);
          fences.push(view);
          view.appendChild(el);
        }
        view.scrollTop = 500;
        applyHighlight(el, `const ${how} = 1;`, LANG, THEME);
        let during: string | undefined = 'no swap';
        Object.defineProperty(el, 'innerHTML', {
          configurable: true,
          set: () => {
            during = view.style.overflowAnchor;
            if (how === 'removes') el.remove();
            if (how === 'fails') throw new Error('swap failed');
          },
        });
        if (how === 'fails') expect(layoutNotice).toThrow('swap failed');
        else layoutNotice();
        expect(during ?? '', how).toBe(how === 'page' ? '' : 'none');
        expect(view.style.overflowAnchor ?? '', how).toBe('');
      }
    } finally {
      page.scrollTop = 0;
      delete (document as unknown as Record<string, unknown>).scrollingElement;
      if (vendor) Object.defineProperty(navigator, 'vendor', vendor);
      else delete (navigator as unknown as Record<string, unknown>).vendor;
      CSS.supports = supports;
    }
  });
});
