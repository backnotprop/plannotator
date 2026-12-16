/**
 * Where the sidebar's Help menu opens on a computer (components/HelpMenu.tsx; the owner, 2026-11-30: "it shouldn't have to
 * direct left ... float out to the right"): above "?", its left edge at "?"'s (11 px out, so the rows' icons line up
 * with the glyph), reaching right over the list; at "?"'s right edge instead when the window has no room on the right;
 * and never past the window's 8 px edge gap. Then the keyboard, unchanged by the move: Enter opens it on its first row,
 * the arrows move, Escape closes it with focus back on "?". The menu's rows: helpMenu.test.tsx.
 *
 * happy-dom lays nothing out, so the boxes the positioner measures are given here: the window, the Settings row at the
 * foot of a 260 px sidebar, "?" in it, and the menu's 320 x 290 px.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('./components/Sidebar') : {}) as typeof import('./components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

type Box = { left: number; top: number; width: number; height: number };
const GAP = 8;
let view = { width: 1440, height: 900 };
/** The menu's box as helpMenu.css draws it: 320 px wide, never wider than the window less its two 8 px gaps. */
const menuBox = () => ({ width: Math.min(320, view.width - 2 * GAP), height: 290 });

// Read only with a DOM: without one (the non-DOM unit shards) these names do not exist and the file must load to skip.
const realRect = (hasDom ? HTMLElement.prototype.getBoundingClientRect : undefined) as HTMLElement['getBoundingClientRect'];
const realOffsetWidth = hasDom ? Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth') : undefined;
const realOffsetHeight = hasDom ? Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight') : undefined;
const realWindow = hasDom ? { visualViewport: Object.getOwnPropertyDescriptor(window, 'visualViewport'), innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'), innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight') } : {};
let boxes: Array<[string, Box]> = [];

function rect(b: Box): DOMRect {
  const r = { x: b.left, y: b.top, left: b.left, top: b.top, width: b.width, height: b.height, right: b.left + b.width, bottom: b.top + b.height };
  return { ...r, toJSON: () => r } as DOMRect;
}
const menuSized = (el: Element) => el.matches('.ib-pm-pos, [data-help-menu]');

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  if (!hasDom) return;
  const stored = new Map<string, string>();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    for (const [selector, b] of boxes) if (this.matches(selector)) return rect(b);
    return realRect.call(this);
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return menuSized(this) ? menuBox().width : (realOffsetWidth?.get?.call(this) ?? 0);
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return menuSized(this) ? menuBox().height : (realOffsetHeight?.get?.call(this) ?? 0);
    },
  });
  // The window: the positioner keeps the menu inside the visual viewport.
  const vv = Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, scale: 1 });
  Object.defineProperty(vv, 'width', { get: () => view.width });
  Object.defineProperty(vv, 'height', { get: () => view.height });
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => view.width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => view.height });
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
  HTMLElement.prototype.getBoundingClientRect = realRect;
  if (realOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', realOffsetWidth);
  if (realOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', realOffsetHeight);
  for (const [key, was] of Object.entries(realWindow)) {
    if (was) Object.defineProperty(window, key, was);
    else delete (window as unknown as Record<string, unknown>)[key];
  }
  resetStorageBackend();
});

/** A window `width` wide, 900 tall, with "?" `helpLeft` px from its left edge in the Settings row at the sidebar's foot. */
function draw(width: number, helpLeft: number) {
  view = { width, height: 900 };
  const sidebarRight = Math.min(width, helpLeft + 64);
  boxes = [
    ['.ib-setrow', { left: 10, top: 858, width: sidebarRight - 20, height: 30 }],
    ['[data-help-button]', { left: helpLeft, top: 860, width: 26, height: 26 }],
    ['.ib-pm-pos, [data-help-menu]', { left: 0, top: 0, ...menuBox() }],
  ];
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <Sidebar
          page="inbox"
          projectId={null}
          inboxCount={0}
          projects={[]}
          projectCounts={new Map()}
          update={null}
          restarting={false}
          updated={null}
          version="0.29.8"
          onInbox={() => {}}
          onProject={() => {}}
          onSettings={() => {}}
          onUpdate={() => {}}
          onWhatsNew={() => {}}
          onShortcuts={() => {}}
          onTour={() => {}}
          onFeedback={() => {}}
        />
      </SidebarProvider>,
    ),
  );
}

const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const help = () => one<HTMLButtonElement>('[data-help-button]')!;
const settle = () => act(async () => await new Promise((done) => setTimeout(done, 30)));

/** Opens the menu with a click and reads where the positioner put it, in the window's coordinates. */
async function placed(): Promise<{ left: number; right: number; top: number; bottom: number }> {
  await act(async () => help().click());
  await settle();
  const pos = one('.ib-pm-pos')!;
  expect(pos.querySelector('[data-help-menu]')).not.toBeNull();
  // The positioner sits at the page's origin (top/left 0) and is moved there by its transform.
  const moved = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(pos.style.transform);
  expect(moved).not.toBeNull();
  const left = parseFloat(pos.style.left) + Number(moved![1]);
  const top = parseFloat(pos.style.top) + Number(moved![2]);
  return { left, top, right: left + menuBox().width, bottom: top + menuBox().height };
}

test.skipIf(!hasDom)('a wide window: the menu opens above "?" and reaches right from its left edge, over the list', async () => {
  draw(1440, 196);
  const at = await placed();
  // Upward: its foot just above "?", never over it.
  expect(at.bottom).toBeLessThanOrEqual(860);
  expect(at.bottom).toBeGreaterThanOrEqual(850);
  // Rightward: starts at "?"'s left edge (11 px out, the icons in line with the glyph), not at the sidebar's left edge.
  expect(at.left).toBe(196 - 11);
  expect(at.right).toBeGreaterThan(196 + 26 + 200);
});

test.skipIf(!hasDom)('no room on the right: the menu flips to end at "?"\'s right edge, inside the window', async () => {
  // A 560 px window with "?" at 340: 329 + 320 would cross the right edge.
  draw(560, 340);
  const at = await placed();
  expect(at.right).toBe(340 + 26 + 11);
  expect(at.left).toBeGreaterThanOrEqual(GAP);
  expect(at.bottom).toBeLessThanOrEqual(860);
});

test.skipIf(!hasDom)('room on neither side: the menu is shifted to keep the 8 px gap to both edges of the window', async () => {
  // A 330 px window: the menu is 314 px wide (the window less its gaps) and fits only from 8 to 322.
  draw(330, 196);
  const at = await placed();
  expect(at.left).toBeGreaterThanOrEqual(GAP);
  expect(at.right).toBeLessThanOrEqual(330 - GAP);
  expect(at.bottom).toBeLessThanOrEqual(860);
});

test.skipIf(!hasDom)('the keyboard is unchanged: Enter opens on the first row, the arrows move, Escape closes with focus back on "?"', async () => {
  draw(1440, 196);
  act(() => help().focus());
  await act(async () => help().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await act(async () => help().click());
  await settle();
  expect(one('[data-help-menu]')).not.toBeNull();
  expectFocusOn(one('[data-help-item="whats-new"]'), "the What's new row");
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expectFocusOn(one('[data-help-item="shortcuts"]'), 'the Keyboard shortcuts row');
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  expect(one('[data-help-menu]')).toBeNull();
  expectFocusOn(help(), '"?"');
});
