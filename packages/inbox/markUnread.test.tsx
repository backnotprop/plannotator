/**
 * Mark unread (the owner's ask, 2026-10-31: "I need a way to mark a message
 * unread"), as the window draws it: the whole window (InboxApp) over a REAL
 * Inbox server in a temp data dir (its own process,
 * tests/helpers/inbox-dom-server.ts, seeded with plain agent news). What is
 * proved: on a thread read by opening it the header's disabled Mark read is
 * Mark unread (and `E` still does nothing there), and ⋯ More does not repeat
 * it; while the list holds the row in New the header's button is Mark unread
 * too (the owner, 2026-11-02); ⋯ More offers Mark unread with a Mark read
 * standing (whose pressed Read button stays); the row's hover
 * action toggles (Mark read on a row that waits, Mark unread on a read row,
 * never opening the thread); Mark unread from the open thread closes it and
 * puts the row back in New, bold, sends nothing to the agent, leaves set
 * aside questions closed. Its toast's Undo is a look capped at what Mark
 * unread took back: a question that arrives during the toast stays open and
 * new; on a thread marked read it puts back the same Mark read. A Mark unread
 * pressed while a Mark read is on its way goes after it. A stale row, where
 * the server wrote nothing, gets no toast. Mark read on a row whose Mark read
 * stands only gives the look back, and its Undo takes the look alone, never a
 * Move back. An opened thread whose question still
 * waits (the owner, 2026-11-25): the row's hover action and the header's ⋯
 * offer Mark unread, the ⋯ keeps Mark read beside it, and Mark unread leaves
 * the row in Waiting on you, bold, its question open; one not opened keeps
 * Mark read.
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
import type { InboxListSection, InboxQuestion } from '@plannotator/core/inbox-types';
import { resetListGroupsForTests } from './listGroups';
import { hover } from './testing/tooltip';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');

/** The real Inbox, in its own process: happy-dom's Response cannot be served from this one. */

let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
/** One seeded project per test: the window keeps the first server session it saw, so every test shares one server. */
type World = { project: string; stopped: string; waiting: string; news: string[] };
let worlds: World[] = [];
let ids: World = { project: '', stopped: '', waiting: '', news: [] };
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let posted: { path: string; body: Record<string, unknown> }[] = [];
/** The writes in the order they reached the server (after `holdReads`). */
let arrived: string[] = [];
let holdReads: Promise<void> | null = null;

/** One request to the real Inbox over loopback (happy-dom's own fetch would resolve against its page). */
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

type ThreadModel = { thread: { messages: { author: { kind: string }; questions?: InboxQuestion[] }[] } };
const threadOf = async (id: string) => JSON.parse((await loopback(`/api/inbox/threads/${id}`)).text) as ThreadModel;

async function serverSection(threadId: string): Promise<string | undefined> {
  const model = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
  return model.sections.find((s) => s.threads.some((t) => t.thread_id === threadId))?.id;
}

const TESTS = 13;

/** An agent writing while a test runs (inbox-dom-server.ts `send`). */
function agentWrites(send: { project: string; session: string; body: string; reply_to: string }) {
  const stdin = child!.stdin as { write(data: string): number; flush(): void };
  stdin.write(`${JSON.stringify({ send })}\n`);
  stdin.flush();
}

const QUESTION = [':::question', 'Which index should the blog use?', '', '- [ ] Pagefind', '- [ ] Orama', ':::'].join('\n');

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-markunread-dom-')));
  // Never the real tailscale, never the real data dir.
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS), 'news'], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
    stdin: 'pipe',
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
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? String(init.body) : undefined;
    // The window's own report that a run line came or went: it goes out on a timer, at any moment.
    if (method === 'POST' && !path.endsWith('/machines/steps-watch')) posted.push({ path, body: body ? JSON.parse(body) : {} });
    // A Mark read held on its way (a slow network), for the test that Mark unread waits for it.
    if (method === 'POST' && holdReads && path.endsWith('/read')) await holdReads;
    if (method === 'POST') arrived.push(path);
    const answer = await loopback(path, method, body);
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  // The event stream is not needed: every action reads the list again itself.
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    close() {}
  };
  posted = [];
  arrived = [];
  holdReads = null;
  window.location.hash = '';
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  // Which groups are closed is kept for the page (listGroups.ts): each test starts with Quiet and Snoozed closed.
  resetListGroupsForTests();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
  document.body.innerHTML = '';
});

/** Act until `check` holds (the window's reads go to another process), or fail after 5 s. */
async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function renderApp(hash: string) {
  window.location.hash = hash;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => !!document.querySelector('section.ib-pane .ib-phead'), 'the thread header');
  // The look the thread's opening sends has landed.
  await until(() => posted.some((p) => p.path.endsWith('/seen')), 'the look');
}

/** The window on the project's list, no thread open. */
async function renderList(firstRow: string) {
  window.location.hash = `#project=${ids.project}`;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => !!rowButton(firstRow), 'the list');
}

/** The row's hover action, with the pointer on the row: its buttons are drawn only then (rowParts.tsx `RowWithAction`). */
const rowAction = (threadId: string, kind: 'read' | 'unread') => {
  const row = document.querySelector(`.ib-lbody [data-row="${threadId}"] [data-thread-id]`);
  if (row) hover(row);
  return document.querySelector<HTMLButtonElement>(`.ib-lbody [data-row="${threadId}"] [data-row-mark-${kind}]`);
};

/** Base UI opens on the pointer's press, as a person's click does. */
async function press(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    el.click();
  });
}

const head = () => document.querySelector<HTMLElement>('section.ib-pane .ib-phead');
const toast = () => document.querySelector<HTMLElement>('[data-inbox-toast]');
const rowButton = (id: string) => document.querySelector<HTMLElement>(`.ib-listcol [data-thread-id="${id}"]`);
const sectionOfRow = (id: string) => document.querySelector(`.ib-listcol [data-row="${id}"] [data-section]`)?.getAttribute('data-section') ?? null;

/** The header's ⋯ More, open; its Mark unread item (null when it offers none). */
async function moreUnreadItem(): Promise<HTMLElement | null> {
  await press(head()!.querySelector<HTMLElement>('[data-thread-more]')!);
  await until(() => !!document.querySelector('[data-thread-menu]'), 'the ⋯ menu');
  return document.querySelector<HTMLElement>('[data-thread-menu] [data-thread-unread-item]');
}

/** The open ⋯ menu's Mark read item, or null. */
const moreReadItem = () => document.querySelector<HTMLElement>('[data-thread-menu] [data-thread-read-item]');

/** The row's menu (a right-click on the row), open. */
async function openRowMenu(threadId: string) {
  await act(async () => {
    rowButton(threadId)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 }));
  });
  await until(() => document.querySelector('[data-row-menu]')?.getAttribute('data-row-menu') === threadId, 'the row menu');
}

/** The open row menu's item for `action` (rowMenu.ts), or null. */
const rowMenuItem = (action: string) => document.querySelector<HTMLElement>(`[data-row-menu] [data-row-action="${action}"]`);

/** After Mark unread: the thread closed, the row back in New and bold, the toast up, nothing written to the thread. */
async function expectBackInNew(threadId: string, messagesBefore: number) {
  expect(posted.at(-1)!.path).toBe(`/api/inbox/threads/${threadId}/mark-unread`);
  await until(() => !window.location.hash.includes('thread='), 'the thread to close');
  await until(() => sectionOfRow(threadId) === 'new', 'the row drawn in New');
  expect(rowButton(threadId)!.classList.contains('ib-u')).toBe(true);
  expect(await serverSection(threadId)).toBe('new');
  expect(toast()?.querySelector('[data-toast-lead]')?.textContent).toBe('Marked unread');
  // Nothing sent: no message (no note) was added to the thread.
  expect((await threadOf(threadId)).thread.messages.length).toBe(messagesBefore);
}

test.skipIf(!hasDom)("a thread read by opening it: ⋯ More offers Mark unread and no Mark read, E stays idle, and Undo reads it again", async () => {
  const id = ids.news[0]!;
  // Looked at before this window loads: it is drawn in Quiet, not held in New.
  await loopback(`/api/inbox/threads/${id}/seen`, 'POST', '{}');
  expect(await serverSection(id)).toBe('quiet');
  await renderApp(`#thread=${id}`);
  await until(() => !!head()?.querySelector('[data-thread-more]'), 'the header');
  expect(await moreUnreadItem()).not.toBeNull();
  // Nothing waits here: no Mark read beside it.
  expect(moreReadItem()).toBeNull();
  await press(head()!.querySelector<HTMLElement>('[data-thread-more]')!);
  await until(() => !document.querySelector('[data-thread-menu]'), 'the ⋯ menu to close');
  // E is Mark read's key: it does nothing on a thread nothing waits in, as before.
  const writes = posted.length;
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
  });
  expect(posted.length).toBe(writes);

  const messages = (await threadOf(id)).thread.messages.length;
  const button = (await moreUnreadItem())!;
  await act(async () => button.click());
  await expectBackInNew(id, messages);
  await act(async () => {
    toast()!.querySelector<HTMLButtonElement>('[data-toast-undo]')!.click();
  });
  await until(async () => (await serverSection(id)) === 'quiet', 'the thread read again');
  expect(posted.at(-1)!.path).toBe(`/api/inbox/threads/${id}/seen`);
  // Capped: the look covers what Mark unread took back and nothing later.
  expect(typeof posted.at(-1)!.body.through_seq).toBe('number');
});

async function openWithoutListRefresh() {
  const id = ids.news[0]!;
  await renderList(id);
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(true);
  const get = globalThis.fetch;
  let failed = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).split('?')[0] === '/api/inbox/threads') {
      failed++;
      throw new TypeError('List refresh timed out');
    }
    return get(input, init);
  }) as typeof fetch;

  await act(async () => rowButton(id)!.click());
  await until(() => failed > 0 && !!head(), 'the failed list read after opening');
  await until(async () => (await serverSection(id)) === 'quiet', 'the acknowledged look');
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(false);
  return { id, restore: () => { globalThis.fetch = get; } };
}

test.skipIf(!hasDom)('a confirmed look and reply stay on the row when list refreshes fail', async () => {
  const { id } = await openWithoutListRefresh();
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('section.ib-pane button')].find((b) => b.textContent?.trim() === label)!;
  await act(async () => button('Reply').click());
  const text = document.querySelector<HTMLTextAreaElement>('section.ib-pane textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Phone reply');
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Send').click());
  await until(() => rowButton(id)?.textContent?.includes('You: Phone reply') === true, 'the sent reply on the row');
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(false);
}, 15_000);

test.skipIf(!hasDom)('a look held for a linked computer that is offline keeps the row read until the list lands', async () => {
  const id = ids.news[0]!;
  await renderList(id);
  const get = globalThis.fetch;
  let looked = false;
  let asked = false;
  let land = () => {};
  const held = new Promise<void>((done) => (land = done));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0]!;
    if (path.endsWith(`/threads/${id}/seen`)) {
      looked = true;
      // inbox-machines.ts: the held write's answer names no thread.
      return new Response(JSON.stringify({ outbox: { state: 'queued' }, machine: null }), { status: 202, headers: { 'Content-Type': 'application/json' } });
    }
    if (looked && path === '/api/inbox/threads') {
      asked = true;
      await held;
    }
    return get(input, init);
  }) as typeof fetch;
  await act(async () => rowButton(id)!.click());
  await until(() => asked && !!head(), 'the list read after the held look');
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(false);
  await act(async () => land());
}, 15_000);

test.skipIf(!hasDom)('a fresh list can show another window’s Mark unread after a failed refresh', async () => {
  const { id, restore } = await openWithoutListRefresh();
  await loopback(`/api/inbox/threads/${id}/mark-unread`, 'POST', '{}');
  expect(await serverSection(id)).toBe('new');
  restore();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-list-refresh]')!.click());
  await until(() => rowButton(id)?.classList.contains('ib-u') === true, 'the new unread mark');
}, 15_000);

test.skipIf(!hasDom)("a plain update opened from the list: ⋯ More's Mark unread (the owner, 2026-11-02) closes it and leaves it unread", async () => {
  const id = ids.news[0]!;
  expect(await serverSection(id)).toBe('new');
  // Opened from the list, as a person opens it. Opened by address, the list's first read could land after the look
  // and draw the row in Quiet, never held in New, so the header's button raced the read (a flaky failure).
  await renderList(id);
  await until(() => sectionOfRow(id) === 'new', 'the row in New');
  await act(async () => rowButton(id)!.click());
  await until(() => !!head(), 'the thread header');
  await until(() => posted.some((p) => p.path.endsWith('/seen')), 'the look sent');
  await until(async () => (await serverSection(id)) === 'quiet', 'the look');
  // Read on the server: ⋯ More offers Mark unread.
  const messages = (await threadOf(id)).thread.messages.length;
  const item = await moreUnreadItem();
  expect(item === null).toBe(false);
  await act(async () => item!.click());
  await expectBackInNew(id, messages);
  // It stays unread: nothing looks at it again.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 400));
  });
  expect(await serverSection(id)).toBe('new');
  expect(posted.filter((p) => p.path === `/api/inbox/threads/${id}/seen`).length).toBe(1);
}, 15_000);

test.skipIf(!hasDom)("the row's hover action toggles: Mark read on a row that waits, Mark unread on a read row, bold in place, in New after a tidy", async () => {
  const id = ids.news[0]!;
  await loopback(`/api/inbox/threads/${id}/seen`, 'POST', '{}');
  await renderList(ids.waiting);
  // A row that waits on the person: Mark read, never Mark unread.
  expect(rowAction(ids.waiting, 'read')).not.toBeNull();
  expect(rowAction(ids.waiting, 'unread')).toBeNull();
  // The read row: Mark unread in Mark read's place.
  await until(() => sectionOfRow(id) === 'quiet', 'the read row in Quiet');
  expect(rowAction(id, 'read')).toBeNull();
  const button = rowAction(id, 'unread')!;

  const messages = (await threadOf(id)).thread.messages.length;
  await act(async () => button.click());
  // It never opens the thread.
  expect(window.location.hash).toBe(`#project=${ids.project}`);
  expect(posted.at(-1)!.path).toBe(`/api/inbox/threads/${id}/mark-unread`);
  // The list holds still (approval "inbox-list-view", R7): bold where it is, with Mark read again; the
  // toast names it and never says it moved.
  await until(() => rowButton(id)?.classList.contains('ib-u') === true, 'the row bold in place');
  expect(toast()?.querySelector('[data-toast-lead]')?.textContent).toBe('Marked unread');
  expect(toast()?.textContent).not.toContain('back in New');
  expect((await threadOf(id)).thread.messages.length).toBe(messages);
  await until(() => rowAction(id, 'read') !== null && rowAction(id, 'unread') === null, 'Mark read on the row again');
  // The tidy (the list's title refreshes it): back in New, bold.
  await act(async () => document.querySelector<HTMLButtonElement>('[data-list-refresh]')!.click());
  await until(() => sectionOfRow(id) === 'new', 'the row back in New');
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(true);
});

test.skipIf(!hasDom)('a thread marked read: ⋯ More leads with Mark unread and has no Move back; it ends the read, reopens the question and brings the thread back bold', async () => {
  const id = ids.waiting;
  await loopback(`/api/inbox/threads/${id}/read`, 'POST', '{}');
  await renderApp(`#thread=${id}`);
  await until(() => !!head()?.querySelector('[data-thread-more]'), 'the header');
  const item = await moreUnreadItem();
  expect(item).not.toBeNull();
  // The owner, 2026-12-01: "drop 'Move back to the top'; Mark unread brings the thread back up".
  expect(document.querySelector('[data-thread-menu]')!.textContent).not.toContain('Move back');
  expect(document.querySelector('[data-thread-menu] [role="menuitem"]')?.textContent?.trim()).toBe('Mark unread');
  const messages = (await threadOf(id)).thread.messages.length;
  await act(async () => item!.click());
  expect(posted.at(-1)!.path).toBe(`/api/inbox/threads/${id}/mark-unread`);
  await until(() => !window.location.hash.includes('thread='), 'the thread to close');
  // The Mark read no longer stands: its question is open again, so the row is bold in Waiting on you.
  await until(() => sectionOfRow(id) === 'waiting', 'the row drawn in Waiting on you');
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(true);
  const list = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
  expect(list.sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)).toMatchObject({ section: 'waiting', unread: true, read_at: null });
  expect((await threadOf(id)).thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
  expect((await threadOf(id)).thread.messages.length).toBe(messages);
});

test.skipIf(!hasDom)("Mark unread's Undo on a thread marked read puts back the same Mark read, its question closed, with no new Mark read", async () => {
  const id = ids.waiting;
  await loopback(`/api/inbox/threads/${id}/read`, 'POST', '{}');
  const readAtOf = async () => (JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] }).sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)?.read_at ?? null;
  const readAt = await readAtOf();
  expect(readAt).not.toBeNull();
  await renderList(ids.stopped);
  await until(() => !!rowAction(id, 'unread'), 'Mark unread on the read row');
  await act(async () => rowAction(id, 'unread')!.click());
  await until(() => toast()?.querySelector('[data-toast-lead]')?.textContent === 'Marked unread', 'the toast');
  expect((await threadOf(id)).thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
  await act(async () => {
    toast()!.querySelector<HTMLButtonElement>('[data-toast-undo]')!.click();
  });
  await until(() => posted.some((p) => p.path === `/api/inbox/threads/${id}/mark-unread` && p.body.undo === true), 'the Undo');
  await until(async () => (await serverSection(id)) === 'quiet', 'the row back in Quiet');
  expect(posted.filter((p) => p.path.endsWith(`/${id}/read`))).toHaveLength(0);
  expect(await readAtOf()).toBe(readAt);
  expect((await threadOf(id)).thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['closed']);
});

test.skipIf(!hasDom)('Mark read on a row whose Mark read stands gives the look back; its Undo takes the look alone, leaving that Mark read and its question closed', async () => {
  const id = ids.waiting;
  await loopback(`/api/inbox/threads/${id}/read`, 'POST', '{}');
  // The look taken back with the Mark read left standing (Mark all as read's Undo, an older Inbox's Mark unread).
  await loopback(`/api/inbox/threads/${id}/mark-unread`, 'POST', JSON.stringify({ look_only: true }));
  await renderList(id);
  // Bold in New with the Mark read standing. The row's hover action there is Mark unread (a thread marked read always
  // takes it, markRead.ts `canMarkUnread`), so Mark read is the row menu's (rowMenu.ts).
  await until(() => sectionOfRow(id) === 'new', 'the row in New');
  await openRowMenu(id);
  await act(async () => rowMenuItem('read')!.click());
  await until(async () => (await serverSection(id)) === 'quiet', 'the row back in Quiet');
  expect(posted.some((p) => p.path === `/api/inbox/threads/${id}/read`)).toBe(true);
  await until(() => !!toast(), 'the toast');
  await act(async () => {
    toast()!.querySelector<HTMLButtonElement>('[data-toast-undo]')!.click();
  });
  await until(async () => (await serverSection(id)) === 'new', 'the row back in New');
  expect(posted.at(-1)).toMatchObject({ path: `/api/inbox/threads/${id}/mark-unread`, body: { look_only: true } });
  expect(posted.some((p) => p.path === `/api/inbox/threads/${id}/unread`)).toBe(false);
  // Said as Mark unread's toast says it (nothing moved back), without that toast's Undo.
  await until(() => document.querySelector('[data-inbox-live]')?.textContent?.startsWith('Marked unread. ') === true, 'the live region');
  const list = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
  expect(list.sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)?.read_at).not.toBeNull();
  expect((await threadOf(id)).thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['closed']);
}, 15_000);

test.skipIf(!hasDom)('Mark unread pressed while the Mark read is still on its way goes after it: the thread ends unread, its question open', async () => {
  const id = ids.waiting;
  let release!: () => void;
  holdReads = new Promise<void>((done) => (release = done));
  await renderList(id);
  await until(() => !!rowAction(id, 'read'), 'Mark read on the row');
  await act(async () => rowAction(id, 'read')!.click());
  // Drawn read at once, so the row offers Mark unread while the Mark read is held.
  await until(() => !!rowAction(id, 'unread'), 'Mark unread on the row drawn read');
  await act(async () => rowAction(id, 'unread')!.click());
  await act(async () => {
    await new Promise((done) => setTimeout(done, 300));
  });
  expect(arrived.filter((p) => p.endsWith(`/${id}/mark-unread`))).toHaveLength(0);
  release();
  await until(() => arrived.some((p) => p === `/api/inbox/threads/${id}/mark-unread`), 'Mark unread after the read');
  expect(arrived.indexOf(`/api/inbox/threads/${id}/read`)).toBeLessThan(arrived.indexOf(`/api/inbox/threads/${id}/mark-unread`));
  await until(async () => (await serverSection(id)) === 'waiting', 'the row in Waiting on you');
  const list = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
  expect(list.sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)).toMatchObject({ read_at: null, unread: true });
  expect((await threadOf(id)).thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
}, 15_000);

test.skipIf(!hasDom)("Undo after a question arrives during the toast: it never closes that question, and the new message stays new", async () => {
  const id = ids.waiting;
  await loopback(`/api/inbox/threads/${id}/read`, 'POST', '{}');
  await renderList(ids.stopped);
  await until(() => !!rowAction(id, 'unread'), 'Mark unread on the read row');
  await act(async () => rowAction(id, 'unread')!.click());
  await until(() => toast()?.querySelector('[data-toast-lead]')?.textContent === 'Marked unread', 'the toast');

  // The agent asks while the toast is up.
  agentWrites({ project: ids.project, session: 'ses_late', body: QUESTION, reply_to: id });
  await until(async () => (await threadOf(id)).thread.messages.length === 2, 'the agent to write');

  const reads = posted.filter((p) => p.path.endsWith(`/${id}/read`)).length;
  await act(async () => {
    toast()!.querySelector<HTMLButtonElement>('[data-toast-undo]')!.click();
  });
  await until(() => posted.at(-1)!.path === `/api/inbox/threads/${id}/seen`, 'the Undo');
  await until(() => !toast(), 'the toast to go');
  // No fresh Mark read: the new question is open (and the first, which Mark unread reopened), and the thread waits on
  // the person with its message still new.
  expect(posted.filter((p) => p.path.endsWith(`/${id}/read`)).length).toBe(reads);
  const states = (await threadOf(id)).thread.messages.map((m) => (m.questions ?? []).map((q) => q.state));
  expect(states).toEqual([['open'], ['open']]);
  const list = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
  expect(list.sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)).toMatchObject({ section: 'waiting', unseen: 1, unread: true });
});

test.skipIf(!hasDom)('a stale row: when the thread is new already the server writes nothing, so no toast says "Marked unread"', async () => {
  const id = ids.news[0]!;
  await loopback(`/api/inbox/threads/${id}/seen`, 'POST', '{}');
  await renderList(ids.waiting);
  await until(() => !!rowAction(id, 'unread'), 'Mark unread on the read row');
  // An agent writes before the click; the row on screen has not heard (no event stream here).
  agentWrites({ project: ids.project, session: 'ses_late2', body: 'Update: one more page indexed.', reply_to: id });
  await until(async () => (await serverSection(id)) === 'new', 'the agent to write');
  await act(async () => rowAction(id, 'unread')!.click());
  await until(() => posted.at(-1)!.path === `/api/inbox/threads/${id}/mark-unread`, 'the write');
  // The list reads again and shows what is true in place (bold, with Mark read; it goes to New at the tidy, R7);
  // nothing offers an Undo.
  await until(() => rowButton(id)?.classList.contains('ib-u') === true && rowAction(id, 'read') !== null, 'the row refreshed in place');
  expect(toast()).toBeNull();
});

test.skipIf(!hasDom)('an opened thread whose question waits: the row and ⋯ offer Mark unread, ⋯ keeps Mark read, and it stays in Waiting on you, its question open', async () => {
  const id = ids.waiting;
  expect(await serverSection(id)).toBe('waiting');
  await renderList(id);
  await until(() => sectionOfRow(id) === 'waiting', 'the row in Waiting on you');
  // Not opened yet: bold, Mark read on the row; so is the thread the agent is stopped on.
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(true);
  expect(rowAction(id, 'read')).not.toBeNull();
  expect(rowAction(id, 'unread')).toBeNull();
  expect(rowAction(ids.stopped, 'read')).not.toBeNull();
  expect(rowAction(ids.stopped, 'unread')).toBeNull();

  await act(async () => rowButton(id)!.click());
  await until(() => !!head(), 'the thread header');
  await until(async () => (await serverSection(id)) === 'waiting' && posted.some((p) => p.path === `/api/inbox/threads/${id}/seen`), 'the look');
  // Opened: not bold, still in Waiting on you, and the row's hover action is Mark unread.
  await until(() => rowAction(id, 'unread') !== null, 'Mark unread on the opened row');
  expect(rowAction(id, 'read')).toBeNull();
  expect(rowButton(id)!.classList.contains('ib-u')).toBe(false);
  expect(sectionOfRow(id)).toBe('waiting');
  // The header's ⋯ agrees, and Mark read (set the question aside) is still there beside it.
  expect(await moreUnreadItem()).not.toBeNull();
  expect(moreReadItem()).not.toBeNull();
  await press(head()!.querySelector<HTMLElement>('[data-thread-more]')!);
  await until(() => !document.querySelector('[data-thread-menu]'), 'the ⋯ menu to close');

  const messages = (await threadOf(id)).thread.messages.length;
  await act(async () => rowAction(id, 'unread')!.click());
  await until(() => posted.at(-1)?.path === `/api/inbox/threads/${id}/mark-unread`, 'the write');
  await until(() => !window.location.hash.includes('thread='), 'the thread to close');
  // Only the look moved: Waiting on you, bold, its question open, nothing sent; the toast promises no move.
  await until(() => toast()?.querySelector('[data-toast-lead]')?.textContent === 'Marked unread', 'the toast');
  expect(toast()?.textContent).not.toContain('back in New');
  const list = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
  expect(list.sections.flatMap((s) => s.threads).find((t) => t.thread_id === id)).toMatchObject({ section: 'waiting', unseen: 1, unread: true, questions: { open: 1 } });
  expect((await threadOf(id)).thread.messages.flatMap((m) => (m.questions ?? []).map((q) => q.state))).toEqual(['open']);
  expect((await threadOf(id)).thread.messages.length).toBe(messages);
  await until(() => sectionOfRow(id) === 'waiting' && rowButton(id)?.classList.contains('ib-u') === true, 'the row bold in Waiting on you');
  // Bold again, so Mark read is the row's action again.
  await until(() => rowAction(id, 'read') !== null && rowAction(id, 'unread') === null, 'Mark read on the row again');
}, 15_000);
