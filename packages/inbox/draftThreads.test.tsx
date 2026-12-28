/**
 * Draft threads (Settings → Capabilities → "New threads as drafts"), as the window draws them: the whole window
 * (InboxApp) over a REAL Inbox server in a temp data dir (its own process, tests/helpers/inbox-dom-server.ts), as
 * compose.test.tsx does for the dialog. New message opens beside the list instead of in the dialog.
 *
 * What this catches: New message still a dialog with the switch on, or beside the list with it off, or New review
 * beside the list; the caret not in the message; words typed in the last moment before another thread opens lost, or a
 * reopened draft without them; Escape closing the pane without keeping them; an empty new thread, or one emptied, left
 * in Drafts; a Send that leaves the pane, sends twice or loses the words when it fails.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inboxId } from '@plannotator/core/inbox-types';

import { NO_BROWSER } from '../../tests/helpers/no-browser';
import { expectFocusOn } from '../../tests/helpers/focus';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const { EMPTY_LAYOUT, follow, openAt } = await import('./panes/layoutModel');
const { LAYOUT_KEY, encodeLayout } = await import('./panes/savedLayout');
const { goesBeside } = await import('./compose/draftThreads');
const { ASSISTANT_DRAFT_TO } = await import('./assistant/assistantStore');

let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let dir: string | null = null;
let projects: string[] = [];
/** The seeded world's thread ids (tests/helpers/inbox-dom-server.ts). */
let seeded: { waiting: string } | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let savedXhr: unknown;
/** The window has read its settings: before that it cannot know the switch. */
let settingsRead = 0;
let posted: { path: string; body: Record<string, unknown> }[] = [];
/** When set, the server's answer to a compose Send (POST /api/inbox/messages) is this instead, once `sendHeld` lets it. */
let sendAnswer: { status: number; body: Record<string, unknown> } | null = null;
let sendHeld: Promise<void> | null = null;
/** When set, the server's answer to a draft's save is this instead. */
let draftAnswer: { status: number; body: Record<string, unknown> } | null = null;

function loopback(path: string, method = 'GET', body?: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', fail);
    if (body) req.write(body);
    req.end();
  });
}

/** One poll from an agent connection working in `project`: the session is live for 30 s after it. */
async function poll(session: string, hostName: string, project: string) {
  const { token } = JSON.parse(readFileSync(join(dir!, 'data', 'inbox', 'inbox.json'), 'utf8')) as { token: string };
  const answer = await loopback(
    '/api/inbox/bridge/poll',
    'POST',
    JSON.stringify({ session, host: hostName, waitMs: 0, project_path: project, started_at: Date.now() - 60_000, busy: false }),
    { Authorization: `Bearer ${token}` },
  );
  expect(answer.status).toBe(200);
}

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-draft-threads-')));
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
  const model = JSON.parse((await loopback('/api/inbox/projects')).text) as { projects: { root: string }[] };
  projects = model.projects.map((p) => p.root);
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
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? String(init.body) : undefined;
    if (method === 'POST') posted.push({ path, body: body ? JSON.parse(body) : {} });
    if (draftAnswer && method === 'POST' && /^\/api\/inbox\/drafts\/drf_[^/]+$/.test(path)) {
      return new Response(JSON.stringify(draftAnswer.body), { status: draftAnswer.status, headers: { 'Content-Type': 'application/json' } });
    }
    if (sendHeld && method === 'POST' && path === '/api/inbox/messages') await sendHeld;
    if (sendAnswer && method === 'POST' && path === '/api/inbox/messages') {
      return new Response(JSON.stringify(sendAnswer.body), { status: sendAnswer.status, headers: { 'Content-Type': 'application/json' } });
    }
    const answer = await loopback(path, method, body);
    if (method === 'GET' && path.split('?')[0] === '/api/inbox/settings') settingsRead += 1;
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    close() {}
  };
  savedXhr = (globalThis as Record<string, unknown>).XMLHttpRequest;
  (globalThis as Record<string, unknown>).XMLHttpRequest = LoopbackXhr;
  uploadHeld = null;
  posted = [];
  sendAnswer = null;
  sendHeld = null;
  draftAnswer = null;
  window.location.hash = '';
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
  (globalThis as Record<string, unknown>).XMLHttpRequest = savedXhr;
});

async function until(check: () => boolean | Promise<boolean>, what: string, tries = 100) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function renderApp(hash = '') {
  window.location.hash = hash;
  settingsRead = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => !!host!.querySelector('.ib-side [data-open-compose]') && settingsRead > 0, 'the window and its settings');
  await wait(50);
  return host;
}

const dialog = () => document.querySelector('dialog[data-compose]') as HTMLDialogElement | null;


/** The window's upload (api.ts uploadFile) carried over loopback; `uploadHeld` keeps its answer back. */
let uploadHeld: Promise<void> | null = null;
class LoopbackXhr {
  status = 0;
  responseText = '';
  upload = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private path = '';
  private aborted = false;
  open(_method: string, path: string) {
    this.path = path;
  }
  setRequestHeader() {}
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  send(file: Blob) {
    void (async () => {
      const words = await file.text();
      await uploadHeld;
      if (this.aborted) return;
      const answer = await loopback(this.path, 'POST', words, { 'Content-Type': 'application/octet-stream' });
      this.status = answer.status;
      this.responseText = answer.text;
      this.onload?.();
    })();
  }
}

const pane = () => document.querySelector<HTMLElement>('[data-draft-thread-pane]');
const box = () => pane()?.querySelector<HTMLElement>('[data-compose]') ?? null;
const field = () => box()!.querySelector<HTMLTextAreaElement>('[data-compose-text] textarea')!;
const openRoute = () => new URLSearchParams(window.location.hash.slice(1)).get('thread');
const row = (id: string) => host!.querySelector<HTMLButtonElement>(`.ib-lbody [data-thread-id="${id}"]`);

function type(words: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  const text = field();
  act(() => {
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const click = (el: HTMLElement | null) => act(async () => el!.click());
const escape = (from: Element) => act(async () => void from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));

/** The switch as the person sets it, before the window opens. */
async function setSwitch(on: boolean) {
  const answer = await loopback('/api/inbox/settings', 'POST', JSON.stringify({ draft_threads: { on } }));
  expect(answer.status).toBe(200);
}

async function newThread(): Promise<string> {
  await click(host!.querySelector<HTMLElement>('.ib-side [data-open-compose]'));
  await until(() => !!box()?.querySelector('[data-compose-text] textarea'), 'New message beside the list');
  return pane()!.getAttribute('data-draft-thread-pane')!;
}

async function pickTo(session: string) {
  await until(() => box()!.querySelector('button[data-compose-to]:not([data-loading])') !== null, 'To loaded');
  await click(box()!.querySelector<HTMLElement>('button[data-compose-to]'));
  await until(() => box()!.querySelector(`[role="option"][data-compose-session="${session}"]`) !== null, 'the agent in the picker');
  await click(box()!.querySelector<HTMLElement>(`[role="option"][data-compose-session="${session}"]`));
  await until(() => box()!.querySelector(`[data-compose-to="${session}"]`) !== null, 'To names it');
}

async function drafts(): Promise<{ id: string; body: string }[]> {
  return (JSON.parse((await loopback('/api/inbox/drafts')).text) as { drafts: { id: string; body: string }[] }).drafts;
}

async function clearDrafts() {
  for (const draft of await drafts()) await loopback(`/api/inbox/drafts/${draft.id}/delete`, 'POST', '{}');
}

test.skipIf(!hasDom)('off: New message is the dialog; on: it opens beside the list, the caret in the message', async () => {
  await setSwitch(false);
  await renderApp();
  await click(host!.querySelector<HTMLElement>('.ib-side [data-open-compose]'));
  await until(() => !!dialog(), 'the dialog');
  expect(pane()).toBeNull();
  act(() => root!.unmount());
  host!.remove();

  await setSwitch(true);
  await renderApp();
  await until(() => host!.querySelector('.ib-lbody [data-thread-id]') !== null, 'the list');
  const id = await newThread();
  expect(dialog()).toBeNull();
  expect(openRoute()).toBe(id);
  expectFocusOn(field());
  // The list is still there and usable, and the pane says what it is.
  expect(host!.querySelector('.ib-lbody [data-thread-id]')).not.toBeNull();
  expect(pane()!.querySelector('[data-header-title]')?.textContent).toBe('New thread');
  expect(box()!.querySelector('[data-compose-thread-row]')).not.toBeNull();
}, 60_000);

test.skipIf(!hasDom)('words typed just before another thread opens are kept, and the draft\'s row brings them back', async () => {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  type('Move the ledger import to the new job.');
  // At once, before the pause that saves on its own.
  await click(row(seeded!.waiting));
  await until(() => pane() === null && openRoute() === seeded!.waiting, 'the thread');
  await until(async () => (await drafts()).some((draft) => draft.id === id && draft.body === 'Move the ledger import to the new job.'), 'the draft kept');
  await until(() => host!.querySelector('[data-view-switch-to="drafts"]') !== null, 'the Drafts view offered');
  await click(host!.querySelector<HTMLElement>('[data-view-switch-to="drafts"]'));
  await click(row(id));
  await until(() => !!box(), 'the draft beside the list');
  expect(field().value).toBe('Move the ledger import to the new job.');
  expect(row(id)!.getAttribute('aria-current')).toBe('true');
  // The view the person was in stays as the draft opens.
  expect(host!.querySelector('[data-view-switch-to="drafts"]')!.getAttribute('aria-pressed')).toBe('true');
  // Taken empty again and left: nothing stays in Drafts.
  type('');
  await click(row(seeded!.waiting) ?? host!.querySelector<HTMLElement>('[data-draft-thread-close]'));
  await until(async () => (await drafts()).length === 0, 'the emptied draft gone');
}, 60_000);

test.skipIf(!hasDom)('Escape closes the pane and keeps the words, Reopen brings them back; an empty new thread leaves nothing', async () => {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  type('Ask harbor about the retry limit.');
  await escape(field());
  await until(() => pane() === null, 'the pane closed');
  expect(openRoute()).toBeNull();
  expect((await drafts()).map((draft) => [draft.id, draft.body])).toEqual([[id, 'Ask harbor about the retry limit.']]);
  const reopen = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Reopen')!;
  await click(reopen);
  await until(() => !!box(), 'the draft again');
  expect(openRoute()).toBe(id);
  expect(field().value).toBe('Ask harbor about the retry limit.');
  await click(pane()!.querySelector<HTMLElement>('[data-draft-thread-close]'));
  await until(() => pane() === null, 'closed');

  await clearDrafts();
  await newThread();
  await escape(field());
  await until(() => pane() === null, 'closed empty');
  await wait(300);
  expect(await drafts()).toEqual([]);
}, 60_000);

test.skipIf(!hasDom)('a reload opens the draft in its pane with what was saved', async () => {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  type('Read this again after a reload.');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  act(() => root!.unmount());
  host!.remove();
  await renderApp(`#thread=${id}`);
  await until(() => !!box(), 'the draft after the reload');
  expect(field().value).toBe('Read this again after a reload.');
}, 60_000);

test.skipIf(!hasDom)('Send: a failure is said in the box and keeps the words; sent, the pane shows the started thread and the draft is gone', async () => {
  await clearDrafts();
  await setSwitch(true);
  await poll('ses_beside', 'claude-code', projects[0]!);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  type('Look at the flaky upload test.');
  await pickTo('ses_beside');

  sendAnswer = { status: 500, body: { error: 'The Inbox could not write it.', code: 'internal' } };
  await click(box()!.querySelector<HTMLElement>('[data-compose-send]'));
  await until(() => (box()!.textContent ?? '').includes('The Inbox could not write it.'), 'the failure in the box');
  expect(field().value).toBe('Look at the flaky upload test.');
  expect(openRoute()).toBe(id);

  sendAnswer = null;
  posted = [];
  await click(box()!.querySelector<HTMLElement>('[data-compose-send]'));
  await until(() => pane() === null && (openRoute() ?? '').startsWith('msg_'), 'the started thread');
  await until(() => (host!.querySelector('section.ib-pane')?.textContent ?? '').includes('Look at the flaky upload test.'), 'its message in the same place');
  expect(posted.filter((p) => p.path === '/api/inbox/messages')).toHaveLength(1);
  expect(await drafts()).toEqual([]);
  // The thread took the draft's place: Back is not the sent draft.
  expect(row(openRoute()!)).not.toBeNull();
}, 60_000);

test.skipIf(!hasDom)('a Send that fails after the person went to another thread leaves its words in Drafts', async () => {
  await clearDrafts();
  await setSwitch(true);
  await poll('ses_away', 'claude-code', projects[0]!);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  await pickTo('ses_away');
  type('Sent as I walk away.');
  let answer = () => {};
  sendHeld = new Promise((done) => (answer = done));
  sendAnswer = { status: 500, body: { error: 'The Inbox could not write it.', code: 'internal' } };
  await click(box()!.querySelector<HTMLElement>('[data-compose-send]'));
  await click(row(seeded!.waiting));
  await until(() => pane() === null, 'the other thread');
  expect(await drafts()).toEqual([]);
  answer();
  await until(() => (document.querySelector('[data-inbox-toast]')?.textContent ?? '').includes('Not sent. The Inbox could not write it.'), 'said where the person is');
  await until(async () => (await drafts()).some((draft) => draft.id === id && draft.body === 'Sent as I walk away.'), 'the words kept');
}, 60_000);

test.skipIf(!hasDom)('a Send that lands after the person went to another thread leaves them there, and offers the new one', async () => {
  await clearDrafts();
  await setSwitch(true);
  await poll('ses_landed', 'claude-code', projects[0]!);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  await newThread();
  await pickTo('ses_landed');
  type('Started as I walk away.');
  let land = () => {};
  sendHeld = new Promise((done) => (land = done));
  await click(box()!.querySelector<HTMLElement>('[data-compose-send]'));
  await click(row(seeded!.waiting));
  await until(() => pane() === null, 'the other thread');
  land();
  await until(() => (document.body.textContent ?? '').includes('Sent to'), 'said as sent');
  await wait(200);
  expect(openRoute()).toBe(seeded!.waiting);
  expect(await drafts()).toEqual([]);
}, 60_000);

test.skipIf(!hasDom)('a draft opened again while its Send is on its way is that same Send: pressed again, one message goes', async () => {
  await clearDrafts();
  await setSwitch(true);
  await poll('ses_twice', 'claude-code', projects[0]!);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  await pickTo('ses_twice');
  type('Only once, please.');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  let land = () => {};
  sendHeld = new Promise((done) => (land = done));
  posted = [];
  await click(box()!.querySelector<HTMLElement>('[data-compose-send]'));
  await click(row(seeded!.waiting));
  await until(() => pane() === null, 'the other thread');
  act(() => void (window.location.hash = `#thread=${id}`));
  await until(() => pane() !== null, 'the draft again');
  await until(() => box()?.querySelector('[data-compose-to="ses_twice"]:not([data-loading])') != null, 'the form again, with its agent');
  await wait(300);
  await click(box()!.querySelector<HTMLElement>('[data-compose-send]'));
  await wait(300);
  land();
  await until(() => (openRoute() ?? '').startsWith('msg_'), 'the started thread in its place');
  expect(posted.filter((p) => p.path === '/api/inbox/messages')).toHaveLength(1);
}, 60_000);

test.skipIf(!hasDom)('left with words the Inbox refuses: said, with Reopen, and the words are still there', async () => {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  draftAnswer = { status: 400, body: { error: 'That file is not in the Inbox any more.', code: 'upload_not_found' } };
  type('Kept in the window.');
  await click(row(seeded!.waiting));
  await until(() => (document.querySelector('[data-inbox-toast]')?.textContent ?? '').includes('Draft not saved'), 'said');
  const leaving = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  draftAnswer = null;
  await click([...document.querySelectorAll('button')].find((button) => button.textContent === 'Reopen')!);
  await until(() => openRoute() === id && !!box(), 'the draft again');
  expect(field().value).toBe('Kept in the window.');
  await click(row(seeded!.waiting));
  await until(async () => (await drafts()).some((draft) => draft.body === 'Kept in the window.'), 'saved once the Inbox takes it');
}, 60_000);

test.skipIf(!hasDom)('left with a file still uploading: the draft gets the file once it is in, and nothing before', async () => {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  let arrive = () => {};
  uploadHeld = new Promise((done) => (arrive = done));
  const input = box()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['The footer padding, measured.\n'], 'notes.txt', { type: 'text/plain' })] });
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
  await wait(100);
  await click(row(seeded!.waiting));
  await until(() => pane() === null, 'the other thread');
  await wait(300);
  expect(await drafts()).toEqual([]);
  arrive();
  await until(async () => (await drafts()).length === 1, 'the draft with its file');
  const kept = (await drafts())[0] as unknown as { id: string; files: { name: string }[] };
  expect([kept.id, kept.files.map((file) => file.name)]).toEqual([id, ['notes.txt']]);
}, 60_000);

test.skipIf(!hasDom)('a time picked for one new thread stays with it: the next one sends now', async () => {
  await clearDrafts();
  await setSwitch(true);
  await poll('ses_later', 'claude-code', projects[0]!);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const first = await newThread();
  await pickTo('ses_later');
  type('This one tomorrow.');
  const send = () => box()!.querySelector<HTMLElement>('[data-compose-send]')!;
  await act(async () => void send().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  const tomorrow = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.includes('Tomorrow')) ?? null;
  await until(() => tomorrow() !== null, 'the times');
  await click(tomorrow());
  const time = () => box()!.querySelector('[data-later-at]');
  await until(() => time() !== null, 'the time on Send');
  await click(row(seeded!.waiting));
  await until(async () => (await drafts()).length === 1 && pane() === null, 'kept');
  expect(await newThread()).not.toBe(first);
  expect(time()).toBeNull();
}, 60_000);

test.skipIf(!hasDom)('a draft sent or deleted in another window closes here', async () => {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const gone = async (id: string) => expect((await loopback(`/api/inbox/drafts/${id}/delete`, 'POST', '{}')).status).toBe(200);
  const first = await newThread();
  type('Sent over there.');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  await gone(first);
  await until(() => pane() === null, 'its pane closed', 400);
  expect(openRoute()).toBeNull();
  expect(await drafts()).toEqual([]);
}, 60_000);

test.skipIf(!hasDom)('split view: a new thread sent from the pane beside the one the person is in closes its own pane only', async () => {
  await clearDrafts();
  await setSwitch(true);
  const split = (on: boolean) => loopback('/api/inbox/settings', 'POST', JSON.stringify({ split_view: { on } }));
  expect((await split(true)).status).toBe(200);
  const id = inboxId('drf');
  const thread = follow(EMPTY_LAYOUT, seeded!.waiting);
  sessionStorage.setItem(LAYOUT_KEY, encodeLayout(openAt(thread, id, thread.active!, 'right'))!);
  try {
    await poll('ses_split', 'claude-code', projects[0]!);
    await renderApp();
    const places = () => [...host!.querySelectorAll<HTMLElement>('section.pierre-layout-pane')];
    await until(() => !!box() && places().length === 2, 'the thread and the new one beside it');
    expect(openRoute()).toBe(id);
    await pickTo('ses_split');
    type('Written beside a thread.');
    let land = () => {};
    sendHeld = new Promise((done) => (land = done));
    await click(box()!.querySelector<HTMLElement>('[data-compose-send]'));
    // Its row goes to the pane that has the thread; the new one keeps its pane (off the page here: no room is measured).
    await click(row(seeded!.waiting));
    await until(() => openRoute() === seeded!.waiting, 'the person in the thread');
    expect(sessionStorage.getItem(LAYOUT_KEY)).toContain(id);
    land();
    await until(() => sessionStorage.getItem(LAYOUT_KEY) === null, 'its pane closed');
    expect(openRoute()).toBe(seeded!.waiting);
    expect(await drafts()).toEqual([]);
  } finally {
    sessionStorage.removeItem(LAYOUT_KEY);
    await split(false);
  }
}, 60_000);

test.skipIf(!hasDom)('a draft another window changed meanwhile: leaving keeps both, neither written over', async () => {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
  const id = await newThread();
  type('Here.');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  const held = JSON.parse((await loopback('/api/inbox/drafts')).text) as { drafts: { id: string; updated_at: string }[] };
  const there = await loopback(`/api/inbox/drafts/${id}`, 'POST', JSON.stringify({ body: 'There.', to: null, project: null, files: [], base: held.drafts[0]!.updated_at }));
  expect(there.status).toBe(200);
  type('Here, and more.');
  await click(row(seeded!.waiting));
  await until(async () => (await drafts()).length === 2, 'both kept');
  expect((await drafts()).map((draft) => draft.body).sort()).toEqual(['Here, and more.', 'There.']);
}, 60_000);

test('only an ordinary New message goes beside the list', () => {
  const to = (session: string) => ({ draft: { to: { session } } }) as never;
  expect([{}, { session: 'ses_a' }, { body: 'words' }, to('ses_a')].map(goesBeside)).toEqual([true, true, true, true]);
  const kept = [{ review: {} }, { coordinator: true }, { pulls: {} }, { onSent: () => {} }, { draft: { coordinator: true } }, { draft: { card: { id: 'crd_1', title: 'A card' } } }, to(ASSISTANT_DRAFT_TO.session!)];
  expect(kept.map((request) => goesBeside(request as never))).toEqual(kept.map(() => false));
});
