/**
 * A phone row that was never on screen takes an estimated height until it is first laid out (inbox.css
 * `contain-intrinsic-size`). With the guess (90 px) for a row that is really 64 px, scrolling up into rows never on
 * screen (after a drag of the indicator to the bottom) moved the list against the finger: up to 78 px in a 200 px
 * scroll. The estimate is now what the list's own rows measure (components/phoneRowEstimate.ts), so such a scroll
 * moves the rows by what the finger moved and nothing more.
 *
 * A new estimate is set only while no row above the view can move: never while a drag of the indicator to the bottom
 * draws on (the list shrank under it by every row's change), never by moving the list's scroll (that stopped a drag
 * to the bottom short of the last row), and not when the phone is turned (that moved the row in view).
 *
 * happy-dom has no layout, so this file lays the rows out as a browser with `content-visibility: auto` does: a row is
 * its own height (64 px; some tests make the first rows taller) once it has been in view at a frame, and before that
 * the estimate the list sets for its shape (`--ib-mrow-est` here), else the guess. The list's scroller is 800 px tall.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. The inbox.css check runs everywhere.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { BulkWrites } from './bulkWrites';

const hasDom = typeof document !== 'undefined';
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');

const N = 600;
const VIEW = 800;
/** A two-line phone row as a browser lays it out, and the guess inbox.css had for it. */
const REAL = 64;
const GUESS = 90;

function row(n: number): InboxListRow {
  return {
    thread_id: `msg_${n}`,
    project_id: 'prj_1',
    subject: `Thread ${n}`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${n}`, name: null },
    created_at: '2026-10-10T10:00:00.000Z',
    last_at: `2026-10-10T10:${String(59 - (Math.floor(n / 60) % 60)).padStart(2, '0')}:${String(59 - (n % 60)).padStart(2, '0')}.000Z`,
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: false,
    project: { id: 'prj_1', name: 'harbor' },
    thread_name: null,
    section: 'new',
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
  } as InboxListRow;
}
const SECTIONS: InboxListSection[] = [{ id: 'new', label: 'New', threads: Array.from({ length: N }, (_, i) => row(i)) }];
const bulk = { archive: async () => {}, snooze: async () => {}, markRead: async () => {}, markUnread: async () => {}, star: async () => {}, priority: async () => {} } as unknown as BulkWrites;

let root: Root | null = null;
let host: HTMLElement | null = null;
/** How far the list is scrolled; null: nothing laid out yet. */
let scrolledTo: number | null = null;
/** Rows a frame has laid out (they were in view): they have their own height from then on. */
let laid = new WeakSet<Element>();
const realRect = hasDom ? Element.prototype.getBoundingClientRect : null;
const realFromPoint = hasDom ? document.elementFromPoint : null;
const realCheck = hasDom ? Element.prototype.checkVisibility : null;
const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 390, width: 390, x: 0, y: top, toJSON() {} }) as DOMRect;

const list = () => host!.querySelector<HTMLElement>('.ib-lbody')!;
const rows = () => [...host!.querySelectorAll<HTMLElement>('.ib-lbody .ib-group > .ib-mrow')];
/** A row's own height, once laid out (a test may make some rows taller). */
let realOf: (el: Element) => number = () => REAL;
/** The list's width (turning the phone changes it). */
let width = 390;
/** The estimate inbox.css gives a row of this shape: the list's measured one, else the guess. */
const estimateOf = (el: Element) => {
  const name = el.querySelector(':scope > .ib-m3 > .ib-pv') ? '--ib-mrow-pv-est' : el.querySelector(':scope > .ib-m3:not(:empty)') ? '--ib-mrow-bd-est' : '--ib-mrow-est';
  return parseFloat(list().style.getPropertyValue(name)) || GUESS;
};
const estimates = () => ['--ib-mrow-est', '--ib-mrow-bd-est', '--ib-mrow-pv-est'].map((name) => list().style.getPropertyValue(name)).join('|');
/** A row's height: its own once laid out, else its estimate. */
const heightOf = (el: Element) => (laid.has(el) ? realOf(el) : estimateOf(el));
/** Each row's top in the list's content, one after another. */
function tops(): Map<Element, number> {
  const at = new Map<Element, number>();
  let y = 0;
  for (const el of rows()) {
    at.set(el, y);
    y += heightOf(el);
  }
  return at;
}
const contentHeight = () => rows().reduce((sum, el) => sum + heightOf(el), 0);

beforeEach(() => {
  if (!hasDom) return;
  scrolledTo = null;
  laid = new WeakSet();
  realOf = () => REAL;
  width = 390;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (scrolledTo === null || !host) return box(0, 0);
    if (this.classList.contains('ib-lbody')) return box(0, VIEW);
    if (this.matches('.ib-group > .ib-mrow')) return box((tops().get(this) ?? 0) - scrolledTo, heightOf(this));
    return box(0, 0);
  };
  document.elementFromPoint = (_x: number, y: number) => {
    if (scrolledTo === null || !host) return null;
    for (const [el, top] of tops()) if (y + scrolledTo >= top && y + scrolledTo < top + heightOf(el)) return el;
    return null;
  };
  // What `content-visibility: auto` tells: a row's contents are laid out once it was in view at a frame.
  Element.prototype.checkVisibility = function (this: Element) {
    const rowEl = this.parentElement?.closest('.ib-group > .ib-mrow');
    return rowEl ? laid.has(rowEl) : true;
  };
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  Element.prototype.getBoundingClientRect = realRect!;
  document.elementFromPoint = realFromPoint!;
  Element.prototype.checkVisibility = realCheck!;
});

function draw(): void {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <InboxList title="Inbox" path={null} sections={SECTIONS} filtered={false} narrow={false} selectedThreadId={null} covered={false} notice={null} onShowNew={() => {}} onOpen={() => {}} onRowAction={() => {}} bulk={bulk} pinned={new Set()} phone={true} />
        </div>
      </SidebarProvider>,
    ),
  );
  const el = list();
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrolledTo ?? 0, set: (px: number) => void (scrolledTo = Math.max(0, Math.min(px, contentHeight() - VIEW))) });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => VIEW });
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => contentHeight() });
}

/** The rows in view are laid out, as a browser's frame does after the scroll event. */
function layOut(): void {
  const at = tops();
  for (const [el, top] of at) if (top + heightOf(el) > scrolledTo! && top < scrolledTo! + VIEW) laid.add(el);
}
/** A frame: what the list scheduled after it runs (a step in its own task), then the view is laid out again. */
async function frame(): Promise<void> {
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  layOut();
}
/** The person's scroll to `px`: the scroll event, then the frame lays out what came into view. */
async function scrollTo(px: number): Promise<void> {
  if (scrolledTo === null) scrolledTo = 0;
  list().scrollTop = px;
  act(() => void list().dispatchEvent(new Event('scroll')));
  layOut();
  await frame();
}
/** Frames until the rows stop growing for a while. */
async function settle(): Promise<void> {
  for (let i = 0, same = 0, n = rows().length; i < 400 && same < 6; i++) {
    await frame();
    same = rows().length === n ? same + 1 : 0;
    n = rows().length;
  }
}
/** The row across the view's middle, and its top in the view. */
function middle(): { el: Element; top: number } {
  const el = document.elementFromPoint(195, VIEW / 2)!;
  return { el, top: el.getBoundingClientRect().top };
}

test.skipIf(!hasDom)('after a drag to the bottom, scrolling up 200 px at a time into rows never on screen moves the rows by 200 px and no more', async () => {
  draw();
  await scrollTo(0);
  await settle();
  // The indicator dragged to the bottom: the list draws on to its last row, the view kept at the end.
  await scrollTo(contentHeight());
  await settle();
  expect(rows().length).toBe(N);
  expect(list().scrollTop).toBeGreaterThan(contentHeight() - VIEW - 2);
  // Every row between the top screens and the end was drawn while out of view: never laid out.
  const moves: number[] = [];
  for (let i = 0; i < 30; i++) {
    const before = middle();
    await scrollTo(list().scrollTop - 200);
    moves.push(Math.round(before.el.getBoundingClientRect().top - before.top - 200));
  }
  // The row across the middle moved down by exactly the 200 px the finger moved, every step.
  expect(moves.map(Math.abs).reduce((a, b) => Math.max(a, b), 0)).toBeLessThanOrEqual(1);
});

test.skipIf(!hasDom)('a row never on screen takes the height the rows in view have', async () => {
  draw();
  await scrollTo(0);
  await settle();
  const far = rows().filter((el) => !laid.has(el));
  expect(far.length).toBeGreaterThan(20);
  expect(far.every((el) => heightOf(el) === REAL)).toBe(true);
});

/** The first rows taller than the rest (rows at the top with more on them), so the rows further down measure less. */
const tallFirst = () => {
  const tall = new Set<Element>(rows().slice(0, 20));
  realOf = (el) => (tall.has(el) ? 80 : REAL);
};

test.skipIf(!hasDom)('a drag of the indicator to the bottom changes no estimate on its way: the list never shrinks by it, and the drag reaches the last row', async () => {
  draw();
  tallFirst();
  await scrollTo(0);
  await settle();
  const before = estimates();
  expect(before).not.toBe('||');
  // The indicator dragged to the bottom; every frame until the last row is drawn, the estimate and the list's height.
  list().scrollTop = contentHeight();
  act(() => void list().dispatchEvent(new Event('scroll')));
  const seen = new Set<string>();
  let shrank = 0;
  for (let i = 0, same = 0, n = 0; i < 400 && same < 6; i++) {
    const height = contentHeight();
    layOut();
    await frame();
    seen.add(estimates());
    // What the rows that came into view gave back is the browser's own; what a change of estimate takes is not.
    if (estimates() !== before) shrank = Math.max(shrank, height - contentHeight());
    same = rows().length === n ? same + 1 : 0;
    n = rows().length;
  }
  expect([...seen]).toEqual([before]);
  expect(shrank).toBe(0);
  expect(rows().length).toBe(N);
  expect(list().scrollTop).toBeGreaterThan(contentHeight() - VIEW - 2);
});

test.skipIf(!hasDom)('a list first looked at deep in it keeps its guesses, and its scroll, until it is back at its top', async () => {
  draw();
  // The first look is deep in the list: the rows above the view were never on screen, so a new estimate would move them.
  scrolledTo = 0;
  list().scrollTop = 3000;
  act(() => void list().dispatchEvent(new Event('scroll')));
  layOut();
  const held = middle();
  for (let i = 0; i < 4; i++) await frame();
  expect(estimates()).toBe('||');
  expect(list().scrollTop).toBe(3000);
  expect(held.el.getBoundingClientRect().top).toBe(held.top);
  // At the top every row above the view is laid out (there are none): the measured height is set, for rows below.
  await scrollTo(0);
  await frame();
  expect(heightOf(rows()[rows().length - 1]!)).toBe(REAL);
});

test.skipIf(!hasDom)('turning the phone while deep in the list changes no estimate and moves no row', async () => {
  draw();
  tallFirst();
  await scrollTo(0);
  await settle();
  // Down into rows never on screen (a drag of the indicator), where the rows measure less than the first ones.
  await scrollTo(6000);
  await settle();
  const before = estimates();
  const held = middle();
  const top = list().scrollTop;
  for (const w of [844, 390]) {
    width = w;
    act(() => void window.dispatchEvent(new Event('resize')));
    for (let i = 0; i < 3; i++) await frame();
    expect(estimates()).toBe(before);
  }
  expect(list().scrollTop).toBe(top);
  expect(held.el.getBoundingClientRect().top).toBe(held.top);
});

test('every phone row estimate in inbox.css takes the measured height over its guess', () => {
  const css = readFileSync(new URL('./inbox.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*contain-intrinsic-size[^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
  const phone = rules.filter((r) => /\.ib-mrow(?![\w-])/.test(r.selector) && !r.selector.includes('.ib-prrow'));
  expect(phone.length).toBeGreaterThan(5);
  const guessed = phone.filter((r) => !/contain-intrinsic-size:[^;]*var\(--ib-mrow-est,/.test(r.body)).map((r) => r.selector);
  expect(guessed).toEqual([]);
});
