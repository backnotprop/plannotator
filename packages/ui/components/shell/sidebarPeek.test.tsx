/**
 * The hover panel (SidebarPeek) closes once the pointer is somewhere else, even when it never entered the panel:
 * shown after the pointer had already moved past it, the panel used to stay over the content until hovered and left.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { SidebarShell } = (hasDom ? await import('./index') : {}) as typeof import('./index');

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

/** The sidebar's navigation, with a menu that opens in a portal outside it (as the Inbox's "…" menus do). */
function Navigation() {
  const [menu, setMenu] = useState(false);
  return (
    <nav>
      <button type="button" onClick={() => setMenu(true)}>More</button>
      {menu && createPortal(<div data-menu>Rename</div>, document.body)}
    </nav>
  );
}

const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
const mouseMove = (on: Element) =>
  act(() => on.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', bubbles: true })));

test.skipIf(!hasDom)('a shown peek closes when the mouse moves elsewhere, and stays while it moves inside or over its menu', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarShell defaultOpen={false} navigation={<Navigation />}>
        <main>Content</main>
      </SidebarShell>,
    ),
  );
  const peek = host.querySelector('[data-sidebar-peek]')!;
  const shown = () => peek.hasAttribute('data-visible');

  act(() => host.querySelector('[data-sidebar-peek-strip]')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  await wait(700);
  expect(shown()).toBe(true);

  await mouseMove(peek.querySelector('nav')!);
  await wait(300);
  expect(shown()).toBe(true);

  // A menu opened from the panel is portaled outside its DOM; choosing in it keeps the panel.
  act(() => peek.querySelector('button')!.click());
  await mouseMove(document.querySelector('[data-menu]')!);
  await wait(300);
  expect(shown()).toBe(true);

  await mouseMove(host.querySelector('main')!);
  await wait(300);
  expect(shown()).toBe(false);
});
