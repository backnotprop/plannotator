/**
 * "Reconnecting…" and its Reload (ReconnectingLine.tsx, app/usePageReload.ts; the owner, 2026-11-30: "No reload; put
 * a 'Reload' button on the 'Reconnecting…' line instead").
 *
 * What regresses if this fails: the line shows without its Reload (or Reload shows with no line); a press reloads
 * twice or reloads without saving first; a reload whose saves did not land goes anyway instead of stopping with the
 * toast that offers "Reload anyway"; a press while the saves run starts a second save and reload.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxToastModel } from './Toast';
import { ReconnectingLine } from './ReconnectingLine';
import { usePageReload, type PageReloadDeps } from '../app/usePageReload';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

type Toast = Omit<InboxToastModel, 'id'>;

/** The window's side: the line while the stream is dead (`dead`), its Reload the page's one Reload. */
function Window({ dead, deps, toasts }: { dead: boolean; deps: PageReloadDeps; toasts: Toast[] }) {
  const reload = usePageReload((toast) => void toasts.push(toast), deps);
  return <div className="pn-inbox">{dead ? <ReconnectingLine busy={reload.reloading} onReload={() => void reload.reload()} /> : null}</div>;
}

function draw(dead: boolean, deps: PageReloadDeps, toasts: Toast[]) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Window dead={dead} deps={deps} toasts={toasts} />));
  return host;
}

const button = () => host!.querySelector<HTMLButtonElement>('[data-inbox-reconnecting] button');

test.skipIf(!hasDom)('Reload shows with the line, from the start, and not without it', () => {
  const deps: PageReloadDeps = { reloadOntoInbox: async () => true, reloadNow: () => {} };
  draw(false, deps, []);
  expect(host!.querySelector('[data-inbox-reconnecting]')).toBeNull();
  draw(true, deps, []);
  const line = host!.querySelector('[data-inbox-reconnecting]')!;
  expect(line.querySelector('span')?.textContent).toBe('Reconnecting…');
  // A button by its word, reached by Tab (a real button, not disabled), its line as its description.
  expect(button()?.textContent).toBe('Reload');
  expect(button()?.disabled).toBe(false);
  expect(button()?.getAttribute('aria-disabled')).toBeNull();
  const described = button()?.getAttribute('aria-describedby');
  expect(described && document.getElementById(described)?.textContent).toBe('Reconnecting…');
  draw(false, deps, []);
  expect(button()).toBeNull();
});

test.skipIf(!hasDom)('a press saves first and reloads once; presses while the saves run do nothing', async () => {
  let saves = 0;
  let land: (reloaded: boolean) => void = () => {};
  const deps: PageReloadDeps = {
    reloadOntoInbox: () => {
      saves += 1;
      return new Promise<boolean>((resolve) => (land = resolve));
    },
    reloadNow: () => {
      throw new Error('a saved reload never reloads "anyway"');
    },
  };
  const toasts: Toast[] = [];
  draw(true, deps, toasts);
  // Two presses in one turn, then one more after the line drew busy.
  act(() => {
    button()!.click();
    button()!.click();
  });
  expect(saves).toBe(1);
  expect(button()?.textContent).toBe('Reloading…');
  expect(button()?.getAttribute('aria-disabled')).toBe('true');
  act(() => button()!.click());
  expect(saves).toBe(1);
  await act(async () => land(true));
  expect(saves).toBe(1);
  expect(toasts).toEqual([]);
});

test.skipIf(!hasDom)('saves that did not land stop the reload: the toast offers Reload anyway, and Reload works again', async () => {
  let saves = 0;
  let anyway = 0;
  const deps: PageReloadDeps = {
    reloadOntoInbox: async () => {
      saves += 1;
      return false;
    },
    reloadNow: () => void (anyway += 1),
  };
  const toasts: Toast[] = [];
  draw(true, deps, toasts);
  await act(async () => button()!.click());
  expect(saves).toBe(1);
  expect(anyway).toBe(0);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]!.action?.label).toBe('Reload anyway');
  expect(button()?.textContent).toBe('Reload');
  toasts[0]!.action!.onPress();
  expect(anyway).toBe(1);
  await act(async () => button()!.click());
  expect(saves).toBe(2);
});
