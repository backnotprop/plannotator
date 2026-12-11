/**
 * The sidebar shell in an app with no Inbox and no host configuration: it opens and closes from its trigger, takes no
 * ⌘/Ctrl key unless the host names one, and remembers no width. What regresses: a shell that needs the Inbox, a
 * shortcut a host did not ask for, or a width written to the host's storage without a key.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { SidebarShell, SidebarTrigger } = (hasDom ? await import('./index') : {}) as typeof import('./index');
const { loadShellAnimate } = (hasDom ? await import('./shell-motion') : {}) as typeof import('./shell-motion');
const { setStorageBackend, resetStorageBackend } = await import('../../utils/storage');

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  resetStorageBackend();
});

const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
const pressModB = () => act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true, bubbles: true })));

function shell(toggleShortcut?: string) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarShell toggleShortcut={toggleShortcut} navigation={<nav>Plans</nav>}>
        <main>
          <SidebarTrigger />
        </main>
      </SidebarShell>,
    ),
  );
  return {
    hidden: () => host.querySelector('.ib-sb-panel')!.hasAttribute('data-hidden'),
    toggle: () => act(() => host.querySelector<HTMLButtonElement>('[data-sidebar="trigger"]')!.click()),
    edge: () => host.querySelector<HTMLElement>('[role="separator"]'),
  };
}

test.skipIf(!hasDom)('alone, the shell opens and closes from its trigger, ignores ⌘B and remembers no width', async () => {
  await loadShellAnimate();
  const written: string[] = [];
  setStorageBackend({ getItem: () => null, setItem: (key) => void written.push(key), removeItem: () => {} });

  const s = shell();
  expect(s.hidden()).toBe(false);
  pressModB();
  await wait(700);
  expect(s.hidden()).toBe(false);

  await act(async () => s.edge()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(s.edge()!.getAttribute('aria-valuenow')).toBe('242');
  expect(written).toEqual([]);

  s.toggle();
  await wait(900);
  expect(s.hidden()).toBe(true);
  s.toggle();
  await wait(50);
  expect(s.hidden()).toBe(false);
});

test.skipIf(!hasDom)('a host that names a shortcut gets it', async () => {
  await loadShellAnimate();
  const s = shell('b');
  pressModB();
  await wait(900);
  expect(s.hidden()).toBe(true);
});
