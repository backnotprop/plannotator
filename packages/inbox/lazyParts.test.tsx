/**
 * The window's parts loaded on first use (lazyParts.tsx, #2593). What
 * regresses: a part already fetched still going through Suspense on its first
 * open, where React holds the fallback at least 300 ms (a guided review took
 * ~345 ms to draw its diff where the inline bundle took ~50 ms); a part
 * opened before its fetch was done mounting again once it is in (an open menu
 * closing by itself); and a load that failed once (the Inbox restarting) never
 * tried again.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, Suspense, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { lazyPart } = (hasDom ? await import('./lazyParts') : {}) as typeof import('./lazyParts');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function Reader({ title }: { title: string }) {
  return <p data-reader="">{title}</p>;
}

/** Renders `node` in one synchronous commit; what is on screen right after it. */
function renderNow(node: React.ReactNode): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
  return host;
}

test.skipIf(!hasDom)('a part fetched in idle time draws on its first open in the same commit, with no fallback', async () => {
  let loads = 0;
  const part = lazyPart(async () => {
    loads++;
    return { default: Reader };
  });
  await part.preload();
  const el = renderNow(
    <Suspense fallback={<p data-fallback="" />}>
      <part.Part title="Token refresh" />
    </Suspense>,
  );
  expect(el.querySelector('[data-fallback]')).toBeNull();
  expect(el.querySelector('[data-reader]')?.textContent).toBe('Token refresh');
  await part.preload();
  expect(loads).toBe(1);
});

test.skipIf(!hasDom)('a part opened before its fetch is done still opens, through Suspense', async () => {
  let land: (mod: { default: typeof Reader }) => void = () => {};
  const part = lazyPart(() => new Promise<{ default: typeof Reader }>((resolve) => (land = resolve)));
  const el = renderNow(
    <Suspense fallback={<p data-fallback="" />}>
      <part.Part title="Token refresh" />
    </Suspense>,
  );
  expect(el.querySelector('[data-fallback]')).not.toBeNull();
  await act(async () => land({ default: Reader }));
  for (let i = 0; i < 20 && !el.querySelector('[data-reader]'); i++) await act(async () => new Promise((r) => setTimeout(r, 50)));
  expect(el.querySelector('[data-reader]')?.textContent).toBe('Token refresh');
});

test.skipIf(!hasDom)('a part opened before its fetch is done keeps its state when its host draws again after it arrives', async () => {
  let land: (mod: { default: typeof Menu }) => void = () => {};
  function Menu({ title }: { title: string }) {
    const [open, setOpen] = useState(false);
    return (
      <button type="button" data-menu={open ? 'open' : 'closed'} onClick={() => setOpen(true)}>
        {title}
      </button>
    );
  }
  const part = lazyPart(() => new Promise<{ default: typeof Menu }>((resolve) => (land = resolve)));
  // In a boundary already on screen (the lightbox's header), so React keeps the waiting part mounted, hidden, as it waits.
  const draw = (title: string | null) => (
    <Suspense fallback={<p data-fallback="" />}>
      <p data-before="" />
      {title !== null && <part.Part title={title} />}
    </Suspense>
  );
  const el = renderNow(draw(null));
  act(() => root!.render(draw('Side by side')));
  await act(async () => land({ default: Menu }));
  for (let i = 0; i < 20 && !el.querySelector('[data-menu]'); i++) await act(async () => new Promise((r) => setTimeout(r, 50)));
  const menu = el.querySelector<HTMLButtonElement>('[data-menu]')!;
  act(() => menu.click());
  expect(menu.dataset.menu).toBe('open');
  // The host draws again (a picture loaded, a zoom): the same mount, still open.
  act(() => root!.render(draw('Onion skin')));
  expect(el.querySelector('[data-menu]')).toBe(menu);
  expect(menu.dataset.menu).toBe('open');
  expect(menu.textContent).toBe('Onion skin');
});

test.skipIf(!hasDom)('a fetch that failed is tried again on the next preload', async () => {
  let tries = 0;
  const part = lazyPart(async () => {
    tries++;
    if (tries === 1) throw new TypeError('Failed to fetch dynamically imported module');
    return { default: Reader };
  });
  await expect(part.preload()).rejects.toThrow('Failed to fetch');
  await part.preload();
  expect(tries).toBe(2);
  const el = renderNow(<part.Part title="Again" />);
  expect(el.querySelector('[data-reader]')?.textContent).toBe('Again');
});
