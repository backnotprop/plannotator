/**
 * The sidebar's Spaces row is its own row: only the `spaces` switch (App passes `onSpaces` only then) decides it, never
 * the Inbox row's visibility. What regresses: the row gone in code review only (where the Inbox row hides), the row
 * moving when Inbox hides, a row while the switch is off, or code review only sending the Spaces page away.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
// Behind the gate too: the page's modules reach code that needs `window` at load, which fails the plain lane.
const { reviewOnlyHome } = (hasDom ? await import('../reviewOnly') : {}) as typeof import('../reviewOnly');
const { routeOf } = (hasDom ? await import('../app/route') : {}) as typeof import('../app/route');
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function sidebar(onSpaces: (() => void) | undefined, reviewOnly: boolean): HTMLElement {
  const noop = () => {};
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <Sidebar page="inbox" projectId={null} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} onPulls={noop} onSpaces={onSpaces} reviewOnly={reviewOnly} />
      </SidebarProvider>,
    ),
  );
  return host;
}

/** The top stack's rows in order, by what they are. */
const order = (host: HTMLElement) =>
  [...host.querySelectorAll('.ib-side > .ib-side-item')].map((el) => (el.querySelector('[data-spaces-nav]') ? 'spaces' : el.getAttribute('data-sidebar-item')));

test.skipIf(!hasDom)('full Inbox: the Spaces row right under Inbox while on, none while off', () => {
  let host = sidebar(undefined, false);
  expect(host.querySelector('[data-spaces-nav]')).toBeNull();
  act(() => root?.unmount());
  document.body.innerHTML = '';

  host = sidebar(() => {}, false);
  const rows = order(host);
  expect(rows.indexOf('spaces')).toBe(rows.indexOf('inbox') + 1);
});

test.skipIf(!hasDom)('code review only: the Inbox row hides, the Spaces row stays in its place and opens the page; the page is not sent home', () => {
  let opened = 0;
  const host = sidebar(() => opened++, true);
  expect(host.querySelector('[data-inbox-nav]')).toBeNull();
  const row = host.querySelector<HTMLButtonElement>('[data-spaces-nav]');
  expect(row).not.toBeNull();
  act(() => row!.click());
  expect(opened).toBe(1);
  const reviewRows = order(host);
  act(() => root?.unmount());
  document.body.innerHTML = '';
  // Where Inbox would be: the order is the full Inbox's without the Inbox row (only what review needs is drawn).
  const full = order(sidebar(() => {}, false));
  expect(reviewRows.indexOf('spaces')).toBe(full.filter((item) => reviewRows.includes(item ?? '')).indexOf('spaces'));
  expect(full.indexOf('spaces')).toBe(full.indexOf('inbox') + 1);
  // The route itself: code review only keeps `#spaces=…` where it is (reviewOnly.ts sends only full-Inbox pages home).
  const route = routeOf('#spaces=pln_00000000000000000000000000000001');
  expect(route.page).toBe('spaces');
  expect(reviewOnlyHome(route)).toBeNull();
});
