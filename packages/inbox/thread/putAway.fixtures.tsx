/** A small layout for the put-away tests: every message as tall as its content says, or as its pinned height; time, idle work and observers run by hand. */
import { afterEach, beforeEach } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ArmScope, createMessageArms, DISARM_MARGIN, type MessageArms } from '../messageArming';
import { AWAY_AFTER_MS } from './putAway';

export const VIEW = 500;
export const TALL = 100.4;

let clock = 0;
let timers: { at: number; run: () => void; id: number }[] = [];
let nextId = 1;
let root: Root | null = null;
type Report = (entries: { target: Element; isIntersecting: boolean }[]) => void;
export const w = {
  body: null as unknown as HTMLElement,
  arms: null as unknown as MessageArms,
  far: null as Report | null,
  resize: null as (() => void) | null,
  selected: null as ((el: Node) => boolean) | null,
  heights: {} as Record<string, number>,
  /** What sticks out under a message of its own height; a pinned one keeps it in. */
  margin: 0,
  scrollTop: 0,
  /** Lay this scroller out here. */
  adopt(body: HTMLElement) {
    w.body = body;
    Object.defineProperties(w.body, {
      clientHeight: { configurable: true, get: () => VIEW },
      clientWidth: { get: () => w.width },
      scrollHeight: { get: whole },
      scrollTop: { get: () => w.scrollTop, set: (to: number) => void (w.scrollTop = Math.max(0, Math.min(to, whole() - VIEW))) },
    });
  },
  width: 800,
};
let undo: (() => void)[] = [];
export const onUndo = (back: () => void) => void undo.push(back);

export const rows = () => [...(w.body ?? document).querySelectorAll<HTMLElement>('[data-message-article]')];
const tall = (el: HTMLElement) => (el.style.height ? parseFloat(el.style.height) : (w.heights[el.dataset.messageArticle!] ?? TALL));
const room = (el: HTMLElement) => tall(el) + (el.style.height ? 0 : w.margin);
const whole = () => rows().reduce((sum, el) => sum + room(el), 0);
export const row = (i: number) => w.body.querySelector<HTMLElement>(`[data-message-article="m${i}"]`)!;
export const isAway = (i: number) => row(i).querySelector('[data-put-away]') !== null;
export const awayCount = () => w.body.querySelectorAll('[data-put-away]').length;
export const topOf = (i: number) => row(i).getBoundingClientRect().top;

export function patch(target: object, key: string, value: PropertyDescriptor | unknown) {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...(value && typeof value === 'object' && ('get' in value || 'value' in value) ? (value as PropertyDescriptor) : { value, writable: true }) });
  undo.push(() => (before ? Object.defineProperty(target, key, before) : delete (target as Record<string, unknown>)[key]));
}

export const browser = (userAgent: string) => patch(navigator, 'userAgent', { get: () => userAgent });

/** Time passes; idle work and frames run in it. */
export async function pass(ms: number) {
  await act(async () => {
    const end = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      if (!timers[0] || timers[0].at > end) break;
      const due = timers.shift()!;
      clock = Math.max(clock, due.at);
      due.run();
      await Promise.resolve();
    }
    clock = end;
  });
}
const later = (run: () => void, ms = 0) => {
  timers.push({ at: clock + ms, run, id: nextId });
  return nextId++;
};
const drop = (id: number) => void (timers = timers.filter((timer) => timer.id !== id));

/** Each test file calls it once: the hooks are its own. */
export function layOutByHand() {
  beforeEach(() => {
    if (typeof document === 'undefined') return;
    clock = 1000;
    timers = [];
    w.body = null as unknown as HTMLElement;
    w.scrollTop = 0;
    w.width = 800;
    w.heights = {};
    w.margin = 0;
    w.selected = null;
    patch(globalThis, 'setTimeout', later);
    patch(globalThis, 'clearTimeout', drop);
    patch(globalThis, 'requestAnimationFrame', (run: () => void) => later(run, 1));
    patch(globalThis, 'cancelAnimationFrame', drop);
    patch(globalThis, 'requestIdleCallback', (run: () => void) => later(run, 1));
    patch(globalThis, 'cancelIdleCallback', drop);
    patch(performance, 'now', () => clock);
    browser('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36');
    patch(globalThis, 'IntersectionObserver', class {
      constructor(report: Report, options: { rootMargin?: string }) {
        if (options.rootMargin === DISARM_MARGIN) w.far = report;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    patch(globalThis, 'ResizeObserver', class {
      constructor(report: () => void) {
        w.resize = report;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    patch(document, 'getSelection', () => (w.selected ? { isCollapsed: false, containsNode: (el: Node) => w.selected!(el) } : { isCollapsed: true }));
    patch(HTMLElement.prototype, 'getBoundingClientRect', function (this: HTMLElement) {
      const box = (top: number, height: number) => ({ top, height, bottom: top + height, width: w.width, left: 0, right: w.width, x: 0, y: top }) as DOMRect;
      if (this === w.body) return box(0, VIEW);
      const el = this.closest<HTMLElement>('[data-message-article]');
      if (!el) return box(0, 0);
      let top = -w.scrollTop;
      for (const each of rows()) {
        if (each === el) break;
        top += room(each);
      }
      return box(top, tall(el));
    });
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    w.arms?.disconnect();
    for (const back of undo.reverse()) back();
    undo = [];
    if (typeof document !== 'undefined') document.body.innerHTML = '';
  });
}

export async function thread(count: number, content: (i: number) => ReactNode = () => null, attrs: (i: number) => object = () => ({}), rests = true, awayFrom = 0) {
  w.body = document.createElement('div');
  w.body.style.overflowY = 'auto';
  document.body.append(w.body);
  w.adopt(w.body);
  w.arms = createMessageArms(awayFrom);
  root = createRoot(w.body);
  await draw(count, content, attrs, rests);
  w.resize?.();
}
export const draw = (count: number, content: (i: number) => ReactNode = () => null, attrs: (i: number) => object = () => ({}), rests = true) => act(async () => root!.render(
  Array.from({ length: count }, (_, i) => (
    <article key={i} data-message-article={`m${i}`} ref={w.arms.ref(`m${i}`)} {...attrs(i)}>
      <ArmScope arms={w.arms} id={`m${i}`} rests={rests}>
        <button type="button" data-fold-head="" aria-label={`Agent, 9:0${i % 10}`}>Agent</button>
        <div className="ib-msg"><p>Words of message {i}</p>{content(i)}</div>
      </ArmScope>
    </article>
  )),
));
/** The person reads at the end: everything past three views above is far. */
export async function readAtEnd() {
  w.body.scrollTop = whole();
  await act(async () => void w.body.dispatchEvent(new Event('scroll')));
  await tellFar();
}
export const tellFar = () => act(async () => w.far!(rows().map((target) => {
  const box = target.getBoundingClientRect();
  return { target, isIntersecting: box.bottom > -3 * VIEW && box.top < 4 * VIEW };
})));
export const leaveAlone = () => pass(AWAY_AFTER_MS + 5000);

