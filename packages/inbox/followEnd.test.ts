/**
 * After a Send the thread stays at its end (followEnd.ts), without a browser: what moves the view and what lets go of
 * it. inbox-send-lands-at-end.spec.ts proves the same in Chromium and WebKit, painted frame by painted frame.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { followEnd } from './followEnd';

type Listener = (event?: unknown) => void;
const real = { ResizeObserver: globalThis.ResizeObserver, MutationObserver: globalThis.MutationObserver, window: globalThis.window, document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame };
let resized: Listener[] = [];

beforeEach(() => {
  resized = [];
  globalThis.ResizeObserver = class {
    constructor(callback: Listener) {
      resized.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  globalThis.MutationObserver = undefined as unknown as typeof MutationObserver;
  // No frames here, whether or not a DOM is loaded (DOM_TESTS=1): each check below runs at once, never on a frame to come.
  globalThis.requestAnimationFrame = undefined as unknown as typeof requestAnimationFrame;
  globalThis.window = { addEventListener() {}, removeEventListener() {} } as unknown as typeof window;
  globalThis.document = { getSelection: () => null } as unknown as typeof document;
});
afterEach(() => {
  Object.assign(globalThis, real);
});

/** A thread's scrolling body as a browser keeps it: scrollTop between 0 and the end, a scroll event for each move. */
function thread(scrollHeight: number, clientHeight: number, at: number) {
  let top = at;
  const listeners: Listener[] = [];
  const wheels: Listener[] = [];
  const body = {
    clientHeight,
    scrollHeight,
    children: [],
    contains: () => true,
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      top = Math.max(0, Math.min(value, body.scrollHeight - body.clientHeight));
    },
    addEventListener: (type: string, listener: Listener) => void (type === 'scroll' ? listeners : type === 'wheel' ? wheels : []).push(listener),
    removeEventListener() {},
  };
  const follow = followEnd(body as unknown as HTMLElement);
  const scrolled = () => listeners.forEach((listener) => listener());
  return {
    follow,
    at: () => top,
    end: () => body.scrollHeight - body.clientHeight,
    /** The content changes height: the browser clamps, the observers run, then the scroll event comes. */
    grow(by: number) {
      body.scrollHeight += by;
      body.scrollTop = top;
      resized.forEach((callback) => callback());
      scrolled();
    },
    /** The view changes height (the reply box opens or closes, a phone's keyboard). */
    view(height: number) {
      body.clientHeight = height;
      body.scrollTop = top;
      resized.forEach((callback) => callback());
      scrolled();
    },
    /** The browser moves the view while the content grows, and its scroll event comes before any observer. */
    shift(by: number, grown: number) {
      body.scrollHeight += grown;
      body.scrollTop = top + by;
      scrolled();
    },
    wheel: (deltaY: number) => wheels.forEach((listener) => listener({ deltaY })),
    scroll(by: number) {
      if (by < 0) wheels.forEach((listener) => listener({ deltaY: by }));
      body.scrollTop = top + by;
      scrolled();
    },
    message: (y: number) => ({ isConnected: true, offsetTop: y, clientTop: 0, hasAttribute: () => false }) as unknown as HTMLElement,
  };
}

test('from a Send, whatever grows, shrinks or resizes leaves the view at the end', () => {
  const t = thread(3000, 600, 800);
  t.follow.start();
  expect(t.at()).toBe(2400);
  for (const change of [() => t.grow(70), () => t.grow(48), () => t.view(760), () => t.grow(-30), () => t.view(520), () => t.grow(200)]) {
    change();
    expect(t.at()).toBe(t.end());
  }
});

test('a scroll up lets go, however small; a scroll back to the end, or the next Send, holds again', () => {
  const t = thread(3000, 600, 800);
  t.follow.start();
  t.scroll(-10);
  const reading = t.at();
  // Ten pixels up is still near the end: an arrival is not followed either, and a step back down short of it changes nothing.
  expect(t.follow.arrived(t.message(3000))).toBe(true);
  t.grow(300);
  expect(t.at()).toBe(reading);
  t.scroll(4);
  t.grow(50);
  expect(t.at()).toBe(reading + 4);
  t.scroll(1000);
  t.grow(90);
  expect(t.at()).toBe(t.end());
  t.scroll(-500);
  t.follow.start();
  expect(t.at()).toBe(t.end());
});

test('the browser moving the view up as the thread changes size, and growing before it says so, is not the person', () => {
  const t = thread(3000, 600, 800);
  t.follow.start();
  t.shift(-120, 20);
  expect(t.at()).toBe(t.end());
});

test('the browser moving the view up by itself right after a change, with every size the same, is not the person; later it is', () => {
  const now = performance.now;
  let time = 5000;
  performance.now = () => time;
  try {
    const t = thread(3000, 600, 800);
    t.follow.start();
    t.grow(120);
    time += 86;
    t.shift(-20, 0);
    expect(t.at()).toBe(t.end());
    // Long after any change, with no wheel, finger or key seen (a screen reader's scroll): the person's.
    time += 2000;
    t.shift(-20, 0);
    const reading = t.at();
    expect(reading).toBe(t.end() - 20);
    t.grow(80);
    expect(t.at()).toBe(reading);
  } finally {
    performance.now = now;
  }
});

test('a wheel up counts as the person even while the thread changes size, but not one from before the Send', () => {
  const t = thread(3000, 600, 800);
  t.wheel(-40);
  t.follow.start();
  t.shift(-120, 20);
  expect(t.at()).toBe(t.end());
  t.wheel(-40);
  const before = t.at();
  t.shift(-40, 20);
  t.grow(200);
  expect(t.at()).toBe(before - 40);
});

test('with no Send, a thread read to its end is not held there', () => {
  const t = thread(3000, 600, 800);
  t.scroll(5000);
  t.grow(400);
  expect(t.at()).toBe(2400);
});

test('a reply taller than the view stops at its first line, and what follows it does not move it', () => {
  const t = thread(3000, 600, 2400);
  t.follow.start();
  expect(t.follow.arrived(t.message(3000))).toBe(true);
  t.grow(1500);
  expect(t.at()).toBe(3000);
  t.follow.arrived(t.message(4500));
  t.grow(100);
  expect(t.at()).toBe(3000);
});

test('a jump elsewhere lets go', () => {
  const t = thread(3000, 600, 800);
  t.follow.start();
  t.follow.stop();
  t.grow(400);
  expect(t.at()).toBe(2400);
  expect(t.follow.arrived(t.message(3000))).toBe(false);
});

test('slow upward scrolling in one-pixel steps keeps the reading position as content grows', () => {
  const t = thread(3000, 600, 2400);
  t.follow.start();
  for (let i = 0; i < 60; i++) t.scroll(-1);
  const reading = t.at();
  t.grow(120);
  expect(t.at()).toBe(reading);
});

test('finishing Send preserves the first line of a long reply that arrived during the send', () => {
  const t = thread(3000, 600, 2400);
  t.follow.start();
  t.follow.arrived(t.message(3000));
  t.grow(1500);
  expect(t.at()).toBe(3000);
  t.follow.settle();
  expect(t.at()).toBe(3000);
});

test('opening a file beside the thread during Send leaves the reading position in the narrower pane', () => {
  const t = thread(3000, 600, 2400);
  t.follow.start();
  t.follow.stop();
  // Rewrapping makes the thread taller without changing the scroll offset.
  t.grow(400);
  t.follow.settle();
  expect(t.at()).toBe(2400);
});

test('a late browser adjustment after the last write follows the end, but a hand takes over immediately', () => {
  const saved = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, matchMedia: globalThis.matchMedia };
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  try {
    globalThis.matchMedia = () => ({ matches: true } as MediaQueryList);
    globalThis.requestAnimationFrame = (tick) => { frames.set(++id, tick); return id; };
    globalThis.cancelAnimationFrame = (key) => { frames.delete(key); };
    const paint = () => {
      for (const [key, tick] of [...frames]) {
        frames.delete(key);
        tick(0);
      }
    };
    const t = thread(3000, 600, 800);
    t.follow.start();
    expect(t.at()).toBe(t.end()); // reduced motion
    t.shift(-51, 0);
    paint();
    expect(t.at()).toBe(t.end());
    t.wheel(-1);
    t.scroll(-10);
    paint();
    expect(t.at()).toBe(t.end() - 10);
    t.follow.dispose();
  } finally {
    Object.assign(globalThis, saved);
  }
});
