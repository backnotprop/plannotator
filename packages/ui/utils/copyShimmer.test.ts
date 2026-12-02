/**
 * The copy shimmer (DOM-gated, DOM_TESTS=1).
 *
 * Failures to catch: a copy with a selection draws no light, or one light per
 * text piece instead of one per line; the light stays on the page; a copy with
 * nothing selected, or from a field, draws one; reduced motion still travels;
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

/** Text rects from each span's `data-y` (one 20px line each), animations that finish when told. */
function stage(html: string): FakeAnimation[] {
  document.body.innerHTML = html;
  const animations: FakeAnimation[] = [];
  override(Range.prototype, 'getClientRects', function (this: Range) {
    const y = this.startContainer.parentElement?.getAttribute('data-y');
    if (y == null || this.collapsed) return [];
    const top = Number(y);
    return [{ left: 10, right: 110, top, bottom: top + 20, width: 100, height: 20, x: 10, y: top }];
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
    expect(layer()).toBeNull();

    selectSpans('a', 'c');
    const field = document.getElementById('f') as HTMLInputElement;
    field.focus();
    copy(field);
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('reduced motion brightens in place: nothing travels', () => {
    const animations = stage(THREE_LINES);
    override(window, 'matchMedia', (query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} }));
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();

    expect(layer()?.getAttribute(COPY_SHIMMER_ATTR)).toBe('reduced');
    expect(animations.length).toBeGreaterThan(0);
    for (const a of animations) for (const frame of a.keyframes) expect(frame.transform).toBeUndefined();
  });

  test.skipIf(!hasDom)('a copy another handler wrote with its own text (a Copy button) does not shimmer the selection', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy(document.body, (event) => event.preventDefault());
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
    expect(errors).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
    expect(layer()).toBeNull();
  });

  test.skipIf(!hasDom)('off unless the host turns it on', () => {
    stage(THREE_LINES);
    selectSpans('a', 'c');
    copy();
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
    expect(layer()).toBeNull();

    const mark = document.getElementById('m')!;
    override(mark, 'getClientRects', () => [{ left: 10, right: 110, top: 100, bottom: 120, width: 100, height: 20, x: 10, y: 100 }]);
    shimmerCopiedElements([mark]);
    expect(mark.style.getPropertyValue('background-image')).toBe('');
  });

  test.skipIf(!hasDom)('on (the default) shimmers; turning it back on works without a reload', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    selectSpans('a', 'c');
    copy();
    expect(layer()).not.toBeNull();

    setCopyShimmerPreference(false);
    setCopyShimmerPreference(true);
    copy();
    expect(layer()).not.toBeNull();
  });

  test.skipIf(!hasDom)('turning it off ends a light in flight and removes the listener', () => {
    stage(THREE_LINES);
    setCopyShimmer(true);
    const listeners = watchCopyListeners();
    selectSpans('a', 'c');
    copy();
    expect(layer()).not.toBeNull();

    setCopyShimmerPreference(false);
    expect(layer()).toBeNull();
    expect(listeners.removed).toBe(1);
  });
});
