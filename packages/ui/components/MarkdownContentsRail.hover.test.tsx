/**
 * The contents rail opens on hover as well as on click (owner, 2026-11-29:
 * "Yes, hover and click"). A mouse resting on a tick opens the panel after
 * HOVER_OPEN_DELAY and not before; moving into the panel keeps it; leaving
 * closes it after HOVER_CLOSE_GRACE; a click (or a press in the hover-opened
 * panel) pins it; touch and pen never hover-open; a button down or a wheel
 * over the rail holds the hover off. With comments the closed rail has no
 * dots (owner, 2026-11-29): resting anywhere on a tick, the end where dots
 * were included, opens the panel, whose rows end with them. In a long
 * document (the closed rail shows 10 of its headings, the open list all) the
 * rested-on row opens under the pointer
 * and a press just after the open only pins; the lit row is the one under
 * the pointer. Escape on an unpinned panel closes it and uses the key (one
 * Escape, one layer), as on a pinned one.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { AnnotationType, type Annotation } from '../types';

const hasDom = typeof document !== 'undefined';
const { MarkdownContentsRail, buildMarkdownContentsModel, HOVER_OPEN_DELAY, HOVER_CLOSE_GRACE, HOVER_PRESS_PINS_ONLY } = (hasDom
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

/** Sixty headings: the closed rail shows 10 of them, the open list all 60 (it scrolls). */
const LONG_MARKDOWN = Array.from({ length: 60 }, (_, index) => `## Section ${index + 1}\n\nSection ${index + 1} details.\n`).join('\n');

/** The scroll element's scrollBy: a wheel over the rail lands there. */
let scrollBy = mock((_options: ScrollToOptions) => {});
/** The scroll element's scrollTo: a pick (a press on an open row) lands there. */
let scrollTo = mock((_options: ScrollToOptions) => {});
let lastViewport: HTMLElement | null = null;

function mountRail(
  props: Partial<import('./MarkdownContentsRail').MarkdownContentsRailProps> = {},
  markdown = MARKDOWN,
  // The highlights drawn after a heading (its index): each one's annotation id.
  highlights: ReadonlyMap<number, readonly string[]> = new Map([[1, [ANNOTATION.id]]]),
): Root {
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
  scrollTo = mock(() => {});
  Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scrollTo });
  scrollBy = mock(() => {});
  Object.defineProperty(viewport, 'scrollBy', { configurable: true, value: scrollBy });
  buildMarkdownContentsModel(markdown).forEach((item, index) => {
    const heading = document.createElement(`h${item.level}`);
    heading.dataset.blockType = 'heading';
    heading.dataset.blockId = item.blockId;
    heading.textContent = item.label;
    heading.getBoundingClientRect = () => new DOMRect(80, 40 + index * 220 - viewport.scrollTop, 500, 32);
    content.append(heading);
    for (const id of highlights.get(index) ?? []) {
      const mark = document.createElement('mark');
      mark.dataset.highlightId = id;
      mark.textContent = ANNOTATION.originalText;
      content.append(mark);
    }
  });
  lastViewport = viewport;
  const root = createRoot(mount);
  act(() => root.render(<MarkdownContentsRail markdown={markdown} scrollViewport={viewport} {...props} />));
  return root;
}

/** The same rail drawn again with new props (the same scroll element). */
function rerender(root: Root, props: Partial<import('./MarkdownContentsRail').MarkdownContentsRailProps>) {
  act(() => root.render(<MarkdownContentsRail markdown={MARKDOWN} scrollViewport={lastViewport} {...props} />));
}

const ROW = 16;
/** The middle of closed slot `slot` (of 10): the nav is centred on the scroll element's middle, 300 px. */
const closedSlotY = (slot: number, slots = 10) => 300 - (slots * ROW) / 2 + slot * ROW + ROW / 2;
/**
 * The open row under a pointer at `y`, as contents-rail.css draws it: the nav
 * centred on 300 px, its list min(rows × 16 px, 62vh, 560 px) tall, scrolled
 * by the list's scrollTop.
 */
function openRowAt(y: number, rows: number): number {
  const height = Math.min(rows * ROW, window.innerHeight * 0.62, 560);
  return Math.floor((y - (300 - height / 2) + list().scrollTop) / ROW);
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const nav = () => document.querySelector<HTMLElement>('nav[aria-label="Document contents"]')!;
const ticks = () => [...document.querySelectorAll<HTMLButtonElement>('[data-contents-index]')];
const surface = () => document.querySelector<HTMLElement>('.pn-contents-rail-surface')!;
const list = () => document.querySelector<HTMLElement>('.pn-contents-rail-list')!;
/** The lit row's heading (its item index), or null. */
const lit = () => {
  const row = document.querySelector<HTMLElement>('[data-contents-index][data-highlighted]');
  return row === null ? null : Number(row.dataset.contentsIndex);
};
const tickFor = (item: number) => document.querySelector<HTMLButtonElement>(`[data-contents-index="${item}"]`)!;
const escape = () => {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => void window.dispatchEvent(event));
  return event;
};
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
    moveOnto(ticks()[1]!, null, { clientY: closedSlotY(1, 5) });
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

  test('a click on a closed rail opens and pins it at once; a press in a hover-opened panel pins it', async () => {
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

  test('with comments, the closed rail has no dot: resting on a commented tick opens the panel, its row ending with the dot', async () => {
    const root = mountRail({ annotations: [ANNOTATION], onSelectAnnotation: () => {} });
    await wait(25);
    expect(document.querySelector('.pn-contents-rail-mark, .pn-contents-rail-more')).toBeNull();
    // Where the dot was (the tick's row, right of its line): the tick itself, and the rest opens the panel.
    const at = { clientX: 1100, clientY: closedSlotY(1, 5) };
    moveOnto(ticks()[1]!, null, at);
    await wait(HOVER_OPEN_DELAY - 80);
    expect(open()).toBe(false);
    await wait(120);
    expect(open()).toBe(true);
    expect(peeking()).toBe(true);
    expect(lit()).toBe(1);
    const dot = document.querySelector<HTMLButtonElement>('.pn-contents-rail-list > .pn-contents-rail-mark[data-row="1"]')!;
    expect(dot).not.toBeNull();
    // Onto the open row's dot: its card, the panel kept, the row still lit.
    moveOnto(dot, ticks()[1]!, at);
    await wait(HOVER_CLOSE_GRACE + 40);
    expect(open()).toBe(true);
    expect(document.querySelector('.pn-contents-rail-card')).not.toBeNull();
    expect(lit()).toBe(1);
    act(() => root.unmount());
  });

  test('Escape closes a hover-opened panel and only it; resting on does not reopen it until the pointer leaves', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(open()).toBe(true);
    expect(peeking()).toBe(true);
    // Unpinned too, the key is used: a host's own Escape (the Inbox's file beside a thread, its full screen) sees that.
    const hostEscapes: string[] = [];
    const host = (event: KeyboardEvent) => hostEscapes.push(event.defaultPrevented ? 'used' : 'host');
    window.addEventListener('keydown', host);
    expect(escape().defaultPrevented).toBe(true);
    window.removeEventListener('keydown', host);
    expect(hostEscapes).toEqual(['used']);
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
  test('a pinned panel’s Escape is used, as before', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    pointer(surface(), 'pointerdown', { buttons: 1 });
    expect(peeking()).toBe(false);
    expect(escape().defaultPrevented).toBe(true);
    expect(open()).toBe(false);
    act(() => root.unmount());
  });

  test('a long document: the rested-on row opens under the pointer, and a press at once only pins', async () => {
    const root = mountRail({}, LONG_MARKDOWN);
    await wait(25);
    expect(ticks()).toHaveLength(10);
    const rested = ticks()[7]!;
    const item = Number(rested.dataset.contentsIndex);
    const y = closedSlotY(7);
    moveOnto(rested, null, { clientY: y });
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    expect(ticks()).toHaveLength(60);
    expect(openRowAt(y, 60)).toBe(item);
    expect(lit()).toBe(item);
    // The click the person aimed at the tick lands now, on whatever row is there: it pins, and goes nowhere.
    pointer(tickFor(item + 3), 'pointerdown', { buttons: 1, clientY: y });
    pointer(tickFor(item + 3), 'pointerup', { clientY: y });
    expect(open()).toBe(true);
    expect(peeking()).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
    // Pinned: the next press goes to its row's heading, as in any open panel.
    pointer(tickFor(item), 'pointerdown', { buttons: 1, clientY: y });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  test('a long document: a press after the short window goes to its row’s heading', async () => {
    const root = mountRail({}, LONG_MARKDOWN);
    await wait(25);
    const rested = ticks()[7]!;
    const item = Number(rested.dataset.contentsIndex);
    moveOnto(rested, null, { clientY: closedSlotY(7) });
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    await wait(HOVER_PRESS_PINS_ONLY);
    pointer(tickFor(item), 'pointerdown', { buttons: 1, clientY: closedSlotY(7) });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(peeking()).toBe(false);
    act(() => root.unmount());
  });

  test('a list that fits without scrolling lights the row under the pointer, and a click after the window goes there', async () => {
    const markdown = LONG_MARKDOWN.split('\n## ').slice(0, 25).join('\n## ');
    const root = mountRail({}, markdown);
    await wait(25);
    expect(ticks()).toHaveLength(10);
    const rested = Number(ticks()[1]!.dataset.contentsIndex);
    const y = closedSlotY(1);
    moveOnto(ticks()[1]!, null, { clientY: y });
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    expect(ticks()).toHaveLength(25);
    // The list fits, so it cannot scroll the rested-on row to the pointer: another row is there, and it is the lit one.
    const under = openRowAt(y, 25);
    expect(under).not.toBe(rested);
    expect(lit()).toBe(under);
    await wait(HOVER_PRESS_PINS_ONLY);
    pointer(tickFor(under), 'pointerdown', { buttons: 1, clientY: y });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(tickFor(under).dataset.current).toBe('');
    act(() => root.unmount());
  });

  test('a long document’s end ticks, where the list cannot scroll far enough, light the row under the pointer', async () => {
    for (const slot of [0, 9]) {
      const root = mountRail({}, LONG_MARKDOWN);
      await wait(25);
      const rested = Number(ticks()[slot]!.dataset.contentsIndex);
      const y = closedSlotY(slot);
      moveOnto(ticks()[slot]!, null, { clientY: y });
      await wait(HOVER_OPEN_DELAY + 40);
      expect(peeking()).toBe(true);
      const under = openRowAt(y, 60);
      expect(under).not.toBe(rested);
      expect(lit()).toBe(under);
      act(() => root.unmount());
      document.body.innerHTML = '';
    }
  });

  test('a long document: a sampled row with comments draws no dot closed; resting on it opens the list at its row, which ends with them', async () => {
    const ids = ['m1', 'm2', 'm3', 'm4'];
    const annotations = ids.map((id) => ({ ...ANNOTATION, id }));
    // Slot 7 of 60 headings (items 42 to 47) is drawn by item 44: its section holds four annotations.
    const root = mountRail({ annotations, onSelectAnnotation: () => {} }, LONG_MARKDOWN, new Map([[44, ids]]));
    await wait(25);
    expect(document.querySelector('.pn-contents-rail-mark, .pn-contents-rail-more')).toBeNull();
    const rested = ticks()[7]!;
    expect(Number(rested.dataset.contentsIndex)).toBe(44);
    expect(rested.getAttribute('aria-label')).toBe('Open document contents at Section 45, 4 annotations');
    const y = closedSlotY(7);
    moveOnto(rested, null, { clientY: y });
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    expect(openRowAt(y, 60)).toBe(44);
    expect(lit()).toBe(44);
    expect([...document.querySelectorAll<HTMLElement>('.pn-contents-rail-mark[data-row="44"]')].map((dot) => dot.dataset.markId)).toEqual(ids);
    act(() => root.unmount());
  });

  test('a hover-opened list that scrolls keeps the wheel, at its ends too; outside the list it is the document’s', async () => {
    const root = mountRail({}, LONG_MARKDOWN);
    await wait(25);
    const rested = ticks()[7]!;
    const item = Number(rested.dataset.contentsIndex);
    moveOnto(rested, null, { clientY: closedSlotY(7) });
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    // 60 rows in a 372 px list, scrolled to its end.
    Object.defineProperty(list(), 'scrollHeight', { configurable: true, value: 960 });
    Object.defineProperty(list(), 'clientHeight', { configurable: true, value: 372 });
    list().scrollTop = 588;
    for (const deltaY of [120, -120]) {
      const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
      act(() => void tickFor(item).dispatchEvent(wheel));
      expect(wheel.defaultPrevented).toBe(false);
    }
    expect(scrollBy).not.toHaveBeenCalled();
    // Over the panel's title area (the surface): the document scrolls.
    const outside = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
    act(() => void surface().dispatchEvent(outside));
    expect(outside.defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenCalledWith({ top: 120, left: 0 });
    act(() => root.unmount());
  });

  test('a hover-opened list too short to scroll hands the wheel to the document', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    Object.defineProperty(list(), 'scrollHeight', { configurable: true, value: 80 });
    Object.defineProperty(list(), 'clientHeight', { configurable: true, value: 80 });
    const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
    act(() => void ticks()[1]!.dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenCalledWith({ top: 120, left: 0 });
    act(() => root.unmount());
  });

  test('a sideways wheel over the rail is the browser’s; a line wheel scrolls by lines', async () => {
    const root = mountRail();
    await wait(25);
    const sideways = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 120, deltaY: 10 });
    act(() => void ticks()[1]!.dispatchEvent(sideways));
    expect(sideways.defaultPrevented).toBe(false);
    expect(scrollBy).not.toHaveBeenCalled();
    const lines = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 3, deltaMode: 1 });
    act(() => void ticks()[1]!.dispatchEvent(lines));
    expect(lines.defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenCalledWith({ top: 48, left: 0 });
    act(() => root.unmount());
  });

  test('new headings drop a pending rest', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[3]!, null);
    await wait(40);
    // The file re-parsed under a resting pointer (the same rail, the same headings' places).
    rerender(root, { markdown: MARKDOWN.replace('Review details.', 'Review details, edited.') });
    await wait(HOVER_OPEN_DELAY + 60);
    expect(ticks()).toHaveLength(5);
    expect(open()).toBe(false);
    act(() => root.unmount());
  });

  test('a panel opened from the keyboard while a rest is pending stays pinned', async () => {
    const root = mountRail();
    await wait(25);
    act(() => ticks()[0]!.focus());
    moveOnto(ticks()[2]!, null);
    await wait(40);
    act(() => void ticks()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(open()).toBe(true);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(false);
    leaveRail(ticks()[2]!);
    await wait(HOVER_CLOSE_GRACE + 80);
    expect(open()).toBe(true);
    act(() => root.unmount());
  });

  test('focus moving into a hover-opened panel pins it', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    act(() => ticks()[3]!.focus());
    expect(peeking()).toBe(false);
    leaveRail(ticks()[1]!);
    await wait(HOVER_CLOSE_GRACE + 80);
    expect(open()).toBe(true);
    act(() => root.unmount());
  });

  test('a hover-opened panel is not kept while the host hides the rail', async () => {
    const root = mountRail();
    await wait(25);
    moveOnto(ticks()[1]!, null);
    await wait(HOVER_OPEN_DELAY + 40);
    expect(peeking()).toBe(true);
    rerender(root, { hidden: true });
    expect(document.querySelector('nav[aria-label="Document contents"]')).toBeNull();
    rerender(root, { hidden: false });
    await wait(25);
    expect(open()).toBe(false);
    act(() => root.unmount());
  });
});
