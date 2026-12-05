/**
 * What regresses: turning Whole file on or off in a guide whose file boxes scroll with the page sends the reader to the
 * end of the page (another file's last hunks) instead of keeping the line they were reading at the top of the view.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { Hunk } from '@pierre/diffs';
import { keepPlaceAfterLayout, lineAtTop, nearestHunkLine } from './wholeFileKeepsPlace';

const hasDom = typeof document !== 'undefined' && !!process.env.DOM_TESTS;
const ROW = 20;
const BOX_TOP = 400;
const rect = (top: number, height: number) => ({ x: 0, y: top, left: 0, right: 800, width: 800, top, bottom: top + height, height, toJSON: () => ({}) }) as DOMRect;
const hunk = (start: number, count: number) => ({ additionStart: start, additionCount: count, deletionStart: start, deletionCount: count }) as Hunk;
/** Two hunks of a 300-line file: lines 10-16 and 200-206. */
const HUNKS = [hunk(10, 7), hunk(200, 7)];
const ALL = Array.from({ length: 300 }, (_, i) => i + 1);
const FOLDED = [...ALL.slice(9, 16), ...ALL.slice(199, 206)];

describe('nearestHunkLine', () => {
  test('a line inside a hunk stays; one folded away goes to the closer edge of the hunk before or after it', () => {
    expect(nearestHunkLine(HUNKS, 12, 'additions')).toBe(12);
    expect(nearestHunkLine(HUNKS, 60, 'additions')).toBe(16);
    expect(nearestHunkLine(HUNKS, 150, 'additions')).toBe(200);
    expect(nearestHunkLine(HUNKS, 290, 'deletions')).toBe(206);
  });
});

/**
 * A page 900 px tall scrolling over one file box that starts 400 px down it, 1000 px of other files under it. The box
 * draws `lines`, 20 px each, under a 32 px header; the page never scrolls past its end, as a browser's does not.
 */
function world() {
  const page = document.createElement('div');
  const root = document.createElement('div');
  const host = document.createElement('diffs-container');
  page.appendChild(root);
  root.appendChild(host);
  document.body.appendChild(page);
  const code = document.createElement('code');
  code.setAttribute('data-additions', '');
  host.attachShadow({ mode: 'open' }).appendChild(code);
  let scrollTop = 0;
  let lines = ALL;
  const height = () => 32 + lines.length * ROW;
  Object.defineProperty(page, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => void (scrollTop = Math.max(0, Math.min(v, BOX_TOP + height() + 1000 - 900))),
  });
  const realGet = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this === page) return rect(0, 900);
    if (this === root) return rect(BOX_TOP - scrollTop, height());
    const line = this.getAttribute?.('data-line');
    if (line !== null && line !== undefined) return rect(BOX_TOP - scrollTop + 32 + lines.indexOf(Number(line)) * ROW, ROW);
    return realGet.call(this);
  };
  const draw = (next: number[]) => {
    lines = next;
    code.replaceChildren(...next.map((n) => Object.assign(document.createElement('div'), { textContent: `line ${n}` })));
    next.forEach((n, i) => (code.children[i] as HTMLElement).setAttribute('data-line', String(n)));
  };
  draw(ALL);
  /** Where a line's row is now, from the top of the view. */
  const at = (line: number) => BOX_TOP - scrollTop + 32 + lines.indexOf(line) * ROW;
  /** Scrolls so that `line` is the first row under the view's top. */
  const readAt = (line: number) => void (scrollTop = BOX_TOP + 32 + lines.indexOf(line) * ROW);
  const view = {
    getItem: () => ({ type: 'diff', id: 'a.ts', fileDiff: { hunks: HUNKS } }) as never,
    scrollToAnchor: () => {},
    render: () => {},
  };
  return { page, root, view, draw, at, readAt, top: () => scrollTop, setTop: (v: number) => void (page.scrollTop = v), restore: () => { Element.prototype.getBoundingClientRect = realGet; page.remove(); } };
}

/** ResizeObserver whose deliveries the test sends: one per frame's layout. */
function observers() {
  const real = globalThis.ResizeObserver;
  const live: Array<() => void> = [];
  globalThis.ResizeObserver = class {
    private cb: () => void;
    constructor(cb: () => void) {
      this.cb = cb;
      live.push(this.cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      const i = live.indexOf(this.cb);
      if (i >= 0) live.splice(i, 1);
    }
  } as unknown as typeof ResizeObserver;
  return { deliver: () => [...live].forEach((cb) => cb()), restore: () => void (globalThis.ResizeObserver = real) };
}

describe.skipIf(!hasDom)('Whole file keeps the reader on their line in a box that scrolls with the page', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });
  const setup = () => {
    const w = world();
    const o = observers();
    cleanups.push(w.restore, o.restore);
    return { ...w, ...o };
  };

  test('turning it off deep in folded lines: the nearest line still drawn takes the reader\'s place, not the page end', () => {
    const w = setup();
    w.readAt(60);
    const place = lineAtTop(w.root, w.page, 'a.ts');
    expect(place).toMatchObject({ lineNumber: 60, offset: 0 });
    w.draw(FOLDED);
    w.setTop(w.top()); // the page clamps at its new end, as a browser's does
    const done: string[] = [];
    cleanups.push(keepPlaceAfterLayout(w.view, w.root, w.page, place!, false, () => {}, () => done.push('done')));
    w.deliver();
    expect(w.at(16)).toBe(0);
    expect(done).toEqual([]);
  });

  test('turning it on: the same line stays at the top though the box grew above it and its host moved the page too', () => {
    const w = setup();
    w.draw(FOLDED);
    w.readAt(202);
    const place = lineAtTop(w.root, w.page, 'a.ts')!;
    w.draw(ALL);
    w.setTop(w.top() + 3000); // the host corrected a move CodeView already made
    cleanups.push(keepPlaceAfterLayout(w.view, w.root, w.page, place, true, () => {}, () => {}));
    w.deliver();
    expect(w.at(202)).toBe(0);
    // A box settling a commit later moves the page again: the next layout puts the line back.
    w.setTop(w.top() - 700);
    w.deliver();
    expect(w.at(202)).toBe(0);
  });

  test('the reader scrolling ends it: nothing pulls them back afterwards', () => {
    const w = setup();
    w.readAt(120);
    const place = lineAtTop(w.root, w.page, 'a.ts')!;
    const done: string[] = [];
    cleanups.push(keepPlaceAfterLayout(w.view, w.root, w.page, place, true, () => {}, () => done.push('done')));
    w.page.dispatchEvent(new Event('wheel'));
    w.setTop(w.top() + 400);
    w.deliver();
    expect(w.at(120)).toBe(-400);
    expect(done).toEqual(['done']);
  });

  test('a box not under the top of the view has no place to keep: the page stays where it is', () => {
    const w = setup();
    w.setTop(0);
    expect(lineAtTop(w.root, w.page, 'a.ts')).toBeNull();
  });
});
