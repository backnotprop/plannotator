/**
 * The place held while the thread's layout settles (threadPlace.ts `holdPlace`): a thread at its foot whose content
 * gets shorter for a moment (the sidebar springing back, its pictures shrinking) is moved up by the browser itself,
 * to the new end. That clamp is not the person scrolling: the hold goes on and puts the place back once the content is
 * long enough again. A scroll of the person's still ends it. (inbox-thread-scroll-return.spec.ts proves it in a
 * browser: a 900 px window came back 65 px off.)
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { holdPlace, type ThreadPlace } from './threadPlace';

type Listener = () => void;

/** A thread's scrolling body as a browser keeps it: scrollTop always between 0 and the end. */
function fakeBody(scrollHeight: number, clientHeight: number) {
  let top = 0;
  const scrollListeners = new Set<Listener>();
  const body = {
    clientHeight,
    scrollHeight,
    style: { overflowAnchor: '' },
    children: [] as unknown[],
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      top = Math.max(0, Math.min(value, body.scrollHeight - body.clientHeight));
    },
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: 0, bottom: clientHeight }),
    contains: () => true,
    addEventListener: (type: string, listener: Listener) => type === 'scroll' && scrollListeners.add(listener),
    removeEventListener: (type: string, listener: Listener) => type === 'scroll' && scrollListeners.delete(listener),
    /** The content changed height; the browser clamps scrollTop to the new end and says so with a scroll event. */
    resize(height: number) {
      const before = top;
      body.scrollHeight = height;
      body.scrollTop = top;
      if (top !== before) for (const listener of scrollListeners) listener();
    },
    scrollBy(dy: number) {
      body.scrollTop = top + dy;
      for (const listener of scrollListeners) listener();
    },
  };
  return body;
}

/** An element at `y` in the content: its top in the view moves with scrollTop. */
const fakeEl = (body: ReturnType<typeof fakeBody>, y: () => number) => ({
  isConnected: true,
  getClientRects: () => [{}],
  getBoundingClientRect: () => ({ top: y() - body.scrollTop }),
});

let observers: Listener[] = [];
const realObserver = globalThis.ResizeObserver;
beforeEach(() => {
  observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback: Listener) {
      observers.push(callback);
    }
    observe() {}
    disconnect() {
      observers = [];
    }
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  globalThis.ResizeObserver = realObserver;
});
/** A layout change: the browser clamps first, then the resize observers run. */
const relayout = (body: ReturnType<typeof fakeBody>, height: number) => {
  body.resize(height);
  for (const callback of [...observers]) callback();
};

test('a thread held at its foot keeps its place through a moment of shorter content', () => {
  const body = fakeBody(2100, 680);
  // The opener sits 1935 px into the content: at the end, 515 px from the top of the view.
  let openerY = 1935;
  const opener = fakeEl(body, () => openerY);
  body.scrollTop = 1420;
  const place = { el: opener, selector: null, offset: 515, scrollTop: 1420 } as unknown as ThreadPlace;
  let placedTop = body.scrollTop;
  const stop = holdPlace(body as unknown as HTMLElement, place, () => (placedTop = body.scrollTop), 10_000, body as unknown as HTMLElement);
  // The content shrinks under the view: the browser moves it up to the new end, the opener lower in the view.
  openerY = 1880;
  body.resize(1990);
  // Heard at once, before the resize observers: a file opened now must not take that for the person's scroll.
  expect(placedTop).toBe(1310);
  relayout(body, 1990);
  expect(body.scrollTop).toBe(1310);
  // Then grows again: the hold puts the opener back where it was.
  openerY = 1935;
  relayout(body, 2100);
  expect(opener.getBoundingClientRect().top).toBe(515);
  stop();
});

test('a scroll of the person’s own ends the hold', () => {
  const body = fakeBody(2100, 680);
  const opener = fakeEl(body, () => 1000);
  body.scrollTop = 600;
  const place = { el: opener, selector: null, offset: 400, scrollTop: 600 } as unknown as ThreadPlace;
  holdPlace(body as unknown as HTMLElement, place, undefined, 10_000, body as unknown as HTMLElement);
  body.scrollBy(-200);
  expect(observers).toHaveLength(0);
  relayout(body, 2200);
  expect(body.scrollTop).toBe(400);
});

test('a landing keeps its aim as the thread grows on the way, holds once there, and gives way to the person', () => {
  const body = fakeBody(2000, 600);
  let y = 1000;
  const el = fakeEl(body, () => y);
  const aims: number[] = [];
  Object.assign(body, { scrollTo: ({ top }: { top: number }) => aims.push(top) });
  const place = { el, selector: null, offset: 200, scrollTop: 0 } as unknown as ThreadPlace;
  holdPlace(body as unknown as HTMLElement, place, undefined, 10_000, body as unknown as HTMLElement, true);
  body.scrollBy(300);
  y = 1100;
  relayout(body, 2100);
  expect(aims).toEqual([900]);
  body.scrollBy(600);
  y = 1150;
  relayout(body, 2150);
  expect(body.scrollTop).toBe(950);
  body.scrollBy(-100);
  relayout(body, 2300);
  expect(body.scrollTop).toBe(850);
});
