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
const { PHONE_QUERY } = (hasDom ? await import('./phone') : {}) as typeof import('./phone');
const { adoptVoiceSettings } = (hasDom ? await import('./voice') : {}) as typeof import('./voice');
const { setThreadDragHitTestForTests } = (hasDom ? await import('./threadDrag') : {}) as typeof import('./threadDrag');
const { goesBeside } = await import('./compose/draftThreads');
const { openComposer } = await import('./compose/openComposer');
const { resetThreadTabForTests } = await import('./threadTab');
const { fetchSkillCatalog } = await import('@plannotator/ui/utils/skillCatalog');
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
let savedMatchMedia: typeof window.matchMedia;
let phone = false;
const phoneHeard = new Set<() => void>();
const setPhone = (on: boolean) => {
  phone = on;
  for (const heard of [...phoneHeard]) heard();
};
/** Answers a request in the server's place, or null: it goes on. */
let hook: ((path: string, method: string, body?: string) => Promise<Response | null>) | null = null;
const answers = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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
    const body = typeof init?.body === 'string' ? init.body : undefined;
    if (method === 'POST') posted.push({ path, body: body ? JSON.parse(body) : {} });
    const hooked = await hook?.(path, method, body);
    if (hooked) return hooked;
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
  // happy-dom cannot weigh the phone query's two halves: the test says whether the window is a phone.
  savedMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => {
    if (query !== PHONE_QUERY) return savedMatchMedia.call(window, query);
    return { media: query, matches: phone, addEventListener: (_: string, heard: () => void) => void phoneHeard.add(heard), removeEventListener: (_: string, heard: () => void) => void phoneHeard.delete(heard) } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
  uploadHeld = null;
  posted = [];
  sendAnswer = null;
  sendHeld = null;
  draftAnswer = null;
  hook = null;
  uploadFails = false;
  window.location.hash = '';
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  setPhone(false);
  window.matchMedia = savedMatchMedia;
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
let uploadFails = false;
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
      if (uploadFails) return void this.onerror?.();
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

// ── a form that was left goes only when nothing of it can be lost ──

const toast = () => document.querySelector('[data-inbox-toast]')?.textContent ?? '';
const reopen = () => click([...document.querySelectorAll('button')].find((button) => button.textContent === 'Reopen') ?? null);
const sendButton = () => box()!.querySelector<HTMLElement>('[data-compose-send]')!;
const sends = () => posted.filter((p) => p.path === '/api/inbox/messages');
const threadsNamed = async (subject: string) => {
  const model = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: { threads: { subject: string | null }[] }[] };
  return model.sections.flatMap((section) => section.threads).filter((thread) => thread.subject === subject).length;
};
/** The window, with "New threads as drafts" on and no drafts. */
async function start() {
  await clearDrafts();
  await setSwitch(true);
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list');
}
/** The person opens another thread over the draft. */
async function leave() {
  await click(row(seeded!.waiting));
  await until(() => pane() === null && openRoute() === seeded!.waiting, 'the other thread');
}
async function attach(name: string) {
  const input = box()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['The footer padding, measured.\n'], name, { type: 'text/plain' })] });
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
  await wait(100);
}
const showDrafts = async () => {
  await until(() => host!.querySelector('[data-view-switch-to="drafts"]') !== null, 'the Drafts view offered');
  await click(host!.querySelector<HTMLElement>('[data-view-switch-to="drafts"]'));
};
const leavingAsks = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

test.skipIf(!hasDom)('a Send whose answer is lost after leaving: the same Send goes again from Reopen, one thread', async () => {
  await poll('ses_lost', 'claude-code', projects[0]!);
  await start();
  await newThread();
  await pickTo('ses_lost');
  let land = () => {};
  const held = new Promise<void>((done) => (land = done));
  let lost = 0;
  hook = async (path, method, body) => {
    if (method !== 'POST' || path !== '/api/inbox/messages' || lost > 0) return null;
    lost += 1;
    await loopback(path, method, body);
    await held;
    throw new TypeError('Failed to fetch');
  };
  posted = [];
  // Sent at once: the thread name suggested for the words settles while the Send is on its way.
  type('Sent and never heard of');
  await click(sendButton());
  await wait(300);
  await leave();
  land();
  await until(() => /not sent/i.test(toast()), 'said');
  await wait(400);
  await reopen();
  await until(() => !!box(), 'the form again');
  expect(field().value).toBe('Sent and never heard of');
  expect(box()!.querySelector('[data-compose-to="ses_lost"]')).not.toBeNull();
  // Left and opened again once more, it is still that Send.
  await leave();
  await wait(400);
  await showDrafts();
  await click(host!.querySelector<HTMLElement>('.ib-lbody [data-draft-thread]'));
  await until(() => !!box(), 'the form a second time');
  await click(sendButton());
  await until(() => (openRoute() ?? '').startsWith('msg_'), 'the thread');
  expect(new Set(sends().map((sent) => sent.body.idempotency_key)).size).toBe(1);
  expect(await threadsNamed('Sent and never heard of')).toBe(1);
  // Sent, it is no draft any more.
  await until(async () => (await drafts()).length === 0, 'its draft gone');
}, 60_000);

test.skipIf(!hasDom)('a Send refused after leaving: Reopen shows the agent it was to start and why it did not', async () => {
  await start();
  let land = () => {};
  const held = new Promise<void>((done) => (land = done));
  hook = async (path, method, body) => {
    if (method === 'GET' && path.startsWith('/api/inbox/sessions')) {
      const model = JSON.parse((await loopback(path, method, body)).text) as Record<string, unknown>;
      return answers(200, { ...model, launch: { agents: [{ agent: 'claude-code', name: 'Claude Code', scratch_trusted: true, untrusted: {} }], projects: [], scratch: { root: join(dir!, 'scratch') } } });
    }
    if (method !== 'POST' || path !== '/api/inbox/messages') return null;
    await held;
    return answers(422, { error: 'Claude Code is not signed in on this computer.', code: 'agent_unavailable' });
  };
  await newThread();
  type('Start this one.');
  await until(() => box()!.querySelector('button[data-compose-to]:not([data-loading])') !== null, 'To loaded');
  await click(box()!.querySelector<HTMLElement>('button[data-compose-to]'));
  await until(() => box()!.querySelector('[role="option"][data-compose-start]') !== null, 'New Claude Code');
  await click(box()!.querySelector<HTMLElement>('[role="option"][data-compose-start]'));
  await wait(100);
  const chosen = box()!.querySelector('[data-compose-to]')!.getAttribute('data-compose-to');
  await click(sendButton());
  await leave();
  land();
  await until(() => toast().includes('Not sent. Claude Code is not signed in on this computer.'), 'said');
  await wait(400);
  await reopen();
  await until(() => !!box(), 'the form again');
  await wait(300);
  expect(box()!.querySelector('[data-compose-to]')!.getAttribute('data-compose-to')).toBe(chosen);
  expect(box()!.textContent).toContain('Claude Code is not signed in on this computer.');
}, 60_000);

test.skipIf(!hasDom)('left as the Inbox restarts: the words are saved once it takes this window again', async () => {
  await start();
  await newThread();
  let from = 0;
  let tries = 0;
  hook = async (path, method) => {
    if (method !== 'POST' || !/\/drafts\/drf_[^/]+$/.test(path)) return null;
    tries += 1;
    from ||= Date.now();
    if (tries === 1) throw new TypeError('Failed to fetch');
    return Date.now() - from < 2500 ? answers(409, { error: 'This page is from an earlier run of the Inbox. Reload it.', code: 'session_mismatch' }) : null;
  };
  type('Written over a restart.');
  await leave();
  await until(async () => (await drafts()).some((draft) => draft.body === 'Written over a restart.'), 'saved', 240);
  await until(() => !leavingAsks(), 'nothing left to lose');
}, 60_000);

test.skipIf(!hasDom)('words the Inbox does not take have a row under "New threads" that says so and opens them, the toast long gone', async () => {
  await start();
  draftAnswer = { status: 400, body: { error: 'Refused for a reason.', code: 'validation_error' } };
  const first = await newThread();
  type('First words.');
  await leave();
  await until(() => toast().includes('Draft not saved'), 'said');
  const second = await newThread();
  type('Second words.');
  await leave();
  await wait(300);
  await showDrafts();
  await until(() => row(first) !== null && row(second) !== null, 'both in the Drafts view');
  expect(row(first)!.textContent).toContain('First words');
  for (const id of [first, second]) expect(row(id)!.textContent).toContain('Not saved. Refused for a reason.');
  // The Drafts page shows the same.
  act(() => void (window.location.hash = '#drafts'));
  await until(() => document.querySelector(`[data-draft-id="${first}"]`) !== null, 'its row on the Drafts page');
  expect(document.querySelector(`[data-draft-id="${first}"]`)!.textContent).toContain('Not saved');
  draftAnswer = null;
  await click(document.querySelector<HTMLElement>(`[data-draft-id="${first}"] .ib-draft-open`));
  await until(() => openRoute() === first && !!box(), 'the form again');
  expect(field().value).toBe('First words.');
  // Open, it is a form like any other; left once more, it is saved and goes.
  await leave();
  await until(async () => (await drafts()).some((draft) => draft.id === first && draft.body === 'First words.'), 'saved');
}, 60_000);

test.skipIf(!hasDom)('a file that fails to upload after leaving is said, and the form still names it', async () => {
  await start();
  const id = await newThread();
  type('See the attached log.');
  let arrive = () => {};
  uploadHeld = new Promise((done) => (arrive = done));
  uploadFails = true;
  await attach('server.log');
  await leave();
  arrive();
  await until(() => toast().includes('server.log'), 'said');
  await until(async () => (await drafts()).some((draft) => draft.body === 'See the attached log.'), 'its words saved all the same');
  await showDrafts();
  expect(row(id)!.textContent).toContain('server.log');
  await click(row(id));
  await until(() => !!box(), 'the form again');
  expect(box()!.textContent).toContain('server.log');
}, 60_000);

test.skipIf(!hasDom).each(['the setting turned off', 'the window narrowed to a phone'])('%s while a Send is on its way: its row opens that Send, never a second one in the dialog', async (how) => {
  await poll('ses_off', 'claude-code', projects[0]!);
  await start();
  const id = await newThread();
  await pickTo('ses_off');
  type('Switched off meanwhile');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  let land = () => {};
  sendHeld = new Promise((done) => (land = done));
  posted = [];
  await click(sendButton());
  await leave();
  if (how.includes('phone')) act(() => setPhone(true));
  else await setSwitch(false);
  act(() => void (window.location.hash = '#settings'));
  await wait(600);
  act(() => void (window.location.hash = '#drafts'));
  await until(() => document.querySelector(`[data-draft-id="${id}"]`) !== null, 'its row');
  await click(document.querySelector<HTMLElement>(`[data-draft-id="${id}"] .ib-draft-open`));
  await wait(400);
  expect(dialog()).toBeNull();
  expect(openRoute()).toBe(id);
  land();
  await until(() => (openRoute() ?? '').startsWith('msg_'), 'the thread in its place');
  expect(sends()).toHaveLength(1);
}, 60_000);

test.skipIf(!hasDom)('changed in another window, and the answer to the second draft lost: both are there, nothing is said unsaved', async () => {
  await start();
  const id = await newThread();
  type('Here.');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  const held = JSON.parse((await loopback('/api/inbox/drafts')).text) as { drafts: { updated_at: string }[] };
  await loopback(`/api/inbox/drafts/${id}`, 'POST', JSON.stringify({ body: 'There.', to: null, project: null, files: [], base: held.drafts[0]!.updated_at }));
  let lost = 0;
  hook = async (path, method, body) => {
    if (method !== 'POST' || !/\/drafts\/drf_[^/]+$/.test(path) || path.includes(id) || lost > 0) return null;
    lost += 1;
    await loopback(path, method, body);
    throw new TypeError('Failed to fetch');
  };
  type('Here, and more.');
  await leave();
  await until(() => lost === 1, 'the second draft on its way');
  await wait(6000);
  expect(toast()).not.toContain('Draft not saved');
  expect(leavingAsks()).toBe(false);
  expect((await drafts()).map((draft) => draft.body).sort()).toEqual(['Here, and more.', 'There.']);
}, 60_000);

test.skipIf(!hasDom)('a draft deleted on the Drafts page while its file still uploads does not come back', async () => {
  await start();
  const id = await newThread();
  type('Delete me.');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  let arrive = () => {};
  uploadHeld = new Promise((done) => (arrive = done));
  await attach('big.txt');
  act(() => void (window.location.hash = '#drafts'));
  await until(() => document.querySelector(`[data-draft-id="${id}"]`) !== null, 'its row');
  await click(document.querySelector<HTMLElement>(`[data-draft-id="${id}"] [data-draft-delete]`));
  await until(async () => (await drafts()).length === 0, 'deleted');
  arrive();
  await wait(4000);
  expect(await drafts()).toEqual([]);
  expect(document.querySelector(`[data-draft-id="${id}"]`)).toBeNull();
}, 60_000);

test.skipIf(!hasDom)('left while dictating: the microphone stops, and the words said reach the draft', async () => {
  let ticks = 0;
  let stopped = 0;
  class Context {
    sampleRate = 24_000;
    destination = {};
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect: () => {} });
    createAnalyser = () => ({ fftSize: 1024, connect: () => {}, getFloatTimeDomainData: (level: Float32Array) => ((ticks += 1), level.fill(ticks % 6 < 3 ? 0.2 : 0.0002)) });
  }
  class Worklet {
    port: { onmessage: ((event: { data: unknown }) => void) | null; postMessage: () => void } = {
      onmessage: null,
      postMessage: () => (this.port.onmessage?.({ data: new Float32Array(240) }), this.port.onmessage?.({ data: 'flushed' })),
    };
    connect() {}
  }
  const before = ([[globalThis, 'AudioContext'], [globalThis, 'AudioWorkletNode'], [window, 'isSecureContext'], [navigator, 'mediaDevices'], [navigator, 'permissions']] as const).map(([on, name]) => [on, name, Object.getOwnPropertyDescriptor(on, name)] as const);
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: Context });
  Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: Worklet });
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  const track = { stop: () => (stopped += 1), addEventListener: () => {} };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } });
  let written = () => {};
  const held = new Promise<void>((done) => (written = done));
  let asked = 0;
  hook = async (path) => {
    if (path.includes('/voice/status')) return answers(200, { state: 'ready', plan: null });
    if (!path.includes('/voice/transcribe')) return null;
    asked += 1;
    await held;
    return answers(200, { text: 'and call the bank' });
  };
  await start();
  act(() => adoptVoiceSettings({ on: true, phones_only: false, engine: 'codex', key: { source: null, last4: null }, computer: null, intro_due: false } as never));
  try {
    await newThread();
    type('Buy milk');
    await until(() => box()!.querySelector('[data-voice-mic]') !== null, 'the mic');
    for (const kind of ['pointerdown', 'pointerup']) act(() => void box()!.querySelector('[data-voice-mic]')!.dispatchEvent(new window.PointerEvent(kind, { bubbles: true, button: 0 } as PointerEventInit)));
    await until(() => box()!.querySelector('[data-voice-line="tap"]') !== null, 'listening');
    const from = ticks;
    await until(() => ticks - from >= 14, 'heard');
    await leave();
    await until(() => stopped > 0 && asked > 0, 'the microphone off, the words on their way');
    // Escape is the other thread's now.
    await escape(document.body);
    await until(() => openRoute() === null, 'the other thread closed');
    written();
    await until(async () => (await drafts()).some((draft) => draft.body === 'Buy milk and call the bank'), 'the dictated words in the draft');
  } finally {
    for (const [on, name, was] of before) {
      if (was) Object.defineProperty(on, name, was);
      else delete (on as unknown as Record<string, unknown>)[name];
    }
    act(() => adoptVoiceSettings({ on: false, phones_only: false, engine: 'codex', key: { source: null, last4: null }, computer: null, intro_due: false } as never));
  }
}, 60_000);

test.skipIf(!hasDom)('too long for a draft is said in words a person can use', async () => {
  await start();
  await newThread();
  type('x'.repeat(1_000_001));
  await leave();
  await until(() => toast().includes('Draft not saved'), 'said', 200);
  expect(toast()).toContain('Too long to save as a draft');
}, 60_000);

/** The draft that another window (a phone, say) sends: the Inbox starts the thread and the draft is gone. */
async function sentElsewhere(id: string, session: string, body: string) {
  const sent = await loopback('/api/inbox/messages', 'POST', JSON.stringify({ to: { host: 'claude-code', session }, body, uploads: [], draft_id: id, idempotency_key: crypto.randomUUID() }));
  expect([sent.status, (await drafts()).length]).toEqual([200, 0]);
}

test.skipIf(!hasDom).each(['left', 'open'])('refused by the Inbox, then sent from another window: a form %s here goes, so no second Send of it is offered', async (where) => {
  await poll('ses_refused', 'claude-code', projects[0]!);
  await start();
  const id = await newThread();
  await pickTo('ses_refused');
  type('Goes from the other window.');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  sendAnswer = { status: 422, body: { error: 'That agent takes no messages.', code: 'validation_error' } };
  await click(sendButton());
  await until(() => (box()!.textContent ?? '').includes('That agent takes no messages.'), 'the refusal in the box');
  sendAnswer = null;
  if (where === 'left') {
    await leave();
    await showDrafts();
    await until(() => row(id)?.textContent?.includes('That agent takes no messages.') === true, 'its row');
  }
  await sentElsewhere(id, 'ses_refused', 'Goes from the other window.');
  await until(() => row(id) === null && pane() === null, 'nothing of it left here', 400);
}, 60_000);

test.skipIf(!hasDom)('a Send whose answer is lost took its draft along: its row stays, and sent again it is that same message', async () => {
  await poll('ses_unheard', 'claude-code', projects[0]!);
  await start();
  const id = await newThread();
  await pickTo('ses_unheard');
  type('Taken along with its draft');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  let lost = 0;
  hook = async (path, method, body) => {
    if (method !== 'POST' || path !== '/api/inbox/messages' || lost > 0) return null;
    lost += 1;
    await loopback(path, method, body);
    throw new TypeError('Failed to fetch');
  };
  posted = [];
  await click(sendButton());
  await until(() => (box()!.textContent ?? '').includes('Send again to retry.'), 'no answer');
  await leave();
  await showDrafts();
  // Longer than the drafts list takes to be read again.
  await wait(11_000);
  expect(row(id)?.textContent).toContain('The message was not sent.');
  await click(row(id));
  await until(() => !!box(), 'the form again');
  await click(sendButton());
  await until(() => (openRoute() ?? '').startsWith('msg_') && openRoute() !== seeded!.waiting, 'the thread');
  expect(new Set(sends().map((sent) => sent.body.idempotency_key)).size).toBe(1);
  expect(await threadsNamed('Taken along with its draft')).toBe(1);
}, 60_000);

test.skipIf(!hasDom).each(['arrived', 'did not arrive'])('no answer to a Send that %s, then the page is reloaded: one thread, whether its draft is still there to send or not', async (how) => {
  const session = how === 'arrived' ? 'ses_came' : 'ses_went';
  const words = `Reloaded after it ${how}`;
  await poll(session, 'claude-code', projects[0]!);
  await start();
  const id = await newThread();
  await pickTo(session);
  type(words);
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  let lost = 0;
  hook = async (path, method, body) => {
    if (method !== 'POST' || path !== '/api/inbox/messages' || lost > 0) return null;
    lost += 1;
    if (how === 'arrived') await loopback(path, method, body);
    throw new TypeError('Failed to fetch');
  };
  posted = [];
  await click(sendButton());
  await until(() => (box()!.textContent ?? '').includes('Send again to retry.'), 'no answer');
  // The words are kept after the lost answer, with the key they went under.
  await wait(1500);
  act(() => root!.unmount());
  host!.remove();
  await renderApp();
  await until(() => row(seeded!.waiting) !== null, 'the list again');
  if (how === 'arrived') {
    expect(await drafts()).toEqual([]);
  } else {
    await showDrafts();
    await click(row(id));
    await until(() => sendButton()?.getAttribute('aria-disabled') !== 'true' && !!box(), 'the draft again');
    await click(sendButton());
    await until(() => (openRoute() ?? '').startsWith('msg_') && openRoute() !== seeded!.waiting, 'the thread');
    await until(async () => row(id) === null && (await drafts()).length === 0, 'its row gone');
    expect(new Set(sends().map((sent) => sent.body.idempotency_key)).size).toBe(1);
  }
  expect(await threadsNamed(words)).toBe(1);
}, 60_000);

test.skipIf(!hasDom)('Back to where a new thread was written shows the thread it became, also when its Send landed after the person left', async () => {
  await poll('ses_back', 'claude-code', projects[0]!);
  await start();
  const id = await newThread();
  await pickTo('ses_back');
  type('Look back at this one.');
  let land = () => {};
  sendHeld = new Promise((done) => (land = done));
  await click(sendButton());
  await leave();
  land();
  await until(() => (document.body.textContent ?? '').includes('Sent to'), 'said as sent');
  act(() => void (window.location.hash = `#thread=${id}`));
  await until(() => (openRoute() ?? '').startsWith('msg_') && openRoute() !== seeded!.waiting, 'the started thread in its place');
  await until(() => (host!.querySelector('section.ib-pane')?.textContent ?? '').includes('Look back at this one.'), 'its message');
  expect(pane()).toBeNull();
}, 60_000);

test.skipIf(!hasDom)("in a thread's own tab New message is the dialog with its words, and no other tab opens", async () => {
  await clearDrafts();
  await setSwitch(true);
  const go = (url: string) => (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(url);
  const at = window.location.href;
  const open = window.open;
  const opened: string[] = [];
  window.open = ((url: string) => (opened.push(url), { focus() {}, location: { href: '' } })) as unknown as typeof window.open;
  go(`http://localhost:4321/?thread-tab=${seeded!.waiting}#thread=${seeded!.waiting}`);
  resetThreadTabForTests();
  try {
    await renderApp(`#thread=${seeded!.waiting}`);
    act(() => openComposer({ body: 'Animate the harbor icon' }));
    await until(() => dialog()?.querySelector('[data-compose-text] textarea') != null, 'the dialog in this tab');
    expect(dialog()!.querySelector<HTMLTextAreaElement>('[data-compose-text] textarea')!.value).toBe('Animate the harbor icon');
    expect(opened).toEqual([]);
    expect(openRoute()).toBe(seeded!.waiting);
  } finally {
    window.open = open;
    go(at);
    resetThreadTabForTests();
  }
}, 60_000);

test.skipIf(!hasDom)("a thread keeps its project's skills while a new thread's form is held, and that form's Send never takes them", async () => {
  await poll('ses_skills', 'claude-code', projects[0]!);
  await start();
  let save: Promise<void> | null = null;
  hook = async (path, method, body) => {
    if (path.includes('/skills?thread=')) return answers(200, { skills: [], project_skills: [{ name: 'harbor-deploy', root: 'universal', dir: '/work/harbor/.agents/skills/harbor-deploy' }] });
    if (path.split('?')[0] === '/api/inbox/skills') return answers(200, { skills: [] });
    if (!save || method !== 'POST' || !/\/drafts\/drf_[^/]+$/.test(path)) return null;
    await save;
    return loopback(path, method, body).then((answer) => answers(answer.status, JSON.parse(answer.text)));
  };
  const skills = async () => (await fetchSkillCatalog()).map((skill) => skill.name);
  // Sent while a save of it is still on its way, and left at once: the thread opened over it lends it no skill.
  await newThread();
  await pickTo('ses_skills');
  let saved = () => {};
  save = new Promise((done) => (saved = done));
  type('Run $harbor-deploy there');
  await wait(1000);
  posted = [];
  await click(sendButton());
  await leave();
  await until(async () => (await skills()).includes('harbor-deploy'), "the thread's own project skills");
  saved();
  save = null;
  await until(() => sends().length === 1, 'sent');
  expect(sends()[0]!.body.body).toBe('Run $harbor-deploy there');

  draftAnswer = { status: 400, body: { error: 'Refused for a reason.', code: 'validation_error' } };
  await newThread();
  type('Held here.');
  await until(async () => !(await skills()).includes('harbor-deploy'), 'no thread open, no project skills');
  await leave();
  await until(() => toast().includes('Draft not saved'), 'held');
  await until(async () => (await skills()).includes('harbor-deploy'), 'its project skills beside the held form');
}, 60_000);

// ── threads dragged from the list into the words ──

/** The list's row carried over `target` (a real press on the row; happy-dom lays nothing out, so the test says what is under it). */
async function carry(id: string, target: () => Element) {
  const at = (x: number, y: number, buttons = 1) => ({ clientX: x, clientY: y, button: 0, buttons, pointerType: 'mouse', pointerId: 1, bubbles: true });
  setThreadDragHitTestForTests(target);
  await act(async () => void row(id)!.dispatchEvent(new PointerEvent('pointerdown', at(5, 5))));
  await act(async () => void window.dispatchEvent(new PointerEvent('pointermove', at(40, 40))));
  await act(async () => void window.dispatchEvent(new PointerEvent('pointermove', at(60, 60))));
  return async () => {
    await act(async () => void window.dispatchEvent(new PointerEvent('pointerup', at(60, 60, 0))));
    setThreadDragHitTestForTests(null);
    await wait(60);
  };
}
const dragSaid = () => document.querySelector('[data-thread-drag-live]')?.textContent ?? '';
const mentioned = () => [...box()!.querySelectorAll('[data-skill-ref-token^="ib-mention"]')].map((el) => el.textContent);

test.skipIf(!hasDom)('a row dropped anywhere on the new thread\'s box is mentioned once, stays through leaving, and its Send names the thread', async () => {
  await start();
  const id = await newThread();
  type('Do this after');
  const drop = await carry(seeded!.waiting, () => box()!.querySelector('[data-compose-to]')!);
  // The whole box takes it, To's row too, and says what a drop does.
  expect(box()!.getAttribute('data-thread-drop')).toBe('over');
  expect(box()!.querySelector(':scope > .ib-tdrop')?.textContent).toContain('Drop to mention this thread');
  await drop();
  expect(box()!.hasAttribute('data-thread-drop')).toBe(false);
  const title = mentioned()[0]!;
  expect(field().value).toBe(`Do this after ${title} `);
  expect(openRoute()).toBe(id);
  await (await carry(seeded!.waiting, field))();
  expect(field().value).toBe(`Do this after ${title} `);
  expect(dragSaid()).toBe('Already mentioned in your message.');

  await leave();
  await until(async () => (await drafts()).length === 1, 'the draft kept');
  await showDrafts();
  await click(row(id));
  await until(() => !!box(), 'the draft again');
  expect(mentioned()).toEqual([title]);
  await poll('ses_dragged', 'claude-code', projects[0]!);
  await pickTo('ses_dragged');
  posted = [];
  await click(sendButton());
  await until(() => (openRoute() ?? '').startsWith('msg_') && openRoute() !== seeded!.waiting, 'the started thread');
  expect(String(sends()[0]!.body.body)).toContain(seeded!.waiting);
}, 60_000);

test.skipIf(!hasDom)('a draft thread the Inbox did not take keeps its mentions through Delete and Undo', async () => {
  await start();
  const id = await newThread();
  type('Do this after');
  await until(async () => (await drafts()).length === 1, 'the pause saves it');
  draftAnswer = { status: 400, body: { error: 'Refused for a reason.', code: 'validation_error' } };
  await (await carry(seeded!.waiting, field))();
  await leave();
  await until(() => toast().includes('Draft not saved'), 'said');
  act(() => void (window.location.hash = '#drafts'));
  await until(() => document.querySelector(`[data-draft-id="${id}"]`)?.textContent?.includes('Not saved') === true, 'its row');
  draftAnswer = null;
  await click(document.querySelector<HTMLElement>(`[data-draft-id="${id}"] [data-draft-delete]`));
  await until(async () => (await drafts()).length === 0, 'deleted');
  await click(document.querySelector<HTMLElement>('[data-toast-undo]'));
  await until(async () => (await drafts()).length === 1, 'back');
  expect((JSON.parse((await loopback('/api/inbox/drafts')).text) as { drafts: { mentions?: { thread_id: string }[] }[] }).drafts[0]!.mentions?.map((m) => m.thread_id)).toEqual([seeded!.waiting]);
}, 60_000);

test.skipIf(!hasDom)('what a toast says of a draft goes with it: "Draft saved" as a new thread opens, "Draft not saved" as its own form is back', async () => {
  await start();
  await newThread();
  type('Kept for later.');
  await escape(field());
  await until(() => toast().includes('Draft saved'), 'said');
  await newThread();
  await until(() => !toast().includes('Draft saved'), 'nothing left to reopen');

  draftAnswer = { status: 400, body: { error: 'Refused for a reason.', code: 'validation_error' } };
  const id = await newThread();
  type('Not taken.');
  await leave();
  await until(() => toast().includes('Draft not saved'), 'said');
  await showDrafts();
  draftAnswer = null;
  await click(row(id));
  await until(() => !!box(), 'the form again');
  await until(() => !toast().includes('Draft not saved'), 'the form says it now');
}, 60_000);
