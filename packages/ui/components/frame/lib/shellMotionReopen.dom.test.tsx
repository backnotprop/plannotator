/**
 * The frame's shell spring (shellMotion.ts `useShellProgress`, behind `useRailMotion`: the document rail and the plan
 * page's versions rail): a panel reopened just as its close ran out. The reopen stops the close, a stop whose time is
 * up finishes the run and resolves its `finished`, and the close's completion used to unmount the panel that was open
 * again. What regresses: the stale completion winning. The real animator runs; the clock moves past the spring's end
 * between two frames.
 * Requires DOM (DOM_TESTS=1).
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const motion = (hasDom ? await import('./shellMotion') : null) as typeof import('./shellMotion') | null;

let root: Root | null = null;
const realNow = hasDom ? performance.now.bind(performance) : () => 0;
afterEach(() => {
  performance.now = realNow;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

const wait = (ms: number) => act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));

function Panel({ open }: { open: boolean }) {
  const { mounted } = motion!.useShellProgress(open);
  return <div data-panel={mounted ? 'mounted' : 'gone'} />;
}

test.skipIf(!hasDom)('reopened as its close runs out: the panel stays mounted', async () => {
  await motion!.loadShellAnimate();
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const draw = (open: boolean) => act(() => root!.render(<Panel open={open} />));
  const state = () => host.querySelector('[data-panel]')!.getAttribute('data-panel');

  draw(true);
  draw(false);
  await wait(60);
  expect(state()).toBe('mounted');

  const later = realNow() + 5_000;
  performance.now = () => later;
  draw(true);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(state()).toBe('mounted');
});
