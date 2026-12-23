/**
 * The person's Priority as the window draws it: the whole window (InboxApp)
 * over a REAL Inbox in a temp data dir (its own process,
 * tests/helpers/inbox-dom-server.ts). What is proved: Add to Priority in the
 * row menu pins the row in the Priority view, with its toast and live line, and
 * Undo takes the pin off; Remove's Undo puts back the first time of the add; an
 * thread an agent ranked offers Remove too; an
 * archive drops the add and Archive's Undo brings it back; an older Inbox (rows
 * without a `priority` key) offers no item and its thread still shows.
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
const serverRow = async (id: string) => (await serverList()).sections.flatMap((s) => s.threads).find((r) => r.thread_id === id) ?? null;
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

const TESTS = 5;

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
const live = () => document.querySelector<HTMLElement>('[data-inbox-live]')?.textContent ?? '';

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

/** The list's Priority view: which rows it draws, pins above the rest. */
async function priorityView() {
  // The page keeps the view, so an earlier test may have left it on.
  const button = document.querySelector<HTMLElement>('[data-view-switch-to="priority"]')!;
  if (button.getAttribute('aria-pressed') !== 'true') await act(async () => button.click());
  await until(() => document.querySelector('[data-priority-list]') !== null, 'the Priority view');
}
const pinnedHere = (id: string) => document.querySelector(`[data-priority-list] [data-thread-id="${id}"] [data-priority-place="pin"]`) !== null;

test.skipIf(!hasDom)('Add to Priority pins the row in the Priority view, with its toast; Undo takes the pin off', async () => {
  await renderApp();
  await priorityView();
  const subject = (await serverRow(ids.waiting))!.subject;
  expect(pinnedHere(ids.waiting)).toBe(false);
  await openMenu(ids.waiting);
  expect(items().slice(0, 4)).toEqual(['Open in its own tab', 'Select', 'Star thread', 'Add to Priority']);
  await choose('priority-add');

  await until(() => pinnedHere(ids.waiting), 'the pin');
  expect(document.querySelectorAll(`.ib-lbody [data-thread-id="${ids.waiting}"]`)).toHaveLength(1);
  expect((await serverRow(ids.waiting))!.priority).toMatchObject({ person: true, ask: null });
  await until(() => toast()?.textContent?.includes('Added to Priority') === true, 'the toast');
  expect(toast()!.textContent).toContain(`“${subject}”`);
  await until(() => live().includes(`Added “${subject}” to Priority.`), 'the live line');

  await undo();
  await until(() => rowButton(ids.waiting) !== null && !pinnedHere(ids.waiting), 'the pin off');
  expect((await serverRow(ids.waiting))!.priority).toBeNull();
  await until(() => live().includes('Removed from Priority again.'), 'the live line');
});

test.skipIf(!hasDom)('Remove from Priority names the thread; its Undo puts back the first time of the add', async () => {
  await addOnServer(ids.waiting);
  const first = (await serverRow(ids.waiting))!.priority!.at;
  const subject = (await serverRow(ids.waiting))!.subject;
  await renderApp();
  await openMenu(ids.waiting);
  expect(items().slice(0, 4)).toEqual(['Open in its own tab', 'Select', 'Star thread', 'Remove from Priority']);
  await choose('priority-remove');

  await until(() => toast()?.textContent?.includes('Back in its usual place') === true, 'the toast');
  expect(toast()!.textContent).toContain(`“${subject}”`);
  expect((await serverRow(ids.waiting))!.priority).toBeNull();

  await undo();
  await until(async () => (await serverRow(ids.waiting))!.priority !== null, 'the pin back');
  expect((await serverRow(ids.waiting))!.priority).toEqual({ person: true, at: first, ask: null });
  await until(() => live().includes('Back in Priority.'), 'the live line');
});

test.skipIf(!hasDom)('Clear its ranking is offered on a waiting thread an agent ranked, and takes it out of the ranking; Undo ranks it again', async () => {
  const { serverSession } = await serverList();
  expect((await loopback(`/api/inbox/threads/${ids.waiting}/priority`, 'POST', JSON.stringify({ serverSession, item: true, priority: { why: 'Holds up the release' } }))).status).toBe(200);
  const ranked = async () => ((await serverList()) as unknown as { ranking: { thread_id: string }[] }).ranking.map((entry) => entry.thread_id);
  await renderApp();
  await openMenu(ids.waiting);
  expect(items()).toContain('Clear its ranking');
  expect(items()).not.toContain('Remove from Priority');
  expect(items()).not.toContain('Add to Priority');
  await choose('priority-remove');
  await until(async () => !(await ranked()).includes(ids.waiting), 'it out of the ranking');
  await until(() => toast()?.textContent?.includes('Back in its usual place') === true, 'the toast');
  await undo();
  await until(async () => (await ranked()).includes(ids.waiting), 'it ranked again');
});

test.skipIf(!hasDom)("an archive drops the add; Archive's Undo brings it back with its first time", async () => {
  await addOnServer(ids.waiting);
  const first = (await serverRow(ids.waiting))!.priority!.at;
  await renderApp();
  await openMenu(ids.waiting);
  await choose('archive');
  await until(async () => (await serverRow(ids.waiting)) === null, 'the archive');
  await until(() => toast()?.querySelector('[data-toast-undo]') != null, "the archive's toast");

  await undo();
  await until(async () => (await serverRow(ids.waiting))?.priority?.at === first, 'the add back with its first time');
});

test.skipIf(!hasDom)('an older Inbox (no `priority` key on rows): no item, and the thread still in the Priority view', async () => {
  // Added on this Inbox, read as an older one answers: nothing of it shows.
  await addOnServer(ids.waiting);
  older = true;
  await renderApp();
  await openMenu(ids.waiting);
  expect(items()).not.toContain('Add to Priority');
  expect(items()).not.toContain('Remove from Priority');
  expect(menu()!.querySelector('[data-row-action^="priority-"]')).toBeNull();
  await act(async () => void (menu()!.contains(document.activeElement) ? document.activeElement! : menu()!).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await until(() => !menu(), 'the menu closed');
  await priorityView();
  expect(rowButton(ids.waiting)).not.toBeNull();
});
