/**
 * "Reconnecting…" and its Reload (ReconnectingLine.tsx, app/usePageReload.ts; the owner, 2026-11-30: "No reload; put
 * a 'Reload' button on the 'Reconnecting…' line instead").
 *
 * What regresses if this fails: the line shows without its Reload (or Reload shows with no line); a press reloads
 * twice or reloads without saving first; a reload whose saves did not land goes anyway instead of stopping with the
 * toast that offers "Reload anyway"; a press while the saves run starts a second save and reload; the line blinks on
 * and off under a finger (no minimum time once shown); keyboard focus on Reload falls to the page as the line goes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxToastModel } from './Toast';
import { ReconnectingLine, RECONNECT_LINE_MIN_MS, useReconnectLineShown } from './ReconnectingLine';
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

test.skipIf(!hasDom)('the list\'s column says the line is there (the mark the window\'s sheet keys on) exactly while it is', () => {
  const deps: PageReloadDeps = { reloadOntoInbox: async () => true, reloadNow: () => {} };
  draw(false, deps, []);
  host!.className = 'ib-listcol';
  for (const dead of [true, false, true]) {
    draw(dead, deps, []);
    expect([dead, host!.hasAttribute('data-ib-relink')]).toEqual([dead, dead]);
  }
  act(() => root!.unmount());
  expect(host!.hasAttribute('data-ib-relink')).toBe(false);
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

/** The window's rule for drawing the line (App.tsx): `useReconnectLineShown` over the stream's state. */
function Held({ dead }: { dead: boolean }) {
  const shown = useReconnectLineShown(dead);
  return <div className="pn-inbox">{shown ? <ReconnectingLine busy={false} onReload={() => {}} /> : null}</div>;
}
function drawHeld(dead: boolean) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Held dead={dead} />));
}
const lineOn = () => host!.querySelector('[data-inbox-reconnecting]') !== null;

test.skipIf(!hasDom)('once shown, the line stays at least 1.5 s, never blinking off and on; it shows at once, and goes at once after that', () => {
  jest.useFakeTimers();
  try {
    drawHeld(false);
    expect(lineOn()).toBe(false);
    // Shown at once: no delay on its first appearance.
    drawHeld(true);
    expect(lineOn()).toBe(true);
    // The next frame clears the dead stream at once: the line stays, and was never taken off the page meanwhile.
    const removed: Node[] = [];
    const watch = new MutationObserver((records) => records.forEach((r) => removed.push(...r.removedNodes)));
    watch.observe(host!, { subtree: true, childList: true });
    drawHeld(false);
    expect(lineOn()).toBe(true);
    removed.push(...watch.takeRecords().flatMap((r) => [...r.removedNodes]));
    expect(removed.length).toBe(0);
    watch.disconnect();
    act(() => void jest.advanceTimersByTime(RECONNECT_LINE_MIN_MS - 1));
    expect(lineOn()).toBe(true);
    act(() => void jest.advanceTimersByTime(1));
    expect(lineOn()).toBe(false);
    // Dead again, and shown longer than that: it goes with the next frame.
    drawHeld(true);
    act(() => void jest.advanceTimersByTime(RECONNECT_LINE_MIN_MS + 500));
    expect(lineOn()).toBe(true);
    drawHeld(false);
    expect(lineOn()).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test.skipIf(!hasDom)('keyboard focus on Reload as the line goes under the list moves to the list (its selected row, else the row above the line), not to the page', () => {
  function List({ dead, selected }: { dead: boolean; selected: boolean }) {
    return (
      <section className="ib-listcol">
        <button type="button" className="ib-row" data-thread-id="msg_1">Retry worker</button>
        <button type="button" className="ib-nrow" data-thread-id="msg_2" aria-current={selected ? 'true' : undefined}>Ledger export</button>
        <button type="button" className="ib-nrow" data-thread-id="msg_3">Fern docs</button>
        {dead ? <ReconnectingLine busy={false} onReload={() => {}} /> : null}
      </section>
    );
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  for (const [selected, lands] of [[true, 'msg_2'], [false, 'msg_3']] as const) {
    act(() => root!.render(<List dead selected={selected} />));
    act(() => button()!.focus());
    act(() => root!.render(<List dead={false} selected={selected} />));
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-thread-id')).toBe(lands);
  }
});
