/**
 * The coordinator chat's floating foot over a feed at its end (floatingFoot.ts), with the pane's layout modelled: the
 * feed is what the pane's height leaves it, plus what it runs under the foot (coordinator.css). What this catches: the
 * last message going under the box as a draft grows or the keyboard shortens the pane, and a reader higher up moved.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useFloatingFoot } from './floatingFoot';

const hasDom = typeof document !== 'undefined';
const PAD = 10;
let root: Root | null = null;
let pane = 800;
let box = 60;
let under = 0;
let content = 2000;
let top = 0;
let fire: () => void = () => {};
const restore: (() => void)[] = [];
const stub = (on: object, key: string, value: PropertyDescriptor) => {
  const was = Object.getOwnPropertyDescriptor(on, key);
  Object.defineProperty(on, key, { configurable: true, ...value });
  restore.push(() => (was ? Object.defineProperty(on, key, was) : delete (on as Record<string, unknown>)[key]));
};
const co = () => parseFloat(document.querySelector<HTMLElement>('[data-co-chat]')?.style.getPropertyValue('--co-foot') || '18');
const view = () => pane - (box + under + 2 * PAD) + Math.max(0, co() - 18);
const full = () => Math.max(view(), content + co());
const is = (el: Element, name: string) => el.classList.contains(name);

beforeEach(() => {
  if (!hasDom) return;
  [pane, box, under, content, top] = [800, 60, 0, 2000, 0];
  const seen = new Set<() => void>();
  fire = () => seen.forEach((run) => run());
  stub(globalThis, 'ResizeObserver', { writable: true, value: class { constructor(private run: () => void) { seen.add(run); } observe() {} unobserve() {} disconnect() { seen.delete(this.run); } } });
  stub(HTMLElement.prototype, 'clientHeight', { get(this: HTMLElement) { return is(this, 'ib-pbody') ? view() : 0; } });
  stub(HTMLElement.prototype, 'scrollHeight', { get(this: HTMLElement) { return is(this, 'ib-pbody') ? full() : 0; } });
  stub(HTMLElement.prototype, 'offsetTop', { get: () => 0 });
  stub(HTMLElement.prototype, 'offsetHeight', { get: () => content });
  // As a browser does: never past the end, whatever it was set to or the view became.
  stub(HTMLElement.prototype, 'scrollTop', { get: () => Math.min(top, full() - view()), set: (to: number) => void (top = Math.max(0, Math.min(to, full() - view()))) });
  const real = globalThis.getComputedStyle;
  stub(globalThis, 'getComputedStyle', { writable: true, value: (el: Element) => (is(el, 'ib-pbody') ? { paddingBottom: `${co()}px` } : real(el)) });
  stub(HTMLElement.prototype, 'getBoundingClientRect', {
    value(this: HTMLElement) {
      const [y, h] = is(this, 'ib-pfoot') ? [footTop(), box + under + 2 * PAD] : is(this, 'ib-rbox') ? [pane - under - box - PAD, box] : is(this, 'ib-error') ? [pane - under - PAD, under] : [0, 0];
      return { top: y, bottom: y + h, height: h, left: 0, right: 0, width: 0, x: 0, y, toJSON() {} };
    },
  });
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  for (const undo of restore.splice(0).reverse()) undo();
});

function Pane() {
  const foot = useFloatingFoot(true);
  return (
    <section data-co-chat="">
      <div className="ib-pbody"><article /></div>
      <div className="ib-pfoot" ref={foot}><div className="ib-rbox" /><div className="ib-error" /></div>
    </section>
  );
}
function open(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<Pane />);
  });
  return host.querySelector<HTMLElement>('.ib-pbody')!;
}
/** The last message's bottom edge and the foot's top, from the pane's top. */
const lastBottom = (body: HTMLElement) => content - body.scrollTop;
const footTop = () => pane - box - under - 2 * PAD;

test.skipIf(!hasDom)('at the end, the last message stays above the box as a draft grows, the keyboard comes up and the box closes', () => {
  const body = open();
  body.scrollTop = 1e6;
  expect(lastBottom(body)).toBeLessThanOrEqual(footTop());
  for (const change of [() => (box = 42), () => (box = 160), () => (box = 260), () => (pane = 420), () => (box = 60), () => (pane = 800)]) {
    change();
    fire();
    expect(lastBottom(body)).toBeLessThanOrEqual(footTop());
    expect(body.scrollTop).toBe(full() - view());
  }
});

test.skipIf(!hasDom)('a reader higher up is not moved, and neither is one whose last message grew out of view', () => {
  const body = open();
  body.scrollTop = 900;
  box = 260;
  fire();
  expect(body.scrollTop).toBe(900);

  body.scrollTop = 1e6;
  const at = body.scrollTop;
  content += 400;
  box = 300;
  fire();
  expect(body.scrollTop).toBe(at);
});

test.skipIf(!hasDom)('ending work removes the phone strip without moving an earlier message under the reader', () => {
  box = 52 + 57;
  const body = open();
  body.scrollTop = full() - view() - 140;
  const reading = body.scrollTop;
  const room = co();
  box = 52;
  fire();
  expect(body.scrollTop).toBe(reading);
  expect(room - co()).toBe(57);
});

test.skipIf(!hasDom)('a chat that fitted whole keeps its last message in view when the box grows over it', () => {
  content = 640;
  const body = open();
  box = 260;
  fire();
  expect(lastBottom(body)).toBeLessThanOrEqual(footTop());
});

test.skipIf(!hasDom)('an error line under the box: the feed still ends inside the box, so no message shows between the two', () => {
  const body = open();
  body.scrollTop = 1e6;
  under = 40;
  fire();
  const boxBottom = pane - under - PAD;
  expect(view()).toBeLessThanOrEqual(boxBottom);
  expect(lastBottom(body)).toBeLessThanOrEqual(footTop());
});

test.skipIf(!hasDom)('a reader who went to the end stays there when a part of the feed settles taller; a chat left at its top is not moved', () => {
  const body = open();
  content += 54;
  fire();
  expect(body.scrollTop).toBe(0);
  act(() => {
    body.scrollTop = 1e6;
    body.dispatchEvent(new Event('scroll'));
  });
  // The first message's card when its agents come in: 54 px more under the reader.
  content += 54;
  fire();
  expect(body.scrollTop).toBe(full() - view());
});
