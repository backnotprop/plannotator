/**
 * Opening a thread whose read fails or hangs. Context: the owner (0.28.25)
 * saw the right side stay empty for 5-10 s after opening a thread link; why
 * his read failed is not known. Measured in a sandbox Inbox: a thread of that
 * shape opens in about 0.5 s cold, but ONE failed read of
 * `GET /api/inbox/threads/:id` (a dropped connection, a 5xx) left the right
 * side blank, with no word and no retry, until some agent wrote anywhere in
 * the Inbox (the event stream re-reads the open thread), and a read with no
 * answer waited for good.
 *
 * What is proved, over the whole window (InboxApp) and a REAL Inbox in a temp
 * data dir (its own process, tests/helpers/inbox-dom-server.ts): with the
 * first read failing as a dropped connection and as a 500, and NO store line
 * written meanwhile (the event stream is a stand-in nobody pokes), the thread
 * is on screen within the first retry and its look is recorded; a read with
 * no answer fails after THREAD_READ_TIMEOUT_MS and is read again; while the
 * read is failing the thread's place says so and offers Try again, which
 * reads at once and, holding focus, hands it to the thread's subject; opening
 * another thread or closing stops the retries; a thread the server does not
 * have (404) says so with Close and is not read again. And once the thread is
 * on screen, a record's re-read that fails (it used to leave the agent's new
 * message off screen until another record came) is read again on the same
 * waits until it lands, then stops; closing stops it.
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
import { PHONE_QUERY } from './phone';
import { failedReadLine } from './components/ThreadWait';
import { expectFocusOn } from '../../tests/helpers/focus';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';

const hasDom = typeof document !== 'undefined';
const { InboxApp, THREAD_READ_RETRY_MS, THREAD_READ_TIMEOUT_MS } = (hasDom ? await import('./App') : {}) as typeof import('./App');

type World = { project: string; waiting: string; stopped: string };
let child: ReturnType<typeof Bun.spawn> | null = null;
let childOut: ReadableStreamDefaultReader<Uint8Array> | null = null;
let port = 0;
let worlds: World[] = [];
let world: World = { project: '', waiting: '', stopped: '' };
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** The Inbox's health fails too: the Inbox is gone, not busy. */
let healthDown = false;
/** A Send's answer waits for this (a slow Inbox). */
let holdReply: Promise<void> | null = null;
let replyBodies: string[] = [];
let savedEventSource: unknown;
let savedMatchMedia: typeof window.matchMedia;
/** How each read of the thread fails, first to last; past the list it is answered by the server. */
let failures: ('reset' | 500 | 'hang')[] = [];
/** Every read of `GET /api/inbox/threads/<id>` the window made. */
let threadReads: string[] = [];
/** When each of them was made (performance.now()). */
let readAt: number[] = [];
/**
 * While set, a read past `failures` (one the server would answer) waits here first. The window draws the thread's
 * place only once its first list read has landed, and the first retry comes 250 ms after the failure: on a slow
 * runner the retry used to land before the list, so the failed line was never on screen and the test waited for it
 * until its timeout. A test that must see the line holds the retry's answer until it has.
 */
let hold: Promise<void> | null = null;
let posted: string[] = [];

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

async function readLine(): Promise<string> {
  let line = '';
  while (!line.includes('\n')) {
    const { value, done } = await childOut!.read();
    if (done) throw new Error('the Inbox stopped');
    line += new TextDecoder().decode(value);
  }
  return line.trim();
}

/** An agent writes in the store (the window does not hear it until the stream is poked). */
async function agentSends(body: string, reply_to: string): Promise<string> {
  (child!.stdin as import('bun').FileSink).write(`${JSON.stringify({ send: { project: world.project, session: 'ses_late', body, reply_to } })}\n`);
  (child!.stdin as import('bun').FileSink).flush();
  return (JSON.parse(await readLine()) as { sent: string }).sent;
}

/** The stand-in stream's `record` frame, as a store line would send it. */
let pokeStream: (() => void) | null = null;

const TESTS = 11;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-thread-retry-dom-')));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS)], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  childOut = (child.stdout as ReadableStream<Uint8Array>).getReader();
  const started = JSON.parse(await readLine()) as { port: number; worlds: World[] };
  port = started.port;
  worlds = started.worlds;
});

afterAll(async () => {
  if (!hasDom) return;
  childOut?.releaseLock();
  child?.kill();
  await child?.exited;
  child = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

beforeEach(() => {
  if (!hasDom) return;
  world = worlds.shift()!;
  failures = [];
  threadReads = [];
  readAt = [];
  hold = null;
  healthDown = false;
  holdReply = null;
  replyBodies = [];
  posted = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const pathname = path.split('?')[0]!;
    const method = init?.method ?? 'GET';
    if (method === 'POST') posted.push(path);
    if (healthDown && pathname === '/api/inbox/health') throw new TypeError('Failed to fetch');
    if (method === 'POST' && pathname.endsWith('/reply')) {
      replyBodies.push(String(init?.body ?? ''));
      if (holdReply) {
        const answer = await loopback(path, method, init?.body ? String(init.body) : undefined);
        await holdReply;
        return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
      }
    }
    if (method === 'GET' && /^\/api\/inbox\/threads\/msg_[A-Z0-9]+$/.test(pathname)) {
      threadReads.push(pathname);
      readAt.push(performance.now());
      const failure = failures.shift();
      if (failure === 'reset') throw new TypeError('Failed to fetch');
      // No answer: only the window's own timeout (its AbortSignal) ends it.
      if (failure === 'hang')
        return await new Promise<Response>((_, fail) => {
          const signal = init?.signal;
          if (!signal) return;
          signal.addEventListener('abort', () => fail(new DOMException('The operation was aborted.', 'AbortError')));
        });
      if (failure === 500) return new Response(JSON.stringify({ error: 'Internal error.' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      if (hold) await hold;
    }
    const answer = await loopback(path, method, init?.body ? String(init.body) : undefined);
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  // The event stream is a stand-in that fires only when a test pokes it: no store line re-reads the open thread here.
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
      if (type === 'record') pokeStream = () => listener({ data: '' } as MessageEvent<string>);
    }
    close() {}
  };
  savedMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === PHONE_QUERY ? false : false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  window.location.hash = '';
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  pokeStream = null;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
  window.matchMedia = savedMatchMedia;
});

async function wait(ms: number) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

/** A test's own budget: past every `until` in it, so a wait that fails says what it waited for (and what was on screen). */
const TEST_MS = 20_000;

/**
 * Waits by the clock, not by a count of 25 ms steps (a step takes longer on a busy runner). Every test's timeout is
 * past its waits: a test that Bun times out has its child processes killed, the file's Inbox among them, and every
 * test after it then fails too.
 */
async function until(check: () => boolean, what: string, ms = 5000) {
  const deadline = performance.now() + ms;
  for (;;) {
    if (check()) return;
    if (performance.now() >= deadline) break;
    await wait(25);
  }
  const place = host ? (waiting(host)?.getAttribute('data-thread-wait') ?? (host.querySelector('section.ib-pane[data-thread-id]') ? 'a thread' : 'nothing')) : 'no window';
  throw new Error(`timed out waiting for ${what} (${threadReads.length} thread reads; the thread's place shows: ${place})`);
}

/** Open the window straight on a thread link, as a click on `…/#thread=<id>` does. */
function renderAt(hash: string): HTMLElement {
  window.location.hash = hash;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  return host;
}

const pane = (el: HTMLElement, id: string) => el.querySelector(`section.ib-pane[data-thread-id="${id}"]`);
const waiting = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-thread-wait]');
const replyButton = (el: HTMLElement) => [...el.querySelectorAll('button')].find((b) => b.textContent?.replace(/\s+/g, ' ').trim() === 'Reply');
async function openReplyBox(el: HTMLElement): Promise<HTMLTextAreaElement> {
  const box = () => el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea');
  await until(() => box() !== null || replyButton(el) !== undefined, 'the Reply button');
  if (!box()) act(() => replyButton(el)!.click());
  await until(() => box() !== null, 'the reply box');
  return box()!;
}

test("the failed line says a server's reason as its own sentence and never repeats its try again", () => {
  expect(failedReadLine('The Inbox did not answer. Try again in a moment.')).toBe("The Inbox isn't answering. Trying again…");
  expect(failedReadLine('MacBook did not answer in time. Try again.')).toBe("Couldn't load this thread. MacBook did not answer in time. Trying again…");
  expect(failedReadLine('MacBook cannot be reached now. Nothing was done there: try again once it is back, or use another computer.')).toBe("Couldn't load this thread. MacBook cannot be reached now. Trying again…");
  expect(failedReadLine('It could not be started again; try again in a moment.')).toBe("Couldn't load this thread. Trying again…");
});

for (const kind of ['reset', 500] as const) {
  test(`a first read that fails (${kind === 'reset' ? 'a dropped connection, the Inbox gone' : 'a 500'}) is read again by itself, with no event-stream re-read`, async () => {
    if (!hasDom) return;
    failures = [kind];
    healthDown = kind === 'reset';
    // The retry's read is answered only once the failed line was seen (see `hold`).
    let answer!: () => void;
    hold = new Promise<void>((done) => (answer = done));
    const el = renderAt(`#thread=${world.waiting}`);
    // While the read is failing, the thread's place says so (it used to be blank).
    await until(() => waiting(el)?.getAttribute('data-thread-wait') === 'failed', 'the failed line');
    expect(waiting(el)!.querySelector('[data-thread-wait-said]')!.textContent).toBe(kind === 'reset' ? "The Inbox isn't answering. Trying again…" : "Couldn't load this thread. Internal error. Trying again…");
    expect(el.querySelector('[data-thread-wait-retry]')!.textContent).toBe('Try again');
    // Read again by itself, after the first wait and no later: no store line, no event, no click.
    await until(() => threadReads.length === 2, 'the retry', 3000);
    expect(readAt[1]! - readAt[0]!).toBeGreaterThanOrEqual(THREAD_READ_RETRY_MS[0] - 20);
    expect(readAt[1]! - readAt[0]!).toBeLessThan(THREAD_READ_RETRY_MS[0] + 2500);
    // Still the failed line while that read is out; answered, the thread takes its place.
    expect(waiting(el)?.getAttribute('data-thread-wait')).toBe('failed');
    healthDown = false;
    answer();
    await until(() => pane(el, world.waiting) !== null, 'the thread', 3000);
    expect(threadReads.length).toBe(2);
    expect(waiting(el)).toBeNull();
    // Its look is recorded, as for a read that lands at once.
    await until(() => posted.some((p) => p === `/api/inbox/threads/${world.waiting}/seen`), 'the look');
  }, TEST_MS);
}

test('Try again reads at once; a read that keeps failing keeps being tried', async () => {
  if (!hasDom) return;
  failures = [500, 500, 500, 500, 500, 500];
  const el = renderAt(`#thread=${world.stopped}`);
  await until(() => waiting(el)?.getAttribute('data-thread-wait') === 'failed', 'the failed line');
  // The first retry fails too (THREAD_READ_RETRY_MS[0]), then the window waits longer.
  await until(() => threadReads.length === 2, 'the first retry', 2000);
  await wait(200);
  expect(threadReads.length).toBe(2);
  // Try again: one read now, not after the wait.
  failures = [];
  const retry = el.querySelector<HTMLButtonElement>('[data-thread-wait-retry]')!;
  act(() => {
    retry.focus();
    retry.click();
  });
  await until(() => pane(el, world.stopped) !== null, 'the thread after Try again', 1500);
  expect(threadReads.length).toBe(3);
  // Focus was on Try again: it goes to the thread's subject, not to the page.
  expectFocusOn(pane(el, world.stopped)!.querySelector('.ib-subject'), "the thread's subject");
}, TEST_MS);

test('a read with no answer fails after THREAD_READ_TIMEOUT_MS and is read again', async () => {
  if (!hasDom) return;
  failures = ['hang'];
  const opened = performance.now();
  const el = renderAt(`#thread=${world.waiting}`);
  await until(() => waiting(el)?.getAttribute('data-thread-wait') === 'loading', 'the opening line');
  expect(waiting(el)!.getAttribute('aria-busy')).toBe('true');
  await until(() => pane(el, world.waiting) !== null, 'the thread after the timeout', THREAD_READ_TIMEOUT_MS + 3000);
  const took = performance.now() - opened;
  expect(took).toBeGreaterThanOrEqual(THREAD_READ_TIMEOUT_MS);
  expect(took).toBeLessThan(THREAD_READ_TIMEOUT_MS + THREAD_READ_RETRY_MS[0] + 2500);
  expect(threadReads.length).toBe(2);
}, THREAD_READ_TIMEOUT_MS + TEST_MS);

for (const kind of ['reset', 'hang'] as const) {
  test(`a busy Inbox (${kind === 'reset' ? 'a dropped read' : 'no answer in time'}, its health answering): the opening line stays, no failure, no Try again, until the thread lands`, async () => {
    if (!hasDom) return;
    failures = kind === 'hang' ? [kind] : [kind, kind];
    const el = renderAt(`#thread=${world.waiting}`);
    const seen = new Set<string | null>();
    const deadline = performance.now() + (kind === 'hang' ? THREAD_READ_TIMEOUT_MS + 4000 : 4000);
    while (pane(el, world.waiting) === null && performance.now() < deadline) {
      seen.add(waiting(el)?.getAttribute('data-thread-wait') ?? null);
      expect(el.querySelector('[data-thread-wait-retry]')).toBeNull();
      await wait(50);
    }
    expect(pane(el, world.waiting)).not.toBeNull();
    expect(seen.has('failed')).toBe(false);
    expect(seen.has('loading')).toBe(true);
    expect(threadReads.length).toBe(kind === 'hang' ? 2 : 3);
  }, THREAD_READ_TIMEOUT_MS + TEST_MS);
}

test('a reply in progress (typed words, an attached file, a comment on the message) survives re-reads that fail (busy, then gone) and the recovery; nothing sent', async () => {
  if (!hasDom) return;
  const draftUrl = `/api/inbox/threads/${world.waiting}/draft`;
  const commentsUrl = `/api/inbox/threads/${world.waiting}/attachments`;
  const file = (JSON.parse((await loopback('/api/inbox/uploads?name=canary-notes.txt', 'POST', 'canary at 50%, errors flat')).text) as { upload: { upload_id: string } }).upload;
  expect((await loopback(draftUrl, 'POST', JSON.stringify({ body: 'Draft.', base: null, files_add: [{ upload_id: file.upload_id }], files_remove: [], files_place: [] }))).status).toBe(200);
  const comment = { id: `ann-busy-${Date.now()}`, blockId: 'block-0', startOffset: 0, endOffset: 4, type: 'COMMENT', text: 'Check the canary first.', originalText: 'Wait', createdA: 1 };
  expect((await loopback(`/api/inbox/messages/${world.waiting}/annotations`, 'POST', JSON.stringify({ annotation: comment }))).status).toBe(200);
  const kept = async () => ({
    files: ((JSON.parse((await loopback(draftUrl)).text) as { draft: { files?: { upload_id: string }[] } | null }).draft?.files ?? []).map((f) => f.upload_id),
    comments: (JSON.parse((await loopback(commentsUrl)).text) as { annotations: { id: string }[] }).annotations.map((a) => a.id),
  });
  const el = renderAt(`#thread=${world.waiting}`);
  await until(() => pane(el, world.waiting) !== null && pokeStream !== null, 'the thread');
  const box = await openReplyBox(el);
  const shown = () => ({
    file: el.querySelector('.ib-rbox [data-reply-files]')?.textContent?.includes('canary-notes.txt') === true,
    comments: el.querySelector('.ib-rbox [data-annotations-chip]')?.textContent ?? null,
  });
  await until(() => shown().file && shown().comments === '1 comment', 'the draft file and the comment chip');
  const words = `Hold the rollout until the canary clears (${Date.now()}).`;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    box.focus();
    setter.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const body = `Canary at 50% (${Date.now()}).`;
  await agentSends(body, world.waiting);
  const sentBefore = posted.filter((p) => p.endsWith('/reply')).length;
  // Busy first (health answers), then gone (health fails too), then back.
  failures = ['reset', 'reset', 'reset', 'reset'];
  act(() => pokeStream!());
  await wait(THREAD_READ_RETRY_MS[0] + 200);
  healthDown = true;
  await wait(THREAD_READ_RETRY_MS[1] + THREAD_READ_RETRY_MS[2] + 400);
  expect(waiting(el)).toBeNull();
  healthDown = false;
  await until(() => pane(el, world.waiting)?.textContent?.includes(body) === true, "the agent's message after the recovery", THREAD_READ_RETRY_MS[3] + THREAD_READ_RETRY_MS[4] + 3000);
  expect(el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')?.value).toBe(words);
  expect(shown()).toEqual({ file: true, comments: '1 comment' });
  expect(await kept()).toEqual({ files: [file.upload_id], comments: [comment.id] });
  expect(posted.filter((p) => p.endsWith('/reply')).length).toBe(sentBefore);
}, TEST_MS + 15_000);

test('a Send whose answer is slow, pressed again meanwhile, lands once', async () => {
  if (!hasDom) return;
  const el = renderAt(`#thread=${world.waiting}`);
  await until(() => pane(el, world.waiting) !== null, 'the thread');
  const box = await openReplyBox(el);
  const words = `Ship it after the canary (${Date.now()}).`;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    box.focus();
    setter.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  let release!: () => void;
  holdReply = new Promise<void>((done) => (release = done));
  for (let i = 0; i < 3; i++) {
    act(() => el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')?.click());
    await wait(300);
  }
  await wait(2000);
  release();
  await until(() => pane(el, world.waiting)?.textContent?.includes(words) === true, 'the reply on screen', 5000);
  await wait(500);
  const keys = new Set(replyBodies.map((b) => (JSON.parse(b) as { idempotency_key?: string }).idempotency_key));
  expect(keys.size).toBe(1);
  const stored = await loopback(`/api/inbox/threads/${world.waiting}`, 'GET');
  expect((JSON.parse(stored.text) as { thread: { messages: { body?: string }[] } }).thread.messages.filter((m) => m.body?.includes(words)).length).toBe(1);
}, TEST_MS);

test('opening another thread, or closing, stops the retries', async () => {
  if (!hasDom) return;
  failures = Array.from({ length: 50 }, () => 'reset' as const);
  const el = renderAt(`#thread=${world.waiting}`);
  await until(() => threadReads.length >= 2, 'a retry of the first thread', 2000);
  // Another thread opens (its reads are answered): the first one is not read again.
  failures = [];
  act(() => {
    window.location.hash = `#thread=${world.stopped}`;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await until(() => pane(el, world.stopped) !== null, 'the second thread');
  const firstReads = () => threadReads.filter((p) => p.endsWith(world.waiting)).length;
  const before = firstReads();
  await wait(THREAD_READ_RETRY_MS[1] + THREAD_READ_RETRY_MS[2] + 300);
  expect(firstReads()).toBe(before);
  // A failing thread (the Inbox gone: its health fails too), then closed: no read after the close.
  failures = Array.from({ length: 50 }, () => 'reset' as const);
  healthDown = true;
  act(() => {
    window.location.hash = `#thread=${world.waiting}`;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await until(() => waiting(el)?.getAttribute('data-thread-wait') === 'failed', 'the failed line again');
  expect(waiting(el)!.getAttribute('aria-busy')).toBe('false');
  act(() => {
    window.location.hash = '';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await until(() => waiting(el) === null, 'the thread closed');
  const atClose = threadReads.length;
  await wait(THREAD_READ_RETRY_MS[1] + THREAD_READ_RETRY_MS[2] + 300);
  expect(threadReads.length).toBe(atClose);
}, TEST_MS + 10_000);

test("a record's re-read of the open thread that fails is read again until it lands, then stops; closing stops it", async () => {
  if (!hasDom) return;
  const el = renderAt(`#thread=${world.waiting}`);
  await until(() => pane(el, world.waiting) !== null && pokeStream !== null, 'the thread');
  await wait(300);
  // An agent writes in the open thread; the record's re-read fails twice (a dropped connection, a 500).
  const body = `Canary at 25%; error rate flat (${Date.now()}).`;
  await agentSends(body, world.waiting);
  const before = threadReads.length;
  failures = ['reset', 500];
  act(() => pokeStream!());
  // No other record, no click: the message is on screen after the waits (250 ms, then 1 s).
  await until(() => pane(el, world.waiting)?.textContent?.includes(body) === true, "the agent's message", THREAD_READ_RETRY_MS[0] + THREAD_READ_RETRY_MS[1] + 2500);
  expect(threadReads.length - before).toBe(3);
  // The thread stayed on screen throughout: no wait line in its place.
  expect(waiting(el)).toBeNull();
  // Landed: no more reads.
  await wait(THREAD_READ_RETRY_MS[2] + 300);
  expect(threadReads.length - before).toBe(3);

  // Failing for good, then closed: no read after the close.
  failures = Array.from({ length: 50 }, () => 'reset' as const);
  const second = threadReads.length;
  act(() => pokeStream!());
  await until(() => threadReads.length - second >= 2, 'the re-read and its first retry', 2000);
  act(() => {
    window.location.hash = '';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await until(() => pane(el, world.waiting) === null, 'the thread closed');
  const atClose = threadReads.length;
  await wait(THREAD_READ_RETRY_MS[1] + THREAD_READ_RETRY_MS[2] + 300);
  expect(threadReads.length).toBe(atClose);
}, TEST_MS + 10_000);

test('a thread the server does not have says so, offers Close, and is not read again', async () => {
  if (!hasDom) return;
  const gone = 'msg_01ZZZZZZZZZZZZZZZZZZZZZZZZ';
  const el = renderAt(`#thread=${gone}`);
  await until(() => waiting(el)?.getAttribute('data-thread-wait') === 'missing', 'the missing line');
  expect(waiting(el)!.textContent).toContain('not in the Inbox');
  await wait(THREAD_READ_RETRY_MS[0] + 400);
  expect(threadReads.length).toBe(1);
  act(() => el.querySelector<HTMLButtonElement>('[data-thread-wait-close]')!.click());
  await until(() => !window.location.hash.includes(gone) && waiting(el) === null, 'the thread closed');
}, TEST_MS);
