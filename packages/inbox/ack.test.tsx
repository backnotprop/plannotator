/**
 * 👍 Looks good, as the window draws it (design record "inbox-acknowledge",
 * approved 2026-10-15, amended 2026-10-16: it is sent through to the agent):
 * the whole window (InboxApp) over a REAL Inbox in a temp data dir (its own
 * process, tests/helpers/inbox-dom-server.ts with its plain agent news, and
 * an Undo window of a few seconds). What is proved: the thread's foot is
 * Reply alone (the 👍 lives on the message: the owner's pick "A · On the message", 2026-12-18), with no New
 * message button; the message offers no plain 👍 while a question waits; its face's 👍 draws the
 * pill under the message ("goes to … in a few seconds"), shows no toast
 * (approval "inbox-reaction-tray"), and the row reads "👍 Looks good" in place of "Read" once the
 * list settles; Z takes it back. Once the window passes the line says it is
 * saved for the agent, and once its session took it, "👍 Looks good ·
 * Delivered to Claude Code, <time>". The line's other states on their own.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InboxListSection, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { RecipientConnection } from './deliveryLine';
import { resetListGroupsForTests } from './listGroups';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const { AckPill } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const SERVER_SCRIPT = resolve(import.meta.dir, '../../tests/helpers/inbox-dom-server.ts');

type World = { project: string; news: string[]; waiting: string };
let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let worlds: World[] = [];
let world: World = { project: '', news: [], waiting: '' };
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let posted: { path: string; body: Record<string, unknown> }[] = [];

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

async function api<T>(path: string): Promise<T> {
  return JSON.parse((await loopback(path)).text) as T;
}

async function serverMessages(threadId: string): Promise<InboxMessageWire[]> {
  return (await api<{ thread: { messages: InboxMessageWire[] } }>(`/api/inbox/threads/${threadId}`)).thread.messages;
}

async function serverRow(threadId: string) {
  const model = await api<{ sections: InboxListSection[] }>('/api/inbox/threads');
  return model.sections.flatMap((s) => s.threads).find((r) => r.thread_id === threadId)!;
}

const TESTS = 7;
/** The Undo window this file's Inbox runs with: long enough for a test's clicks, short enough to wait out. */
const UNDO_WINDOW_MS = 2_500;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-ack-dom-')));
  // Never the real tailscale, never the real data dir.
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS), 'news'], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, INBOX_DOM_SET_ASIDE_MS: String(UNDO_WINDOW_MS) },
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
  world = worlds.shift()!;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? String(init.body) : undefined;
    if (method === 'POST') posted.push({ path, body: body ? JSON.parse(body) : {} });
    const answer = await loopback(path, method, body);
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    close() {}
  };
  posted = [];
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
});

async function settle(ms = 40) {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  }
}

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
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
  await settle();
  return host;
}

const footButtons = (el: HTMLElement) =>
  [...el.querySelectorAll('section.ib-pane .ib-pfoot > .ib-acts button')].map((b) => b.textContent?.replace(/\s+/g, ' ').trim());
const face = (el: HTMLElement, id: string) => el.querySelector<HTMLButtonElement>(`section.ib-pane [data-react-face="${id}"]`);
/** The message's face, then its 👍 (a second time takes it back). */
async function looksGood(el: HTMLElement, id: string) {
  await until(() => face(el, id) !== null, 'the message face');
  await act(async () => face(el, id)!.click());
  await until(() => document.querySelector(`[data-react-strip="${id}"]`) !== null, 'the opened face');
  await act(async () => document.querySelector<HTMLElement>(`[data-react-strip="${id}"] button`)!.click());
}
const press = (key: string) =>
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

test.skipIf(!hasDom)('the foot is Reply alone, with no 👍, Ship it or New message button; the newest message\'s face is named React', async () => {
  const thread = world.news[0]!;
  const el = await renderApp(`#thread=${thread}`);
  await until(() => face(el, thread) !== null, 'the message face');
  expect(footButtons(el)).toEqual(['Reply']);
  expect(el.querySelector('section.ib-pane [data-ack]')).toBeNull();
  expect(el.querySelector('[data-new-message]')).toBeNull();
  expect(face(el, thread)!.getAttribute('aria-label')).toBe('React');
});

test.skipIf(!hasDom)('no plain 👍 while a question waits: the foot is Reply and the open question (Re-ask is in its list)', async () => {
  const el = await renderApp(`#thread=${world.waiting}`);
  await until(() => el.querySelector('section.ib-pane .ib-pfoot') !== null, 'the thread');
  await settle();
  expect(el.querySelector('section.ib-pane [data-react-face]')).toBeNull();
  expect(footButtons(el)).toEqual(['Reply', '1 open question']);
});

test.skipIf(!hasDom)('the message\'s 👍 draws the pill, with no toast; the row moves to Quiet; Z takes it back', async () => {
  const thread = world.news[1]!;
  const el = await renderApp(`#thread=${thread}`);
  await until(() => face(el, thread) !== null, 'the message face');
  const before = (await serverMessages(thread)).length;
  await looksGood(el, thread);
  await until(() => el.querySelector('[data-ack-pill]') !== null, 'the line under the message');
  expect(posted.filter((p) => p.path.endsWith('/ack'))).toEqual([{ path: `/api/inbox/messages/${thread}/ack`, body: expect.objectContaining({ ack: true }) }]);
  // The thread holds the same messages, the last one acknowledged; inside the Undo window it is not sent yet.
  const messages = await serverMessages(thread);
  expect(messages).toHaveLength(before);
  expect(messages.at(-1)!.ack).toMatchObject({ label: 'Looks good', settled_seq: null });
  const pill = el.querySelector('[data-ack-pill]') as HTMLElement;
  expect(pill.getAttribute('data-ack-pill')).toBe('pending');
  expect(pill.textContent).toContain('goes to Claude Code in a few seconds');
  // No toast after a reaction (approval "inbox-reaction-tray"): the pill under the message is the confirmation.
  expect(el.querySelector('.ib-toast')).toBeNull();
  expect((await serverRow(thread)).section).toBe('quiet');

  // Leave the thread: the row settles in Quiet, with no words for the 👍 (the owner, 2026-12-16).
  act(() => (el.querySelector('.ib-phead [aria-label="Close the thread"]') as HTMLButtonElement).click());
  await until(() => el.querySelector('[data-section-id="quiet"] .ib-band') !== null, 'the Quiet band');
  // Quiet is folded: open it.
  act(() => (el.querySelector('[data-section-id="quiet"] .ib-band') as HTMLButtonElement).click());
  await until(() => el.querySelector(`[data-section-id="quiet"] [data-row="${thread}"]`) !== null, 'the row in Quiet');
  expect(el.querySelector(`.ib-listcol [data-row="${thread}"]`)?.textContent).not.toContain('Looks good');

  // Z inside the Undo window (the toast is kept unseen): the ack and its Mark read are gone.
  press('z');
  await until(async () => (await serverMessages(thread)).at(-1)!.ack === null, 'the Undo');
  expect((await serverRow(thread)).read_at ?? null).toBeNull();
  expect(posted.filter((p) => p.path.endsWith('/ack')).at(-1)!.body).toMatchObject({ ack: false });
}, 30_000);

test.skipIf(!hasDom)('Mark unread in ⋯ on the read a 👍 made brings the thread back and keeps the 👍', async () => {
  const thread = world.news[1]!;
  const el = await renderApp(`#thread=${thread}`);
  await looksGood(el, thread);
  await until(async () => ((await serverRow(thread)).read_at ?? null) !== null, 'the read the 👍 made');
  await act(async () => el.querySelector<HTMLElement>('section.ib-pane [data-thread-more]')!.click());
  await until(() => document.querySelector('[data-thread-menu] [data-thread-unread-item]') !== null, 'Mark unread in ⋯');
  // The read draws no bar in the thread, and ⋯ has no Move back (the owner, 2026-12-01): Mark unread is the way back.
  expect(el.querySelector('section.ib-pane')!.textContent).not.toContain('It stays out of the top');
  expect(document.querySelector('[data-thread-menu]')!.textContent).not.toContain('Move back');
  await act(async () => document.querySelector<HTMLElement>('[data-thread-menu] [data-thread-unread-item]')!.click());
  await until(async () => ((await serverRow(thread)).read_at ?? null) === null, 'the read ended');
  expect((await serverRow(thread)).unread).toBe(true);
  // The person did not take the 👍 back: it stays (pressing it again on the message, or its Undo, is how it goes).
  expect((await serverMessages(thread)).at(-1)!.ack).not.toBeNull();
}, 30_000);

test.skipIf(!hasDom)('the message\'s 👍 pressed again takes it back; the line says each state on its way to the agent', async () => {
  const thread = world.news[2]!;
  const el = await renderApp(`#thread=${thread}`);
  await looksGood(el, thread);
  await until(() => el.querySelector('[data-ack-pill]') !== null, 'the line under the message');
  await looksGood(el, thread);
  await until(() => el.querySelector('[data-ack-pill]') === null, 'the reaction taken back');
  expect(posted.filter((p) => p.path.endsWith('/ack')).at(-1)!.body).toMatchObject({ ack: false });

  const at = '2026-10-15T10:59:00.000Z';
  const base = { label: 'Looks good', at, read_seq: 4 };
  const lineOf = (ack: NonNullable<InboxMessageWire['ack']>, wakes: boolean, connection?: RecipientConnection | null) => {
    const box = document.createElement('div');
    document.body.appendChild(box);
    const pillRoot = createRoot(box);
    act(() => pillRoot.render(<AckPill ack={ack} agent="Claude Code" wakes={wakes} connection={connection} />));
    const pill = box.querySelector('[data-ack-pill]')!;
    // A 👍 asks nothing of the agent: never a Send now beside it.
    expect(box.querySelector('button')).toBeNull();
    const out = { state: pill.getAttribute('data-ack-pill'), text: pill.textContent ?? '' };
    act(() => pillRoot.unmount());
    box.remove();
    return out;
  };
  expect(lineOf({ ...base, settled_seq: null }, true)).toMatchObject({ state: 'pending', text: expect.stringContaining('goes to Claude Code in a few seconds') });
  expect(lineOf({ ...base, settled_seq: 5, note_id: 'msg_note' }, true)).toMatchObject({ state: 'queued', text: expect.stringContaining('Queued for Claude Code; it gets this as its next turn.') });
  // The same honest words as a reply's line, from the session's connection now (deliveryLine).
  const sent = { ...base, settled_seq: 5, note_id: 'msg_note' };
  expect(lineOf(sent, true, { busy: true, idle_since: null, send_now: true })).toMatchObject({ state: 'queued', text: expect.stringContaining('Queued · Claude Code is working; it gets this when its turn ends.') });
  expect(lineOf(sent, true, { busy: false, idle_since: at, send_now: true })).toMatchObject({ state: 'sending', text: expect.stringContaining('Sending to Claude Code…') });
  expect(lineOf(sent, true, null)).toMatchObject({ state: 'queued', text: expect.stringContaining('Queued for Claude Code; it gets this when its session is back.') });
  expect(lineOf({ ...base, settled_seq: 5, note_id: 'msg_note' }, false)).toMatchObject({ state: 'saved', text: expect.stringContaining('Saved for Claude Code. It sees it when it next reads this thread.') });
  // Settled before it was sent through (an older Inbox): no wake will take it.
  expect(lineOf({ ...base, settled_seq: 5 }, true).state).toBe('saved');
  // The window ended after the thread moved on: not sent, and says why.
  expect(lineOf({ ...base, settled_seq: 5, note_id: null, not_sent: 'replied' }, true)).toEqual({ state: 'not-sent', text: '👍 Looks goodnot sent: you replied' });
  expect(lineOf({ ...base, settled_seq: 5, note_id: null, not_sent: 'wrote_again' }, true)).toEqual({ state: 'not-sent', text: '👍 Looks goodnot sent: Claude Code wrote again' });
  const delivered = lineOf({ ...base, settled_seq: 5, note_id: 'msg_note', delivered_at: '2026-10-15T11:04:00.000Z' }, true);
  expect(delivered.state).toBe('delivered');
  expect(delivered.text).toMatch(/^👍 Looks goodDelivered to Claude Code, /);
  expect(delivered.text).not.toContain('not sent');
}, 30_000);

test.skipIf(!hasDom)('after the Undo window the 👍 is sent: saved for the agent, then "Delivered to Claude Code" once its session took it', async () => {
  const thread = world.news[0]!;
  const el = await renderApp(`#thread=${thread}`);
  await looksGood(el, thread);
  await until(() => el.querySelector('[data-ack-pill]')?.getAttribute('data-ack-pill') === 'pending', 'the pending line');
  await until(async () => (await serverMessages(thread)).at(-1)!.ack?.settled_seq != null, 'the Undo window to pass');
  // The window reads the thread again (this test's EventSource is a stand-in): the 👍 waits for the agent.
  act(() => root?.unmount());
  host?.remove();
  const again = await renderApp(`#thread=${thread}`);
  await until(() => again.querySelector('[data-ack-pill]')?.getAttribute('data-ack-pill') === 'saved', 'the saved line');
  // Sent: the reaction control leaves the message (no button, no tray to reach by keyboard); the line under it stays
  // (owner, 2026-11-07, approval "inbox-reaction-tray"). The store refuses a change too (store-ack-delivery.test.ts).
  expect(face(again, thread)).toBeNull();
  expect(again.querySelector('[data-ack-pill]')!.textContent).toMatch(/^👍 Looks good/);
  // Its session's connection takes it, as the bridge's `delivered` records.
  const session = (await serverMessages(thread)).at(-1)!.author as { session: string };
  (child!.stdin as import('bun').FileSink).write(`${JSON.stringify({ deliver: { session: session.session } })}\n`);
  (child!.stdin as import('bun').FileSink).flush();
  await until(async () => (await serverMessages(thread)).at(-1)!.ack?.delivered_at != null, 'the delivery');
  act(() => root?.unmount());
  host?.remove();
  const last = await renderApp(`#thread=${thread}`);
  await until(() => last.querySelector('[data-ack-pill]')?.getAttribute('data-ack-pill') === 'delivered', 'the delivered line');
  expect(last.querySelector('[data-ack-pill]')!.textContent).toMatch(/^👍 Looks goodDelivered to Claude Code, \d/);
  // The note that carried it is not drawn as a message of the thread.
  expect(last.querySelectorAll('section.ib-pane [data-message-id]').length).toBe((await serverMessages(thread)).length);
}, 30_000);
