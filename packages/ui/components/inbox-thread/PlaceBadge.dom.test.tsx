/**
 * The place badge costs a row nothing at rest: alone (no status mark) it is not watched and does not animate, and
 * it takes no pointer unless the host gives a tooltip. With a status mark it alternates, paused while off screen,
 * and stops being watched when it goes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { PlaceBadge, resetPlaceBadgeOnScreenForTest } = (hasDom ? await import('./PlaceBadge') : {}) as typeof import('./PlaceBadge');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realObserver = globalThis.IntersectionObserver;
const watched = new Set<Element>();
let report: ((entries: { target: Element; isIntersecting: boolean }[]) => void) | null = null;

class FakeObserver {
  constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
    report = callback;
  }
  observe(el: Element) { watched.add(el); }
  unobserve(el: Element) { watched.delete(el); }
  disconnect() { watched.clear(); }
}

function mount(node: React.ReactNode): HTMLElement {
  resetPlaceBadgeOnScreenForTest();
  globalThis.IntersectionObserver = FakeObserver as unknown as typeof IntersectionObserver;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  watched.clear();
  report = null;
  globalThis.IntersectionObserver = realObserver;
});

test.skipIf(!hasDom)('alone, the place is still, unwatched, and takes no pointer', () => {
  const el = mount(<PlaceBadge place={<svg />} label="On boat" />);
  const badge = el.querySelector('.ib-place')!;
  expect(badge.hasAttribute('data-place-alt')).toBe(false);
  expect(watched.size).toBe(0);
  expect(el.querySelector('.ib-place-hit')).toBeNull();
  expect(el.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('On boat');
});

test.skipIf(!hasDom)('with a status mark it alternates, pauses off screen, and is let go on unmount', () => {
  const el = mount(
    <PlaceBadge place={<svg />} label="On boat" tip={(hit) => <span data-tip="">{hit}</span>}>
      <span data-status="" />
    </PlaceBadge>,
  );
  const badge = el.querySelector('.ib-place')!;
  expect(badge.hasAttribute('data-place-alt')).toBe(true);
  expect(el.querySelector('.ib-place-status [data-status]')).not.toBeNull();
  expect(el.querySelector('[data-tip] > .ib-place-hit')).not.toBeNull();
  expect(watched.has(badge)).toBe(true);
  act(() => report!([{ target: badge, isIntersecting: false }]));
  expect(badge.hasAttribute('data-place-off')).toBe(true);
  act(() => report!([{ target: badge, isIntersecting: true }]));
  expect(badge.hasAttribute('data-place-off')).toBe(false);
  act(() => root!.render(<PlaceBadge place={<svg />} label="On boat" />));
  expect(watched.has(badge)).toBe(false);
});
