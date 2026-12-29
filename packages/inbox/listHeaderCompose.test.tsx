/**
 * Search and New thread in the window's bar on a computer. The whole window (InboxApp) over a REAL Inbox server in a
 * temp data dir (tests/helpers/inbox-dom-server.ts). What this catches: either going missing, or a second pair in the
 * list's header, with the sidebar open, closed or a thread open; one that opens nothing after the sidebar was drawn
 * again; and focus not coming back to it when compose closes.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NO_BROWSER } from '../../tests/helpers/no-browser';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const { storage } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');

const SIDEBAR_COOKIE = 'plannotator-inbox-sidebar-open';

let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let dir: string | null = null;
let seeded: { waiting: string } | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;

function loopback(path: string, method = 'GET', body?: string): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}` } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', fail);
    if (body) req.write(body);
    req.end();
  });
}

beforeAll(async () => {
  if (!hasDom) return;
  // Cookies (the sidebar's open state) need a real origin.
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-list-compose-dom-')));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), '1'], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_BROWSER: NO_BROWSER },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  let line = '';
  while (!line.includes('\n')) {
    const { value, done } = await reader.read();
    if (done) throw new Error('the Inbox did not start');
    line += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const started = JSON.parse(line.trim()) as { port: number; worlds: { waiting: string }[] };
  port = started.port;
  seeded = started.worlds[0]!;
});

afterAll(async () => {
  if (!hasDom) return;
  child?.kill();
  await child?.exited;
  child = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

beforeEach(() => {
  if (!hasDom) return;
  storage.removeItem(SIDEBAR_COOKIE);
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const answer = await loopback(String(input), init?.method ?? 'GET', init?.body ? String(init.body) : undefined);
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    close() {}
  };
  window.location.hash = '';
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  storage.removeItem(SIDEBAR_COOKIE);
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function renderApp(hash = '') {
  window.location.hash = hash;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => !!host!.querySelector('.ib-lhead h1') && !!host!.querySelector('[data-thread-id]'), 'the list');
  return host;
}

const barCompose = (el: ParentNode) => el.querySelector<HTMLButtonElement>('[data-window-strip] [data-open-compose]');
const barSearch = (el: ParentNode) => el.querySelector<HTMLButtonElement>('[data-window-strip] [data-open-search]');
const searchDialog = () => document.querySelector('[role="dialog"][aria-label="Search the Inbox"]');
const sidebarState = (el: ParentNode) => el.querySelector('[data-collapsible]')?.getAttribute('data-state') ?? null;
const dialog = () => document.querySelector('dialog[data-compose]') as HTMLDialogElement | null;
const onePair = (el: ParentNode) => {
  expect(el.querySelectorAll('[data-open-search]')).toHaveLength(1);
  expect(el.querySelectorAll('[data-open-compose]')).toHaveLength(1);
  expect(barSearch(el)).not.toBeNull();
  expect(barCompose(el)).not.toBeNull();
};
const toggle = (el: ParentNode) => act(() => (el.querySelector('[data-window-strip] [data-sidebar="trigger"]') as HTMLButtonElement).click());

test.skipIf(!hasDom)('one Search and one New thread, the same buttons in the bar with the sidebar open, closed and open again', async () => {
  const el = await renderApp();
  expect(sidebarState(el)).toBe('expanded');
  onePair(el);
  const [search, compose] = [barSearch(el), barCompose(el)];
  toggle(el);
  await until(() => sidebarState(el) === 'collapsed', 'the sidebar closed');
  onePair(el);
  toggle(el);
  await until(() => sidebarState(el) === 'expanded', 'the sidebar open');
  onePair(el);
  expect(barSearch(el)).toBe(search);
  expect(barCompose(el)).toBe(compose);
  // The header's right end is Tidy's ⋮.
  expect(el.querySelector('.ib-lhead')!.lastElementChild).toBe(el.querySelector('.ib-lhead [data-tidy-menu]'));
});

test.skipIf(!hasDom)('the sidebar closed: New thread opens compose, and focus comes back to it; Search opens the search', async () => {
  storage.setItem(SIDEBAR_COOKIE, 'false');
  const el = await renderApp();
  expect(sidebarState(el)).toBe('collapsed');
  const button = barCompose(el)!;
  expect(button.getAttribute('aria-label')).toBe('New thread');
  expect(button.getAttribute('aria-haspopup')).toBe('dialog');
  // The component tooltip, never the browser's native one.
  expect(button.hasAttribute('title')).toBe(false);
  act(() => button.focus());
  act(() => button.click());
  await until(() => !!dialog()?.querySelector('[data-compose-to]'), 'compose');
  // Empty, so Escape closes it at once; focus goes back to what opened it.
  act(() => {
    (dialog()!.querySelector('textarea') ?? dialog()!).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await until(() => dialog() === null, 'compose closed');
  await until(() => document.activeElement === barCompose(el), 'focus back on New thread');

  const search = barSearch(el)!;
  expect(search.getAttribute('aria-label')).toBe('Search');
  expect(search.getAttribute('aria-haspopup')).toBe('dialog');
  act(() => search.click());
  await until(() => searchDialog() !== null, 'search');
});

test.skipIf(!hasDom)('a thread open beside the list: New thread is still there and opens compose', async () => {
  storage.setItem(SIDEBAR_COOKIE, 'false');
  const el = await renderApp(`#thread=${seeded!.waiting}`);
  await until(() => !!el.querySelector('.ib-listcol.ib-narrow'), 'the list beside the thread');
  onePair(el);
  act(() => barCompose(el)!.click());
  await until(() => !!dialog()?.querySelector('[data-compose-to]'), 'compose');
});
