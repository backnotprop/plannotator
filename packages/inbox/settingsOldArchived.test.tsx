/**
 * Settings → Storage's "Delete old archived threads" (#4776), on the Settings page alone over a scripted `fetch`.
 * What would regress: the menu not saying how many each age would delete, an age with none still pickable, a pick
 * deleting without the second click, the delete asked for another age than the one picked or for other threads than
 * the count was made of, the Enter that picked an age (held, or pressed twice) deleting at once, Escape not taking the
 * ask back, counts from before a delete shown after it, or Settings' Archived count not read again after a delete.
 * Which threads go is the server's (packages/server/inbox-old-archived.test.ts).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxStorageModel, SettingsModel } from './api';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { SettingsPage } = (hasDom ? await import('./components/Settings') : {}) as typeof import('./components/Settings');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { ASK_SETTLE_MS } = (hasDom ? await import('./components/OldArchivedDelete') : {}) as typeof import('./components/OldArchivedDelete');
const { useArchivedTotal } = (hasDom ? await import('./data/archivedTotal') : {}) as typeof import('./data/archivedTotal');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { url: string; body: Record<string, unknown> }[] = [];
let previews = 0;
let archivedReads = 0;

const GB = 1024 * 1024 * 1024;
const NINETY = Array.from({ length: 42 }, (_, i) => `msg_old${i}`);

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posts = [];
  previews = 0;
  archivedReads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return new Response(JSON.stringify({ ok: true, deleted: 42, bytes: 1.2 * GB, thread_ids: ['msg_a'], store }));
    }
    if (url.includes('/api/inbox/settings/storage/old-archived')) {
      previews += 1;
      return new Response(
        JSON.stringify({
          ages: [
            { days: 30, threads: 57, bytes: 2 * GB, thread_ids: [...NINETY, ...Array.from({ length: 15 }, (_, i) => `msg_mid${i}`)] },
            { days: 90, threads: 42, bytes: 1.2 * GB, thread_ids: NINETY },
            { days: 365, threads: 0, bytes: 0, thread_ids: [] },
          ],
        }),
      );
    }
    if (url.includes('/api/inbox/threads/archived')) {
      archivedReads += 1;
      return new Response(JSON.stringify({ threads: [], total: 10 - archivedReads }));
    }
    if (url.includes('/api/inbox/sessions')) return new Response(JSON.stringify({ serverSession: 's', home: '/home/u', projects: [] }));
    return new Response('{}');
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  globalThis.fetch = savedFetch;
});

const settings = {
  serverSession: 's',
  version: '0.29.0',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: ['plannotator', 'inbox', 'mcp'],
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed: false, allowed_origin: null },
  phones: false,
  store_dir: '/home/u/.plannotator/inbox',
} as unknown as SettingsModel;

const store: InboxStorageModel = {
  dir: '/home/u/.plannotator/inbox',
  bytes: 3000,
  projects: [{ id: 'prj_harbor', name: 'harbor', root: '/work/harbor', bytes: 3000, threads: [{ thread_id: 'msg_a', subject: 'Retry the upload', bytes: 3000 }] }],
};

function render() {
  const noop = () => {};
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
  });
  act(() => {
    root!.render(
      <SidebarProvider>
        <SettingsPage
          settings={settings}
          context={null}
          error={null}
          section="storage"
          onToggleTool={noop}
          onToggleTailscale={noop}
          tailscaleBusy={false}
          permission="granted"
          onToggleNotifications={noop}
          onDeleteThread={async () => {}}
          onDeleteProject={async () => {}}
          store={store}
        />
      </SidebarProvider>,
    );
  });
  return host!;
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

async function press(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    el.click();
  });
  await settle();
}

const item = (days: number) => document.querySelector<HTMLElement>(`[data-old-archived-age="${days}"]`)!;
const disabled = (el: HTMLElement) => el.hasAttribute('data-disabled') || el.getAttribute('aria-disabled') === 'true';

test.skipIf(!hasDom)('the menu says how many each age would delete; a pick asks first, and only the second click deletes that age', async () => {
  const el = render();
  await press(el.querySelector<HTMLElement>('[data-old-archived]')!);
  expect(previews).toBe(1);
  expect(item(30).textContent).toContain('57');
  expect(item(90).textContent).toContain('42');
  expect(disabled(item(90))).toBe(false);
  // None that old: the age cannot be picked.
  expect(item(365).textContent).toContain('none');
  expect(disabled(item(365))).toBe(true);

  await press(item(90));
  // Picking only asks: nothing is deleted yet, and the ask names the count and the size.
  expect(posts).toEqual([]);
  const ask = el.querySelector<HTMLButtonElement>('[data-old-archived-confirm]')!;
  expect(ask.getAttribute('data-old-archived-confirm')).toBe('90');
  expect(ask.textContent).toContain('42 archived threads');
  expect(ask.textContent).toContain('1.2 GB');

  await wait(ASK_SETTLE_MS + 50);
  await act(async () => ask.click());
  await settle();
  expect(posts.map((p) => [new URL(p.url, 'http://x').pathname, p.body.days])).toEqual([['/api/inbox/settings/storage/old-archived/delete', 90]]);
  // The delete names exactly the threads the count was made of: the server deletes no other.
  expect(posts[0]!.body.thread_ids).toEqual(NINETY);
  // The button is back, and its next open counts again: the counts never outlive a delete.
  expect(el.querySelector('[data-old-archived-confirm]')).toBeNull();
  await press(el.querySelector<HTMLElement>('[data-old-archived]')!);
  expect(previews).toBe(2);
});

test.skipIf(!hasDom)('the Enter that picked the age never deletes: a press right after the ask, or a held key, is ignored; Escape takes the ask back', async () => {
  const el = render();
  await press(el.querySelector<HTMLElement>('[data-old-archived]')!);
  await press(item(90));
  const ask = () => el.querySelector<HTMLButtonElement>('[data-old-archived-confirm]');
  // A second Enter at once (the button turns its Enter into a click): nothing is deleted, the ask stays.
  await act(async () => ask()!.click());
  await settle();
  expect(posts).toEqual([]);
  expect(ask()).not.toBeNull();
  // A held Enter repeats: its repeats do nothing even once the ask has settled.
  await wait(ASK_SETTLE_MS + 50);
  const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
  act(() => void ask()!.dispatchEvent(held));
  expect(held.defaultPrevented).toBe(true);
  // Escape: the plain button again, with the focus, and nothing deleted.
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => void ask()!.dispatchEvent(escape));
  await settle();
  expect(ask()).toBeNull();
  expectFocusOn(el.querySelector('[data-old-archived]'), 'the plain button');
  expect(posts).toEqual([]);
});

test.skipIf(!hasDom)("Settings' Archived count is read again when a Delete changes the sizes, with no store change to move the cursor", async () => {
  const seen: { total: number | null } = { total: null };
  function Probe({ storeKey }: { storeKey: unknown }) {
    seen.total = useArchivedTotal(true, '5', false, storeKey);
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
  });
  act(() => root!.render(<Probe storeKey={store} />));
  await settle();
  expect(archivedReads).toBe(1);
  expect(seen.total).toBe(9);
  // A Delete answers new sizes (a new store object); the cursor stays 5.
  act(() => root!.render(<Probe storeKey={{ ...store, bytes: 0 }} />));
  await settle();
  expect(archivedReads).toBe(2);
  expect(seen.total).toBe(8);
});
