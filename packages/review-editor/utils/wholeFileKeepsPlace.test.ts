/**
 * What regresses: turning Whole file on or off in a guide whose file boxes scroll with the page sends the reader to the
 * end of the page (another file's last hunks) instead of keeping the line they were reading at the top of the view; or
 * the hold outlives the change and pulls the reader back after they moved.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { Hunk } from '@pierre/diffs';
import { endPagePlaceHold, pagePlaceHeld } from '@plannotator/guide-viewer/pagePlace';
import { keepPlace, lineAtTop, nearestHunkLine } from './wholeFileKeepsPlace';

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
 * draws `lines`, 20 px each, under a 32 px header; CodeView's layout puts a folded line where its fold is (the next line
 * shown). The page never scrolls past its end, as a browser's does not.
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
  Object.defineProperty(page, 'scrollHeight', { configurable: true, get: () => BOX_TOP + height() + 1000 });
  Object.defineProperty(page, 'clientHeight', { configurable: true, get: () => 900 });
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
  const renders: number[] = [];
  const view = {
    getRenderedItems: () =>
      [
        {
          id: 'a.ts',
          type: 'diff',
          item: { fileDiff: { hunks: HUNKS } },
          instance: {
            getLinePosition: (line: number) => {
              const shown = lines.findIndex((n) => n >= line);
              return line < 1 || line > 300 ? undefined : { top: 32 + (shown < 0 ? lines.length : shown) * ROW, height: ROW };
            },
          },
        },
      ] as never,
    getTopForItem: () => 0,
    render: () => void renders.push(scrollTop),
  };
  return { page, root, view, draw, at, readAt, renders, top: () => scrollTop, restore: () => { Element.prototype.getBoundingClientRect = realGet; page.remove(); } };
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
  const hold = (w: ReturnType<typeof setup>, expandUnchanged: boolean, done: string[] = []) => {
    const place = lineAtTop(w.root, w.page, 'a.ts');
    expect(place).not.toBeNull();
    cleanups.push(keepPlace(w.view, w.root, w.page, place!, expandUnchanged, () => done.push('done')));
    return done;
  };

  test('turning it on: the same line stays at the top though the box grew above it and others moved the page', () => {
    const w = setup();
    w.draw(FOLDED);
    w.readAt(202);
    hold(w, true);
    expect(pagePlaceHeld(w.page)).toBe(true);
    w.draw(ALL);
    // A box's host adding the growth a second time, as before the fix.
    w.page.scrollTop += 4000;
    w.deliver();
    expect(w.at(202)).toBe(0);
    // CodeView was told to draw for where the page now is.
    expect(w.renders.at(-1)).toBe(w.top());
  });

  test('turning it off deep in folded lines: the nearest line still drawn takes the reader\'s place, not the page end', () => {
    const w = setup();
    w.readAt(150);
    hold(w, false);
    w.draw(FOLDED);
    // The page got shorter than where the reader was: the browser clamps it at the new end first.
    w.page.scrollTop = w.top();
    w.deliver();
    expect(w.at(200)).toBe(0);
  });

  test('turning it off on a line the reader unfolded by hand keeps that line, not the edge of the hunk', () => {
    const w = setup();
    const opened = [...ALL.slice(9, 16), ...ALL.slice(59, 70), ...ALL.slice(199, 206)];
    w.draw(opened);
    w.readAt(62);
    hold(w, false);
    w.draw(opened);
    w.deliver();
    expect(w.at(62)).toBe(0);
  });

  test('the reader acting on the page ends it', () => {
    const w = setup();
    w.draw(FOLDED);
    w.readAt(202);
    const done = hold(w, true);
    w.page.dispatchEvent(new Event('wheel', { bubbles: true }));
    expect(done).toEqual(['done']);
    expect(pagePlaceHeld(w.page)).toBe(false);
    // Nothing pulls them back afterwards.
    w.draw(ALL);
    w.page.scrollTop = 5000;
    w.deliver();
    expect(w.top()).toBe(5000);
  });

  test('the press that turns Whole file on does not end the hold it starts', () => {
    const w = setup();
    const toggle = document.body.appendChild(document.createElement('button'));
    cleanups.push(() => toggle.remove());
    w.draw(FOLDED);
    w.readAt(202);
    const done: string[] = [];
    // React may commit the change, and so start the hold, while the press is still being dispatched.
    toggle.addEventListener('pointerdown', () => void hold(w, true, done), { once: true });
    toggle.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(done).toEqual([]);
    expect(pagePlaceHeld(w.page)).toBe(true);
  });

  test('a press or key outside the page (a file picked in a side rail, J/K) ends it before a resize can undo the jump', () => {
    for (const type of ['pointerdown', 'keydown']) {
      const w = setup();
      const rail = document.body.appendChild(document.createElement('nav'));
      cleanups.push(() => rail.remove());
      w.draw(FOLDED);
      w.readAt(202);
      const done = hold(w, true);
      rail.dispatchEvent(new Event(type, { bubbles: true }));
      expect(done).toEqual(['done']);
      // The jump moves the page in a frame callback and a box resizes in that frame, before its scroll event.
      w.draw(ALL);
      w.page.scrollTop = 1200;
      w.deliver();
      expect(w.top()).toBe(1200);
    }
  });

  test('a jump asked for by name ends it, and so does a move that is not its own; the page clamping at its end does not', () => {
    const w = setup();
    w.draw(FOLDED);
    w.readAt(202);
    const named = hold(w, true);
    endPagePlaceHold(w.page);
    expect(named).toEqual(['done']);

    const w2 = setup();
    w2.readAt(150);
    const moved = hold(w2, false);
    w2.draw(FOLDED);
    w2.page.scrollTop = w2.top();
    w2.page.dispatchEvent(new Event('scroll'));
    expect(moved).toEqual([]);
    w2.deliver();
    w2.page.scrollTop = w2.top() + 100;
    w2.page.dispatchEvent(new Event('scroll'));
    expect(moved).toEqual(['done']);
  });

  test('it lets go once the boxes have stopped changing size', async () => {
    const w = setup();
    w.draw(FOLDED);
    w.readAt(202);
    const done = hold(w, true);
    w.draw(ALL);
    w.deliver();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(done).toEqual(['done']);
    expect(pagePlaceHeld(w.page)).toBe(false);
  });

  test('a box not under the top of the view has no place to keep', () => {
    const w = setup();
    expect(lineAtTop(w.root, w.page, 'a.ts')).toBeNull();
  });
});
