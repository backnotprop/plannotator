/**
 * The contents rail opens on hover as well as on click (owner, 2026-11-29:
 * "Yes, hover and click"). A mouse resting on a tick opens the panel after
 * HOVER_OPEN_DELAY and not before; moving into the panel keeps it; leaving
 * closes it after HOVER_CLOSE_GRACE; a click (or a press in the hover-opened
 * panel) pins it; touch and pen never hover-open; a button down or a wheel
 * over the rail holds the hover off; a closed rail's dot shows its card and
 * does not open the panel.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { AnnotationType, type Annotation } from '../types';

const hasDom = typeof document !== 'undefined';
const { MarkdownContentsRail, buildMarkdownContentsModel, HOVER_OPEN_DELAY, HOVER_CLOSE_GRACE } = (hasDom
  ? await import('./MarkdownContentsRail')
  : {}) as typeof import('./MarkdownContentsRail');

const MARKDOWN = `# Overview

Opening context.

## Planning

Planning details.

### Risks

Risk details.

## Review

Review details.

#### Evidence

Evidence details.
`;

const ANNOTATION: Annotation = {
  id: 'c1',
  blockId: '',
  startOffset: 0,
  endOffset: 0,
  type: AnnotationType.COMMENT,
  text: 'Size it from the peak retry rate.',
  originalText: 'Four workers to start',
  createdA: Date.now() - 120_000,
  author: 'Charlie Dunn',
};

/** The scroll element's scrollBy: a wheel over the rail lands there. */
let scrollBy = mock((_options: ScrollToOptions) => {});

function mountRail(props: Partial<import('./MarkdownContentsRail').MarkdownContentsRailProps> = {}): Root {
  window.matchMedia = ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
  const frame = document.createElement('div');
  const viewport = document.createElement('div');
  const content = document.createElement('div');
  const mount = document.createElement('div');
  content.dataset.documentReadContent = '';
  frame.append(viewport, mount);
  viewport.append(content);
  document.body.append(frame);
  viewport.getBoundingClientRect = () => new DOMRect(320, 0, 800, 600);
  content.getBoundingClientRect = () => new DOMRect(320, 0, 538, 1200);
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 });
  Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 1200 });
  Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: mock(() => {}) });
  scrollBy = mock(() => {});
  Object.defineProperty(viewport, 'scrollBy', { configurable: true, value: scrollBy });
  buildMarkdownContentsModel(MARKDOWN).forEach((item, index) => {
    const heading = document.createElement(`h${item.level}`);
    heading.dataset.blockType = 'heading';
    heading.dataset.blockId = item.blockId;
    heading.textContent = item.label;
    heading.getBoundingClientRect = () => new DOMRect(80, 40 + index * 220 - viewport.scrollTop, 500, 32);
    content.append(heading);
    if (index === 1) {
      const mark = document.createElement('mark');
      mark.dataset.highlightId = ANNOTATION.id;
      mark.textContent = ANNOTATION.originalText;
      content.append(mark);
    }
  });
  const root = createRoot(mount);
  act(() => root.render(<MarkdownContentsRail markdown={MARKDOWN} scrollViewport={viewport} {...props} />));
  return root;
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const nav = () => document.querySelector<HTMLElement>('nav[aria-label="Document contents"]')!;
const ticks = () => [...document.querySelectorAll<HTMLButtonElement>('[data-contents-index]')];
const surface = () => document.querySelector<HTMLElement>('.pn-contents-rail-surface')!;
const open = () => nav().dataset.revealed === '';
const peeking = () => nav().dataset.peek === '';

type PointerInit = { pointerType?: string; buttons?: number; clientX?: number; clientY?: number; relatedTarget?: EventTarget | null };

function pointer(target: EventTarget, type: string, init: PointerInit = {}) {
  act(
    () =>
      void target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse', buttons: 0, clientX: 900, clientY: 300, ...init }),
      ),
  );
}

/** The pointer moves from `from` (or outside) onto `to`, as a browser reports it. */
function moveOnto(to: Element, from: Element | null, init: PointerInit = {}) {
  if (from !== null) pointer(from, 'pointerout', { ...init, relatedTarget: to });
  pointer(to, 'pointerover', { ...init, relatedTarget: from ?? document.body });
  pointer(to, 'pointermove', init);
}

/** The pointer leaves the rail from `from` for the document. */
function leaveRail(from: Element, init: PointerInit = {}) {
  pointer(from, 'pointerout', { ...init, relatedTarget: document.body });
  pointer(document.body, 'pointerover', { ...init, relatedTarget: from });
}

const realRaf = hasDom ? globalThis.requestAnimationFrame : undefined;
const realCaf = hasDom ? globalThis.cancelAnimationFrame : undefined;
const realMatchMedia = hasDom ? window.matchMedia : undefined;

beforeAll(() => {
  if (!hasDom) return;
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 0)) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((handle: number) => window.clearTimeout(handle)) as typeof cancelAnimationFrame;
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.requestAnimationFrame = realRaf!;
  globalThis.cancelAnimationFrame = realCaf!;
  window.matchMedia = realMatchMedia!;
});

beforeEach(() => {
  if (hasDom) document.body.innerHTML = '';
});

afterEach(() => {
  if (hasDom) document.body.innerHTML = '';
});

describe.if(hasDom)('Contents rail: open on hover as well as on click', () => {
  test('a mouse resting on a tick opens the panel after the delay, not before', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY - 80);
    expect(open()).toBe(false);
    expect(ticks()[1]!.getAttribute('aria-expanded')).toBe('false');
    await wait(120);
    expect(open()).toBe(true);
    expect(peeking()).toBe(true);
    expect(ticks().every((tick) => tick.getAttribute('aria-expanded') === 'true')).toBe(true);
    // The row under the pointer is the one lit.
    expect(ticks()[1]!.dataset.highlighted).toBe('');
    act(() => root.unmount());
  });

  test('passing over the rail does not open it', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[2]!, null);
    await wait(30);
    leaveRail(ticks()[2]!);
    await wait(HOVER_OPEN_DELAY + 80);
    expect(open()).toBe(false);
    act(() => root.unmount());
  });

  test('moving into the panel keeps it open; leaving closes it after the grace, coming back in time keeps it', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[0]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(open()).toBe(true);
    // Along the rows into the labels, then onto the panel's title area (the surface).
    moveOnto(ticks()[3]!, ticks()[0]!);
    moveOnto(surface(), ticks()[3]!);
    await wait(HOVER_CLOSE_GRACE + 80);
    expect(open()).toBe(true);
    // Out and back within the grace: still open.
    leaveRail(surface());
    await wait(HOVER_CLOSE_GRACE - 120);
    moveOnto(ticks()[2]!, null);
    await wait(HOVER_CLOSE_GRACE + 80);
    expect(open()).toBe(true);
    // Out for good: open through the grace, closed after it.
    leaveRail(ticks()[2]!);
    await wait(HOVER_CLOSE_GRACE - 120);
    expect(open()).toBe(true);
    await wait(160);
    expect(open()).toBe(false);
    expect(nav().dataset.peek).toBeUndefined();
    expect(ticks().every((tick) => tick.getAttribute('aria-expanded') === 'false')).toBe(true);
    act(() => root.unmount());
  });

  test('a click opens and pins as before; a press in a hover-opened panel pins it', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    pointer(ticks()[1]!, 'pointerdown', { buttons: 1 });
    expect(open()).toBe(true);
    expect(peeking()).toBe(false);
    leaveRail(ticks()[1]!);
    await wait(HOVER_CLOSE_GRACE + 100);
    expect(open()).toBe(true);
    // It closes as before: a press outside.
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(open()).toBe(false);

    moveOnto(ticks()[2]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    pointer(surface(), 'pointerdown', { buttons: 1 });
    expect(open()).toBe(true);
    expect(peeking()).toBe(false);
    leaveRail(surface());
    await wait(HOVER_CLOSE_GRACE + 100);
    expect(open()).toBe(true);
    act(() => root.unmount());
  });

  test('touch and pen never hover-open; a tap opens and stays open', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null, { pointerType: 'touch' });
    moveOnto(ticks()[2]!, null, { pointerType: 'pen' });
    await wait(HOVER_OPEN_DELAY + 80);
    expect(open()).toBe(false);
    pointer(ticks()[1]!, 'pointerdown', { pointerType: 'touch', buttons: 1 });
    leaveRail(ticks()[1]!, { pointerType: 'touch' });
    act(() => ticks()[1]!.click());
    await wait(HOVER_CLOSE_GRACE + 100);
    expect(open()).toBe(true);
    expect(peeking()).toBe(false);
    act(() => root.unmount());
  });

  test('a button down holds the hover off until the pointer leaves the rail', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null, { buttons: 1 });
    await wait(HOVER_OPEN_DELAY + 60);
    expect(open()).toBe(false);
    // Released on the rail: resting there still does not open it.
    pointer(ticks()[1]!, 'pointermove', { clientY: 310 });
    await wait(HOVER_OPEN_DELAY + 60);
    expect(open()).toBe(false);
    // Out and back in: it does.
    leaveRail(ticks()[1]!);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(open()).toBe(true);
    act(() => root.unmount());
  });

  test('a wheel over the rail scrolls the document and cancels the rest; it opens again once the pointer moves', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(40);
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
    act(() => void ticks()[1]!.dispatchEvent(wheel));
    // The rail sits beside the scroll element, not in it: the wheel is handed to it.
    expect(scrollBy).toHaveBeenCalledWith({ top: 120, left: 0 });
    expect(wheel.defaultPrevented).toBe(true);
    // A pinch zoom is the browser's.
    const pinch = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 10 });
    // happy-dom's WheelEvent takes no modifier keys from its init.
    Object.defineProperty(pinch, 'ctrlKey', { value: true });
    act(() => void ticks()[1]!.dispatchEvent(pinch));
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(pinch.defaultPrevented).toBe(false);
    await wait(HOVER_OPEN_DELAY + 60);
    expect(open()).toBe(false);
    // The pointer has not moved: still closed.
    pointer(ticks()[1]!, 'pointermove');
    await wait(HOVER_OPEN_DELAY + 60);
    expect(open()).toBe(false);
    pointer(ticks()[1]!, 'pointermove', { clientY: 310 });
    await wait(HOVER_OPEN_DELAY + 40);
    expect(open()).toBe(true);
    act(() => root.unmount());
  });

  test('a closed rail’s dot shows its card and does not open the panel', async () => {
    const root = mountRail({ annotations: [ANNOTATION], onSelectAnnotation: () => {} });
    await wait(25);
    const dot = document.querySelector<HTMLButtonElement>('.pn-contents-rail-mark')!;
    moveOnto(dot, null);
    await wait(HOVER_OPEN_DELAY + 80);
    expect(open()).toBe(false);
    expect(document.querySelector('.pn-contents-rail-card')).not.toBeNull();
    // From the dot onto a tick: the rest starts there.
    moveOnto(ticks()[1]!, dot);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(open()).toBe(true);
    act(() => root.unmount());
  });

  test('Escape closes a hover-opened panel; resting on does not reopen it until the pointer leaves', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(open()).toBe(true);
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(open()).toBe(false);
    pointer(ticks()[1]!, 'pointermove', { clientY: 310 });
    await wait(HOVER_OPEN_DELAY + 60);
    expect(open()).toBe(false);
    leaveRail(ticks()[1]!);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(open()).toBe(true);
    act(() => root.unmount());
  });
});
