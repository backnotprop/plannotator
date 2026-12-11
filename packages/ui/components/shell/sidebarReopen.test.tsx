/**
 * The docked sidebar reopened just as its close spring ran out (shell-motion.ts `useShellProgress`): the reopen stops
 * the close, and a stop whose time is up finishes the run and resolves its `finished`, so the close's completion used
 * to land after the reopen and hide the sidebar again (visibility hidden and inert) while its room stayed open. The
 * window showed a blank, unclickable sidebar with no New message. What regresses: the stale completion winning.
 *
 * The real animator runs; the clock is moved past the spring's end between two frames, as a slow or busy browser does.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expectFocusOn } from '../../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { Sidebar, SidebarProvider } = (hasDom ? await import('./sidebar') : {}) as typeof import('./sidebar');
const { loadShellAnimate } = (hasDom ? await import('./shell-motion') : {}) as typeof import('./shell-motion');

let root: Root | null = null;
const realNow = hasDom ? performance.now.bind(performance) : () => 0;
afterEach(() => {
  performance.now = realNow;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));

function sidebar() {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const draw = (open: boolean) =>
    act(() =>
      root!.render(
        <SidebarProvider open={open} onOpenChange={() => {}}>
          <Sidebar>
            <button type="button">New message</button>
          </Sidebar>
        </SidebarProvider>,
      ),
    );
  const panel = () => host.querySelector<HTMLElement>('.ib-sb-panel')!;
  const newMessage = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'New message')!;
  return { draw, panel, newMessage };
}

test.skipIf(!hasDom)('reopened as its close runs out: the sidebar shows, is not inert, and New message takes focus', async () => {
  await loadShellAnimate();
  const s = sidebar();
  s.draw(true);
  expect(s.panel().hasAttribute('data-hidden')).toBe(false);

  s.draw(false);
  // A few frames: the close spring is running, not done.
  await wait(60);
  expect(s.panel().hasAttribute('data-hidden')).toBe(false);

  // The spring's 0.5 s are up, its last frame has not run, and the person opens it again.
  const later = realNow() + 5_000;
  performance.now = () => later;
  s.draw(true);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(s.panel().hasAttribute('data-hidden')).toBe(false);
  expect(s.panel().inert).toBe(false);
  s.newMessage().focus();
  expectFocusOn(s.newMessage(), 'New message');
});

test.skipIf(!hasDom)('closed again before its open ran out: the close still settles hidden and inert', async () => {
  await loadShellAnimate();
  const s = sidebar();
  s.draw(false);
  expect(s.panel().hasAttribute('data-hidden')).toBe(true);

  s.draw(true);
  await wait(60);
  const later = realNow() + 5_000;
  performance.now = () => later;
  s.draw(false);
  performance.now = realNow;
  await wait(900);

  expect(s.panel().hasAttribute('data-hidden')).toBe(true);
  expect(s.panel().inert).toBe(true);
});
