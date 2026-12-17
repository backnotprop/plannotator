/**
 * The copy shimmer (DOM-gated, DOM_TESTS=1).
 *
 * Failures to catch: a copy with a selection draws no light, or one light per
 * text piece instead of one per line; the light stays on the page; a copy with
 * nothing selected, or from a field, draws one; reduced motion draws any light;
 * the shimmer prevents the copy or writes the clipboard; a Copy button's own
 * text (another handler's write) shimmers the selection; a failure inside
 * throws into the page; a host that did not opt in gets it; the pending marks'
 * light is not taken off again; the person's switch (Settings' Copy shimmer)
 * turned off still leaves a copy listener, a light on copy, or a light in flight.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { COPY_SHIMMER_ATTR, resetCopyShimmer, setCopyShimmer, setCopyShimmerPreference, shimmerCopiedElements } from './copyShimmer';

const hasDom = typeof document !== 'undefined';
const restorers: Array<() => void> = [];

function override(target: object, key: string, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  restorers.push(() => {
    if (original) Object.defineProperty(target, key, original);
    else delete (target as Record<string, unknown>)[key];
  });
}

interface FakeAnimation {
  keyframes: Keyframe[];
  finish: () => void;
  cancelled: boolean;
}

let frames: FrameRequestCallback[] = [];

/** Runs the animation frames asked for so far (the shimmer draws in the frame after the copy). */
function flush(): void {
  const due = frames;
  frames = [];
  for (const cb of due) cb(performance.now());
}

/**
 * Text rects from each span's `data-y` (one 20px line each; `data-x` / `data-w`
 * for a token's place on its line, else 10 and 100), animations that finish
 * when told, animation frames that run on `flush()`.
 */
function stage(html: string): FakeAnimation[] {
  document.body.innerHTML = html;
  const animations: FakeAnimation[] = [];
  frames = [];
  override(window, 'requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  override(window, 'cancelAnimationFrame', () => {});
  override(Range.prototype, 'getClientRects', function (this: Range) {
    const parent = this.startContainer.parentElement;
    const y = parent?.getAttribute('data-y');
    if (y == null || this.collapsed) return [];
    const top = Number(y);
    const left = Number(parent!.getAttribute('data-x') ?? 10);
    const width = Number(parent!.getAttribute('data-w') ?? 100);
    return [{ left, right: left + width, top, bottom: top + 20, width, height: 20, x: left, y: top }];
  });
  override(HTMLElement.prototype, 'animate', function (this: HTMLElement, keyframes: Keyframe[]) {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const fake: FakeAnimation = { keyframes, finish: () => finish(), cancelled: false };
    animations.push(fake);
    return { finished, cancel: () => { fake.cancelled = true; } };
  });
  override(document, 'elementFromPoint', () => null);
  return animations;
}

function selectSpans(first: string, last: string): void {
  const range = document.createRange();
  range.setStart(document.getElementById(first)!.firstChild!, 0);
  const end = document.getElementById(last)!.firstChild as Text;
  range.setEnd(end, end.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** A copy event dispatched at `target`, recording any clipboard write. */
function copy(target: EventTarget = document.body, before?: (event: Event) => void) {
  const writes: string[] = [];
  const event = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { setData: (_: string, v: string) => writes.push(v), getData: () => '' } });
  if (before) document.addEventListener('copy', before, { once: true });
  target.dispatchEvent(event);
  return { event, writes };
}

const layer = () => document.querySelector(`[${COPY_SHIMMER_ATTR}]`);
const THREE_LINES = '<p id="p"><span id="a" data-y="100">alpha alpha</span> <span id="b" data-y="125">beta</span><span id="b2" data-y="125">beta two</span> <span id="c" data-y="150">gamma</span></p>';

afterEach(() => {
  resetCopyShimmer();
  while (restorers.length) restorers.pop()!();
  if (!hasDom) return;
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe('copy shimmer', () => {
  test.skipIf(!hasDom)('a copy with a selection draws one light per line, then takes it away', async () => {
    const animations = stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    const { event, writes } = copy(document.getElementById('b')!);
    flush();

    const drawn = layer();
    expect(drawn?.getAttribute(COPY_SHIMMER_ATTR)).toBe('sweep');
    expect(drawn?.getAttribute('data-lines')).toBe('3');
    expect(drawn?.getAttribute('aria-hidden')).toBe('true');
    // Passive: the copy is the browser's, untouched.
    expect(event.defaultPrevented).toBe(false);
    expect(writes).toEqual([]);
    expect(window.getSelection()!.toString()).toContain('gamma');

    for (const a of animations) a.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('nothing selected, or a copy from a field, draws nothing', () => {
    stage(`${THREE_LINES}<input id="f" value="hello">`);
    setCopyShimmer(true);
    copy();
    flush();
    expect(layer()).toBeNull();

    selectSpans('a', 'c');
    const field = document.getElementById('f') as HTMLInputElement;
    field.focus();
    copy(field);
    flush();
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('reduced motion: no light, over a selection or over pending marks', () => {
    const animations = stage(`${THREE_LINES}<p><mark id="m">beta</mark></p>`);
    override(HTMLElement.prototype, 'getClientRects', () => [{ left: 10, right: 110, top: 175, bottom: 195, width: 100, height: 20, x: 10, y: 175 }]);
    override(window, 'matchMedia', (query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }));
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    flush();
    const mark = document.getElementById('m')!;
    shimmerCopiedElements([mark]);
    flush();

    expect(layer()).toBeNull();
    expect(mark.style.getPropertyValue('background-image')).toBe('');
    expect(animations).toEqual([]);
  });

  test.skipIf(!hasDom)('a copy another handler wrote with its own text (a Copy button) does not shimmer the selection', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy(document.body, (event) => event.preventDefault());
    flush();
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('a failure inside is swallowed: no light, no error', () => {
    stage(THREE_LINES);
    override(Range.prototype, 'getClientRects', () => { throw new Error('boom'); });
    setCopyShimmer(true);
    selectSpans('a', 'c');
    const errors: unknown[] = [];
    const onError = (e: Event) => errors.push(e);
    window.addEventListener('error', onError);
    restorers.push(() => window.removeEventListener('error', onError));
    const { event } = copy();
    flush();
    expect(errors).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('off unless the host turns it on', () => {
    stage(THREE_LINES);
    selectSpans('a', 'c');
    copy();
    flush();
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('pending marks get the light under their words and give their own style back', async () => {
    const animations = stage('<p><mark id="m1" style="color: black">alpha</mark> <mark id="m2">beta</mark></p>');
    const marks = [document.getElementById('m1')!, document.getElementById('m2')!];
    override(HTMLElement.prototype, 'getClientRects', function (this: HTMLElement) {
      const top = this.id === 'm1' ? 100 : 125;
      return [{ left: 10, right: 110, top, bottom: top + 20, width: 100, height: 20, x: 10, y: top }];
    });
    setCopyShimmer(true);
    shimmerCopiedElements(marks);
    flush();

    for (const m of marks) {
      expect(m.style.getPropertyValue('background-image')).toContain('linear-gradient');
      expect(m.style.getPropertyValue('background-attachment')).toBe('fixed');
    }
    expect(document.querySelector('div[aria-hidden]')).toBeNull();

    for (const a of animations) a.finish();
    await Promise.resolve();
    await Promise.resolve();
    for (const m of marks) {
      expect(m.style.getPropertyValue('background-image')).toBe('');
      expect(m.hasAttribute(COPY_SHIMMER_ATTR)).toBe(false);
    }
    expect(marks[0]!.style.getPropertyValue('color')).toBe('black');
  });
});

/** Counts the `copy` listeners added to and removed from window from now on. */
function watchCopyListeners() {
  const counts = { added: 0, removed: 0 };
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  override(window, 'addEventListener', (type: string, ...rest: unknown[]) => {
    if (type === 'copy') counts.added++;
    return (add as (...args: unknown[]) => void)(type, ...rest);
  });
  override(window, 'removeEventListener', (type: string, ...rest: unknown[]) => {
    if (type === 'copy') counts.removed++;
    return (remove as (...args: unknown[]) => void)(type, ...rest);
  });
  return counts;
}

describe('the person\'s switch', () => {
  test.skipIf(!hasDom)('off: no copy listener, and a copy or pending marks draw nothing, even with the host on', () => {
    stage('<p><span id="a" data-y="100">alpha</span> <mark id="m">beta</mark></p>');
    const listeners = watchCopyListeners();
    setCopyShimmerPreference(false);
    setCopyShimmer(true);
    expect(listeners.added).toBe(0);

    selectSpans('a', 'a');
    copy();
    flush();
    expect(layer()).toBeNull();

    const mark = document.getElementById('m')!;
    override(mark, 'getClientRects', () => [{ left: 10, right: 110, top: 100, bottom: 120, width: 100, height: 20, x: 10, y: 100 }]);
    shimmerCopiedElements([mark]);
    flush();
    expect(mark.style.getPropertyValue('background-image')).toBe('');
  });

  test.skipIf(!hasDom)('on (the default) shimmers; turning it back on works without a reload', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    flush();
    expect(layer()).not.toBeNull();

    setCopyShimmerPreference(false);
    setCopyShimmerPreference(true);
    copy();
    flush();
    expect(layer()).not.toBeNull();
  });

  test.skipIf(!hasDom)('turning it off ends a light in flight and removes the listener', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    const listeners = watchCopyListeners();
    selectSpans('a', 'c');
    copy();
    flush();
    expect(layer()).not.toBeNull();

    setCopyShimmerPreference(false);
    expect(layer()).toBeNull();
    expect(listeners.removed).toBe(1);
  });

  test.skipIf(!hasDom)('turning it off between the copy and its frame draws nothing', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    setCopyShimmerPreference(false);
    flush();
    expect(layer()).toBeNull();
  });
});

/** Every change to the page from now until `take()`: childList, attributes, text, the whole tree. */
function watchPage() {
  const observer = new MutationObserver(() => {});
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  restorers.push(() => observer.disconnect());
  return { take: () => observer.takeRecords() };
}

describe('the copy itself', () => {
  test.skipIf(!hasDom)('nothing is written to the page while the copy event runs: the layer comes in the next frame', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    const before = document.body.innerHTML;
    const page = watchPage();

    copy(document.getElementById('b')!);
    // What the browser serialises for the clipboard is the page right after the handlers return.
    expect(page.take()).toEqual([]);
    expect(document.body.innerHTML).toBe(before);
    expect(layer()).toBeNull();

    flush();
    expect(layer()).not.toBeNull();
    // The watcher does see writes: the frame's are recorded.
    expect(page.take().length).toBeGreaterThan(0);
  });

  test.skipIf(!hasDom)('pending marks are not restyled while the copy event runs either', () => {
    stage('<p><mark id="m1">alpha</mark> <mark id="m2">beta</mark></p>');
    const marks = [document.getElementById('m1')!, document.getElementById('m2')!];
    override(HTMLElement.prototype, 'getClientRects', function (this: HTMLElement) {
      const top = this.id === 'm1' ? 100 : 125;
      return [{ left: 10, right: 110, top, bottom: top + 20, width: 100, height: 20, x: 10, y: top }];
    });
    setCopyShimmer(true);
    const page = watchPage();
    // As useHighlightCopy calls it: inside a copy listener, after it wrote the clipboard.
    copy(document.body, () => shimmerCopiedElements(marks));
    expect(page.take()).toEqual([]);
    expect(marks[0]!.getAttribute('style')).toBeNull();

    flush();
    expect(marks[0]!.style.getPropertyValue('background-image')).toContain('linear-gradient');
    expect(page.take().length).toBeGreaterThan(0);
  });

  test.skipIf(!hasDom)('a throw after the layer went in takes it out again: the page is as before', () => {
    stage(THREE_LINES);
    // animate() runs after the layer is in the page.
    override(HTMLElement.prototype, 'animate', () => { throw new Error('boom'); });
    setCopyShimmer(true);
    selectSpans('a', 'c');
    const before = document.body.innerHTML;
    copy();
    expect(() => flush()).not.toThrow();
    expect(layer()).toBeNull();
    expect(document.body.innerHTML).toBe(before);
  });

  test.skipIf(!hasDom)('a throw after the marks were restyled gives them their own style back', () => {
    stage('<p><mark id="m1" style="color: black">alpha</mark> <mark id="m2">beta</mark></p>');
    const marks = [document.getElementById('m1')!, document.getElementById('m2')!];
    override(HTMLElement.prototype, 'getClientRects', function (this: HTMLElement) {
      const top = this.id === 'm1' ? 100 : 125;
      return [{ left: 10, right: 110, top, bottom: top + 20, width: 100, height: 20, x: 10, y: top }];
    });
    let calls = 0;
    // The first mark is restyled and animated, the second throws mid-way.
    override(HTMLElement.prototype, 'animate', () => {
      if (++calls > 1) throw new Error('boom');
      return { finished: new Promise(() => {}), cancel() {} };
    });
    setCopyShimmer(true);
    shimmerCopiedElements(marks);
    expect(() => flush()).not.toThrow();
    expect(calls).toBe(2);
    for (const m of marks) {
      for (const p of ['background-image', 'background-attachment', 'background-repeat', 'background-size', 'background-position']) {
        expect(m.style.getPropertyValue(p)).toBe('');
      }
      expect(m.hasAttribute(COPY_SHIMMER_ATTR)).toBe(false);
      expect(m.hasAttribute('data-lines')).toBe(false);
    }
    expect(marks[0]!.style.getPropertyValue('color')).toBe('black');
  });
});

describe('what plays', () => {
  test.skipIf(!hasDom)('a long pending highlight scrolled mostly out of view restyles and animates only the marks on screen', () => {
    override(window, 'innerHeight', 300);
    // 50 marks (one per token or line), 25px apart from y 100: only the first 8 start above the viewport's bottom.
    const animations = stage(`<p>${Array.from({ length: 50 }, (_, i) => `<mark id="k${i}">tok</mark>`).join(' ')}</p>`);
    const marks = Array.from(document.querySelectorAll<HTMLElement>('mark'));
    override(HTMLElement.prototype, 'getClientRects', function (this: HTMLElement) {
      const i = Number(this.id.slice(1));
      const top = 100 + i * 25;
      return [{ left: 10, right: 110, top, bottom: top + 20, width: 100, height: 20, x: 10, y: top }];
    });
    setCopyShimmer(true);
    shimmerCopiedElements(marks);
    flush();

    const touched = marks.filter((m) => m.style.getPropertyValue('background-image') !== '');
    expect(touched.map((m) => m.id)).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7']);
    expect(animations.length).toBe(8);
    for (const m of marks.slice(8)) expect(m.getAttribute('style')).toBeNull();
  });

  test.skipIf(!hasDom)('a code block of more than 20 highlighted lines (many tokens a line) plays: the cap counts merged lines, not tokens', () => {
    override(window, 'innerHeight', 2_000);
    // 30 lines of 20 touching tokens: 600 rects, 30 line pieces.
    const lines = Array.from({ length: 30 }, (_, line) =>
      `<div>${Array.from({ length: 20 }, (_, tok) => `<span id="t${line}-${tok}" data-y="${100 + line * 20}" data-x="${10 + tok * 8}" data-w="8">x</span>`).join('')}</div>`,
    ).join('');
    stage(`<pre>${lines}</pre>`);
    setCopyShimmer(true);
    selectSpans('t0-0', 't29-19');
    copy();
    flush();
    expect(layer()?.getAttribute('data-lines')).toBe('30');
  });

  test.skipIf(!hasDom)('a pending highlight over more than 20 lines of code (a mark per token) plays under its marks', () => {
    override(window, 'innerHeight', 2_000);
    const animations = stage(`<pre>${Array.from({ length: 30 }, (_, line) => `<div>${Array.from({ length: 20 }, (_, tok) => `<mark data-line="${line}" data-tok="${tok}">x</mark>`).join('')}</div>`).join('')}</pre>`);
    override(HTMLElement.prototype, 'getClientRects', function (this: HTMLElement) {
      const top = 100 + Number(this.dataset.line) * 20;
      const left = 10 + Number(this.dataset.tok) * 8;
      return [{ left, right: left + 8, top, bottom: top + 20, width: 8, height: 20, x: left, y: top }];
    });
    setCopyShimmer(true);
    const marks = Array.from(document.querySelectorAll('mark'));
    shimmerCopiedElements(marks);
    flush();
    expect(marks[0]!.getAttribute('data-lines')).toBe('30');
    expect(animations).toHaveLength(600);
  });

  test.skipIf(!hasDom)('more than 200 visible line pieces play nothing', () => {
    override(window, 'innerHeight', 20_000);
    const lines = Array.from({ length: 201 }, (_, i) => `<div><span id="l${i}" data-y="${100 + i * 20}">line</span></div>`).join('');
    stage(lines);
    setCopyShimmer(true);
    selectSpans('l0', 'l200');
    copy();
    flush();
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('a popover over one end of a line leaves that line unlit, not just one over its middle', () => {
    stage(`${THREE_LINES}<div id="popover"></div>`);
    const popover = document.getElementById('popover')!;
    // Over the right end of the middle line only: its centre is clear.
    override(document, 'elementFromPoint', (x: number, y: number) => (y > 125 && y < 145 && x > 100 ? popover : null));
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    flush();
    expect(layer()?.getAttribute('data-lines')).toBe('2');
  });
});

describe('ending', () => {
  test.skipIf(!hasDom)('a second copy mid-light leaves one layer, ends the first, and cleans up', async () => {
    const animations = stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    flush();
    const first = layer();
    const firstAnimations = [...animations];
    expect(first).not.toBeNull();

    copy();
    flush();
    expect(document.querySelectorAll(`[${COPY_SHIMMER_ATTR}]`).length).toBe(1);
    expect(first!.isConnected).toBe(false);
    for (const a of firstAnimations) expect(a.cancelled).toBe(true);

    for (const a of animations) a.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('two copies in one frame draw once: the first copy\'s waiting job is cancelled, not drawn and replaced', () => {
    const animations = stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    flush();
    const perLight = animations.length;
    expect(perLight).toBeGreaterThan(0);

    copy();
    copy();
    flush();
    // One more light's animations, not two.
    expect(animations.length - perLight).toBe(perLight);
    expect(document.querySelectorAll(`[${COPY_SHIMMER_ATTR}]`).length).toBe(1);
  });

  test.skipIf(!hasDom)('a scroll or a press ends the light at once', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    flush();
    expect(layer()).not.toBeNull();
    document.body.dispatchEvent(new Event('scroll'));
    expect(layer()).toBeNull();

    copy();
    flush();
    expect(layer()).not.toBeNull();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(layer()).toBeNull();
  });
});
