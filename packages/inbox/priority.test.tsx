/**
 * The person's Priority as the window draws it: the whole window (InboxApp)
 * over a REAL Inbox in a temp data dir (its own process,
 * tests/helpers/inbox-dom-server.ts). What is proved: a mark
 * in priority.json shows nowhere and offers nothing; Clear its ranking takes a
 * ranked thread out of the ranking and its Undo ranks it again; an older Inbox
 * (rows without a `priority` key) offers no item and its thread still shows.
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
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { resetListGroupsForTests } from './listGroups';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const { resetListReads } = (hasDom ? await import('./api') : {}) as typeof import('./api');

type World = { project: string; stopped: string; waiting: string };
let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let worlds: World[] = [];
let ids: World;
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
/** While set, list reads come back as an Inbox from before Priority answers them: no `priority` key on any row. */
let older = false;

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

interface ListModel {
  serverSession: string;
  sections: InboxListSection[];
}
const serverList = async () => JSON.parse((await loopback('/api/inbox/threads?archived=exclude')).text) as ListModel;
async function addOnServer(id: string) {
  const { serverSession } = await serverList();
  expect((await loopback(`/api/inbox/threads/${id}/priority`, 'POST', JSON.stringify({ serverSession, priority: true }))).status).toBe(200);
}

/** An older Inbox's answer: the same JSON with every row's `priority` key gone. */
function withoutPriority(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPriority);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) if (key !== 'priority') out[key] = withoutPriority(inner);
  return out;
}

const TESTS = 3;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-priority-dom-')));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS)], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const lines = (child.stdout as ReadableStream<Uint8Array>).getReader();
  let line = '';
  while (!line.includes('\n')) {
    const { value, done } = await lines.read();
    if (done) throw new Error('the Inbox did not start');
    line += new TextDecoder().decode(value);
  }
  const started = JSON.parse(line.trim()) as { port: number; worlds: World[] };
  port = started.port;
  worlds = started.worlds;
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
  ids = worlds.shift()!;
  older = false;
  // Each test reads the whole list first: a kept list would carry the rows of the test before (and their `priority`).
  resetListReads();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const answer = await loopback(path, method, init?.body ? String(init.body) : undefined);
    const text = older && method === 'GET' && path.startsWith('/api/inbox/threads') ? JSON.stringify(withoutPriority(JSON.parse(answer.text))) : answer.text;
    return new Response(text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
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
  // Which groups are closed is kept for the page (listGroups.ts): each test starts as a first visit.
  resetListGroupsForTests();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
  document.body.innerHTML = '';
});

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function renderApp(hash = '', first = ids.waiting) {
  window.location.hash = hash;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => !!rowButton(first), 'the list');
}

const rowButton = (id: string) => document.querySelector<HTMLElement>(`.ib-lbody [data-thread-id="${id}"]`);
const menu = () => document.querySelector<HTMLElement>('[data-row-menu]');
const items = () => [...(menu()?.querySelectorAll('[role="menuitem"]') ?? [])].map((el) => el.textContent?.trim());
const toast = () => document.querySelector<HTMLElement>('[data-inbox-toast]');

async function openMenu(id: string) {
  await act(async () => {
    rowButton(id)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 }));
  });
  await until(() => menu()?.getAttribute('data-row-menu') === id, 'the menu');
}

async function choose(action: string) {
  const el = menu()!.querySelector<HTMLElement>(`[data-row-action="${action}"]`)!;
  await act(async () => el.click());
}

async function undo() {
  const button = toast()!.querySelector<HTMLElement>('[data-toast-undo]')!;
  await act(async () => button.click());
}

async function priorityView() {
  // The page keeps the view, so an earlier test may have left it on.
  const button = document.querySelector<HTMLElement>('[data-view-switch-to="priority"]')!;
  if (button.getAttribute('aria-pressed') !== 'true') await act(async () => button.click());
  await until(() => document.querySelector('[data-priority-list]') !== null, 'the Priority view');
}

test.skipIf(!hasDom)('a mark already in priority.json shows nowhere: the thread sits in its own place, and its menu offers nothing of Priority', async () => {
  await addOnServer(ids.waiting);
  await renderApp();
  await priorityView();
  const rows = [...document.querySelectorAll('[data-priority-list] [data-thread-id]')].map((el) => el.getAttribute('data-thread-id'));
  expect(rows.indexOf(ids.stopped)).toBeLessThan(rows.indexOf(ids.waiting));
  expect([...document.querySelectorAll('[data-priority-place]')].map((el) => el.getAttribute('data-priority-place'))).toEqual(rows.map((_, i) => String(i + 1)));
  await openMenu(ids.waiting);
  expect(items().slice(0, 4)).toEqual(['Open in its own tab', 'Select', 'Star thread', 'Rename thread…']);
  expect(menu()!.querySelector('[data-row-action^="priority-"]')).toBeNull();
});

test.skipIf(!hasDom)('Clear its ranking is offered on a waiting thread an agent ranked, and takes it out of the ranking; Undo ranks it again', async () => {
  const { serverSession } = await serverList();
  expect((await loopback(`/api/inbox/threads/${ids.waiting}/priority`, 'POST', JSON.stringify({ serverSession, item: true, priority: { why: 'Holds up the release' } }))).status).toBe(200);
  const ranked = async () => ((await serverList()) as unknown as { ranking: { thread_id: string }[] }).ranking.map((entry) => entry.thread_id);
  await renderApp();
  await openMenu(ids.waiting);
  expect(items()).toContain('Clear its ranking');
  await choose('priority-remove');
  await until(async () => !(await ranked()).includes(ids.waiting), 'it out of the ranking');
  await until(() => toast()?.textContent?.includes('Back in its usual place') === true, 'the toast');
  await undo();
  await until(async () => (await ranked()).includes(ids.waiting), 'it ranked again');
});

test.skipIf(!hasDom)('an older Inbox (no `priority` key on rows): no item, and the thread still in the Priority view', async () => {
  // Added on this Inbox, read as an older one answers: nothing of it shows.
  await addOnServer(ids.waiting);
  older = true;
  await renderApp();
  await openMenu(ids.waiting);
  expect(menu()!.querySelector('[data-row-action^="priority-"]')).toBeNull();
  await act(async () => void (menu()!.contains(document.activeElement) ? document.activeElement! : menu()!).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await until(() => !menu(), 'the menu closed');
  await priorityView();
  expect(rowButton(ids.waiting)).not.toBeNull();
});
