import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
const totPick = (hasDom ? await import('./totPick') : {}) as typeof import('./totPick');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');

const CHAT = 'msg_01M62DTT05NJ59ZR4AJCDJ70XK';
const ID = 'coo_01KBZ0000000000000000000A1';
const record = (over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({ id: ID, thread_id: CHAT, name: 'Harbor desk', created_at: new Date().toISOString(), managed: [], ...over });

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let names: { path: string; name: string }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  names = [];
  window.location.hash = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (init?.method === 'POST' && /^\/api\/inbox\/threads\/[^/]+\/name$/.test(url.pathname)) {
      const { name } = JSON.parse(String(init.body)) as { name: string };
      names.push({ path: url.pathname, name });
      return Response.json({ thread_id: CHAT, thread_name: name });
    }
    if (url.pathname === '/api/inbox/coordinators') return Response.json({ serverSession: 's', coordinators: [record(names.length ? { name: names.at(-1)!.name } : {})] });
    return Response.json({ error: 'not here' }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => totPick.closeTotPicker());
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  resetCoordinatorsForTest();
});

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function until(done: () => boolean, what: string) {
  const end = Date.now() + 2_000;
  while (!done() && Date.now() < end) await wait(10);
  if (!done()) throw new Error(`never: ${what}`);
}

async function sidebar() {
  const noop = () => {};
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <SidebarProvider>
          <Sidebar page="inbox" projectId={null} openThreadId={null} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
        </SidebarProvider>
      </QueryClientProvider>,
    );
  });
  await wait(60);
  return host;
}

const entry = () => document.querySelector<HTMLElement>(`[data-coordinator-nav="${ID}"]`);
const contextMenu = () => document.querySelector<HTMLElement>(`[data-coordinator-menu="${ID}"][data-coordinator-context]`);
const items = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((i) => i.textContent);

async function rightClick(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 200 }));
  });
}

async function key(target: HTMLElement, name: string) {
  await act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
}

test.skipIf(!hasDom)('a right-click on a coordinator\'s sidebar entry opens its menu: Rename… turns the entry into its name as a field, and Enter renames its chat', async () => {
  setCoordinatorsForTest(true, [record()]);
  await sidebar();
  await until(() => entry() !== null, 'its entry');
  await rightClick(entry()!);
  await until(() => contextMenu() !== null, 'its menu');
  expect(items(contextMenu()!)).toEqual(['Rename…', 'Change icon', 'Stop coordinator']);
  expect(entry()!.parentElement!.hasAttribute('data-menu')).toBe(true);

  await act(async () => contextMenu()!.querySelector<HTMLElement>('[data-coordinator-rename]')!.click());
  await until(() => document.activeElement instanceof HTMLInputElement, 'the name field');
  const field = document.activeElement as HTMLInputElement;
  expect([field.value, field.getAttribute('aria-label')]).toEqual(['Harbor desk', 'Coordinator name']);
  expect(entry()).toBeNull();
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(field, 'Harbor release desk');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await key(field, 'Enter');
  await until(() => names.length > 0, 'the rename');
  expect(names).toEqual([{ path: `/api/inbox/threads/${CHAT}/name`, name: 'Harbor release desk' }]);
  await until(() => entry()?.textContent?.includes('Harbor release desk') === true, 'the entry again, renamed');
  expectFocusOn(document.querySelector(`[data-coordinator-more="${ID}"]`), 'its "…", after the rename');
});

test.skipIf(!hasDom)('Escape leaves the name as it was; Change icon from the right-click opens the picker on the entry\'s face with Upload first', async () => {
  setCoordinatorsForTest(true, [record()]);
  await sidebar();
  await until(() => entry() !== null, 'its entry');
  await rightClick(entry()!);
  await until(() => contextMenu() !== null, 'its menu');
  await act(async () => contextMenu()!.querySelector<HTMLElement>('[data-coordinator-rename]')!.click());
  await until(() => document.activeElement instanceof HTMLInputElement, 'the name field');
  await key(document.activeElement as HTMLElement, 'Escape');
  await until(() => entry() !== null, 'the entry again');
  expect(names).toEqual([]);

  await rightClick(entry()!);
  await until(() => contextMenu() !== null, 'its menu again');
  await act(async () => contextMenu()!.querySelector<HTMLElement>('[data-coordinator-tot]')!.click());
  await until(() => !!document.querySelector(`[data-tot-picker="${ID}"]`), 'the picker');
  const groups = [...document.querySelectorAll<HTMLElement>('[data-tot-picker] [data-tot-group]')].map((g) => g.dataset.totGroup);
  expect(groups[0]).toBe('Yours');
  const first = document.querySelector<HTMLElement>('[data-tot-picker] [role="radio"]')!;
  expect([first.dataset.faceChoice, first.getAttribute('aria-label')]).toEqual(['upload', 'Upload a picture…']);
});

test.skipIf(!hasDom)('a coordinator showing its own picture draws it in its entry, from the computer it lives on; picked away, the Tot comes back', async () => {
  const picture = { type: 'image/webp', at: '2026-12-21T16:00:00.000Z' };
  setCoordinatorsForTest(true, [record({ tot: 'picture', picture })]);
  await sidebar();
  await until(() => entry() !== null, 'its entry');
  const img = () => entry()!.querySelector<HTMLImageElement>('img[data-co-picture]');
  expect(img()?.getAttribute('src')).toBe(`/api/inbox/coordinators/${ID}/picture?v=${encodeURIComponent(picture.at)}`);
  expect(entry()!.querySelector('[data-co-tot]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();

  setCoordinatorsForTest(true, [record({ tot: 'picture', picture, machine: 'inb_far' })]);
  await sidebar();
  await until(() => entry() !== null, 'the linked one\'s entry');
  expect(img()?.getAttribute('src')).toBe(`/api/inbox/m/inb_far/coordinators/${ID}/picture?v=${encodeURIComponent(picture.at)}`);
  act(() => root?.unmount());
  host?.remove();

  setCoordinatorsForTest(true, [record({ tot: 'artist', picture })]);
  await sidebar();
  await until(() => entry() !== null, 'its entry with a Tot');
  expect(img()).toBeNull();
  expect(entry()!.querySelector('[data-co-tot="artist"]')).not.toBeNull();
});
