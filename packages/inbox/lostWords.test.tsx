/**
 * Ways typed words were lost (a fresh reader's report, 2026-12-15): a Send that did not go while another window wrote,
 * Reply pressed while the box is open or its save is on its way, typing with no pause, and a reply longer than a draft
 * holds. The window over a REAL Inbox (tests/helpers/inbox-dom-server.ts), its fetches carried over loopback.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const hasDom = typeof document !== 'undefined';
const { resetReplyDraftPageForTests } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');

// Every test here drives the window against a real Inbox with deliberate delays (a
// 1.5 s held reply, 200 ms settles); on CI's runners several take just over bun's 5 s
// default. A test that times out also makes bun kill "dangling" processes, which takes
// the shared DOM server (spawned in beforeAll) down with it, so every later test then
// fails on "the foot". Give them room.
setDefaultTimeout(30_000);

const SERVER_SCRIPT = resolve(import.meta.dir, '../../tests/helpers/inbox-dom-server.ts');

type World = { waiting: string; stopped: string };
let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let worlds: World[] = [];
let world: World = { waiting: '', stopped: '' };
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let posted: { path: string; body: Record<string, unknown> }[] = [];
/** How a Send is answered instead of by the Inbox (null: by it). */
let onReply: (() => Promise<Response>) | null = null;
/** Draft saves fail; the thread's own read fails; a draft read waits this long before it is asked (`firstDraftRead`: the next one alone). */
let saveDown = false;
let threadDown = false;
let slowDraftRead = 0;
let firstDraftRead = 0;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** This test's fetch calls not answered yet: afterEach waits for none before the real fetch is back. */
let inflight = 0;
/** The window's event streams (a stand-in EventSource), to hand it an `event: drafts`. */
let streams: { listeners: Map<string, ((event: { data: string }) => void)[]> }[] = [];
function emit(type: string, data: unknown) {
  for (const stream of streams) for (const listener of stream.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
}
const lines: string[] = [];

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

const TESTS = 32;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-lostwords-dom-')));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS)], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  let buffer = '';
  let first: string | null = null;
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += new TextDecoder().decode(value);
      let at = buffer.indexOf('\n');
      while (at >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line) {
          if (first === null) first = line;
          else lines.push(line);
        }
        at = buffer.indexOf('\n');
      }
    }
  })();
  for (let i = 0; i < 400 && first === null; i++) await new Promise((r) => setTimeout(r, 25));
  if (first === null) throw new Error('the Inbox did not start');
  const started = JSON.parse(first) as { port: number; worlds: World[] };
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
  inflight = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    inflight += 1;
    try {
      const path = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? String(init.body) : undefined;
      if (method === 'POST') posted.push({ path, body: body ? JSON.parse(body) : {} });
      if (onReply && method === 'POST' && path.endsWith('/reply')) return await onReply();
      const draftCall = /\/draft(\?|$)/.test(path);
      if (draftCall && method === 'GET') {
        const wait = firstDraftRead || slowDraftRead;
        firstDraftRead = 0;
        if (wait) await pause(wait);
      }
      if ((draftCall && method === 'POST' && saveDown) || (method === 'GET' && threadDown && /\/threads\/[^/?]+(\?|$)/.test(path))) throw new TypeError('Failed to fetch');
      const answer = await loopback(path, method, body);
      return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
    } finally {
      inflight -= 1;
    }
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  streams = [];
  (globalThis as Record<string, unknown>).EventSource = class {
    listeners = new Map<string, ((event: { data: string }) => void)[]>();
    constructor() {
      streams.push(this);
    }
    addEventListener(type: string, listener: (event: { data: string }) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    close() {}
  };
  onReply = null;
  saveDown = threadDown = false;
  slowDraftRead = firstDraftRead = 0;
  posted = [];
  resetReplyDraftPageForTests();
  localStorage.clear();
  window.location.hash = '';
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  // Leaving the thread saves what waits at once: that save (and its read-back) is answered by this test's Inbox
  // before the real fetch is back. On the real fetch it fails (a relative URL), and a save that did not land
  // marks its thread "not saved" in module state, so the next test would start with the restart guard asking.
  await requestsSettled();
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

/**
 * No request of this test is in flight, on two reads a macrotask apart: the draft's saves chain on microtasks,
 * so a save queued behind an answer has started its request by the second read.
 */
async function requestsSettled() {
  // About 5 s: a reply held back (`onReply`) or a slow runner still settles.
  for (let i = 0; i < 250; i++) {
    if (inflight === 0) {
      await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
      if (inflight === 0) return;
    }
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  }
  throw new Error(`timed out waiting for the requests of the test to settle (${inflight} in flight)`);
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

async function renderApp(hash: string) {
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

function button(el: ParentNode, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.replace(/\s+/g, ' ').trim() === text);
  if (!found) throw new Error(`no button "${text}" in ${[...el.querySelectorAll('button')].map((b) => b.textContent?.trim()).join(' | ')}`);
  return found as HTMLButtonElement;
}

function type(el: HTMLElement, words: string) {
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const serverDraft = async (threadId: string) =>
  (JSON.parse((await loopback(`/api/inbox/threads/${threadId}/draft`)).text) as { draft: { body: string; updated_at: string } | null }).draft;

const leave = () => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
};


const field = (el: HTMLElement) => el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement | null;
const conflictShown = (el: HTMLElement) => el.querySelector('[data-draft-conflict]') !== null;
const bodyOf = async (threadId: string) => (await serverDraft(threadId))?.body;
const THEIRS = 'Words of window B, typed while A was sending.';

/** The thread open with `words` in its reply box, saved. */
async function open(words: string, id = world.waiting) {
  const el = await renderApp(`#thread=${id}`);
  await until(() => [...el.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Reply'), 'the foot');
  act(() => button(el, 'Reply').click());
  await settle();
  if (words) {
    type(el, words);
    await until(async () => (await bodyOf(id)) === words, 'the save');
    await requestsSettled();
  }
  return el;
}
/** Another window saves `body` over the draft as it is now; this one hears of it (`frame`) or not. */
async function otherWindow(body: string, frame: boolean) {
  const id = world.waiting;
  const saved = await loopback(`/api/inbox/threads/${id}/draft`, 'POST', JSON.stringify({ body, base: (await serverDraft(id))?.updated_at ?? null, files_add: [], files_remove: [], files_place: [] }));
  expect(saved.status).toBe(200);
  if (!frame) return;
  const rows = JSON.parse((await loopback('/api/inbox/drafts')).text) as { replies: { thread_id: string }[] };
  emit('drafts', { thread_id: id, row: rows.replies.find((row) => row.thread_id === id) });
}
/** Send pressed; while it is out, `meanwhile` runs; then it is refused (a status), or never answered (null). */
async function sendThatFails(el: HTMLElement, status: number | null, meanwhile: () => Promise<void>) {
  let out = false;
  let answer!: () => void;
  const answered = new Promise<void>((done) => (answer = done));
  onReply = async () => {
    out = true;
    await answered;
    if (status === null) throw new TypeError('Failed to fetch');
    return Response.json({ error: 'That did not go.', code: 'nope' }, { status });
  };
  act(() => button(el, 'Send').click());
  await until(() => out, 'the Send');
  await meanwhile();
  answer();
  await settle(150);
  onReply = null;
}

for (const status of [409, 500, null]) {
  for (const frame of [true, false]) {
    test.skipIf(!hasDom)(`a Send ${status === null ? 'with no answer' : `refused with ${status}`}, another window wrote meanwhile (${frame ? 'heard here' : 'not heard'}): both texts are kept, as a conflict`, async () => {
      const el = await open('Words of window A.');
      await sendThatFails(el, status, async () => {
        await otherWindow(THEIRS, frame);
        await settle();
      });
      await until(() => conflictShown(el), 'the conflict');
      expect([await bodyOf(world.waiting), field(el)?.value]).toEqual([THEIRS, 'Words of window A.']);
    });
  }
}

test.skipIf(!hasDom)('the thread left during a Send that is refused, another window wrote meanwhile: opened again, both texts are kept', async () => {
  const el = await open('Words of window A.');
  await sendThatFails(el, 409, async () => {
    await otherWindow(THEIRS, true);
    leave();
  });
  const again = await renderApp(`#thread=${world.waiting}`);
  await until(() => conflictShown(again), 'the conflict');
  expect([await bodyOf(world.waiting), field(again)?.value]).toEqual([THEIRS, 'Words of window A.']);
});

test.skipIf(!hasDom)('the thread left and opened again during a Send that is refused, another window wrote meanwhile: both texts are kept', async () => {
  const el = await open('Words of window A.');
  await sendThatFails(el, 409, async () => {
    await otherWindow(THEIRS, true);
    act(() => void (window.location.hash = '#'));
    await settle();
    act(() => void (window.location.hash = `#thread=${world.waiting}`));
    await settle();
  });
  await until(() => conflictShown(el), 'the conflict');
  expect([await bodyOf(world.waiting), field(el)?.value]).toEqual([THEIRS, 'Words of window A.']);
});

for (const status of [409, null]) {
  test.skipIf(!hasDom)(`the last save did not land, then a Send ${status === null ? 'with no answer' : 'refused'}: no conflict with words of one's own, and the newest are saved`, async () => {
    const el = await open('Mine, first.');
    saveDown = true;
    const words = 'Mine, first. And second.';
    type(el, words);
    await sendThatFails(el, status, async () => void (saveDown = false));
    await until(async () => (await bodyOf(world.waiting)) === words, 'the save');
    expect([field(el)?.value, conflictShown(el)]).toEqual([words, false]);
  });
}

// No timer decides whose words stay: however slow the Inbox answers, both are there, and the choice comes.
for (const typed of [true, false]) {
  for (const [how, every, first] of [['every draft read slow', 2100, 0], ['only the first draft read slow', 0, 800]] as const) {
    test.skipIf(!hasDom)(`a refused Send of words ${typed ? 'typed here' : 'restored from the draft'}, the other window heard just after, ${how}: both texts are kept`, async () => {
      const mine = 'Words of window A.';
      if (!typed) await loopback(`/api/inbox/threads/${world.waiting}/draft`, 'POST', JSON.stringify({ body: mine, base: null, files_add: [], files_remove: [], files_place: [] }));
      const el = typed ? await open(mine) : await renderApp(`#thread=${world.waiting}`);
      await until(() => field(el)?.value === mine, 'the words');
      await sendThatFails(el, 409, async () => {
        await otherWindow(THEIRS, false);
        slowDraftRead = every;
        firstDraftRead = first;
      });
      const { replies } = JSON.parse((await loopback('/api/inbox/drafts')).text) as { replies: { thread_id: string }[] };
      await act(() => pause(60));
      act(() => emit('drafts', { thread_id: world.waiting, row: replies.find((row) => row.thread_id === world.waiting) }));
      await act(() => pause(500));
      expect(field(el)?.value).toBe(mine);
      await until(() => conflictShown(el), 'the choice');
      expect([await bodyOf(world.waiting), field(el)?.value]).toEqual([THEIRS, mine]);
    });
  }
}

for (const heard of [true, false]) {
  test.skipIf(!hasDom)(`a refused Send, its draft discarded in another window meanwhile (${heard ? 'heard here' : 'not heard'}): the box stays open and asks, and takes every key`, async () => {
    const el = await open('mine');
    await sendThatFails(el, 409, async () => {
      const { draft } = JSON.parse((await loopback(`/api/inbox/threads/${world.waiting}/draft`)).text) as { draft: { updated_at: string } };
      await loopback(`/api/inbox/threads/${world.waiting}/draft/delete`, 'POST', JSON.stringify({ base: draft.updated_at }));
      if (heard) act(() => emit('drafts', { thread_id: world.waiting, row: null }));
      await settle();
    });
    for (const key of 'abcdef') {
      type(el, `${field(el)!.value}${key}`);
      await act(() => pause(40));
    }
    await until(() => conflictShown(el), 'the choice');
    // Not saved again without asking.
    expect([field(el)?.value, (await bodyOf(world.waiting)) ?? null]).toEqual(['mineabcdef', null]);
  });
}

test.skipIf(!hasDom)("another window's change still being read as Send is pressed, the Send refused and the save after it lost: its words are not written over", async () => {
  const el = await open('mine');
  await otherWindow('mine theirs', false);
  const { replies } = JSON.parse((await loopback('/api/inbox/drafts')).text) as { replies: { thread_id: string }[] };
  slowDraftRead = 900;
  act(() => emit('drafts', { thread_id: world.waiting, row: replies.find((row) => row.thread_id === world.waiting) }));
  await act(() => pause(20));
  saveDown = true;
  await sendThatFails(el, 409, async () => {});
  await act(() => pause(1200));
  saveDown = false;
  slowDraftRead = 0;
  type(el, `${field(el)!.value} more`);
  await act(() => pause(2500));
  expect(`${await bodyOf(world.waiting)} ${field(el)?.value}`).toContain('theirs');
  expect(field(el)?.value).toContain('mine');
});

test.skipIf(!hasDom)('a Send with no answer, and the person types on before the draft is read back: their own newer save is no conflict', async () => {
  const el = await open('Words that may have gone.');
  onReply = async () => {
    threadDown = true;
    throw new TypeError('Failed to fetch');
  };
  slowDraftRead = 1500;
  act(() => button(el, 'Send').click());
  await until(() => !!field(el) && !field(el)!.readOnly && /may not have gone/i.test(el.textContent ?? ''), 'the line');
  const newer = 'Words that may have gone. And more.';
  type(el, newer);
  await act(() => pause(2300));
  expect([await bodyOf(world.waiting), field(el)?.value, conflictShown(el)]).toEqual([newer, newer, false]);
});

test.skipIf(!hasDom)('typing with no pause: the words are saved along the way', async () => {
  const el = await open('');
  posted = [];
  let words = '';
  for (let i = 0; i < 18; i += 1) {
    words += 'word ';
    type(el, words);
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
  }
  const saves = posted.filter((p) => p.path.endsWith('/draft')).length;
  // 4.5 s of typing: one save, not one for each key.
  expect([saves, field(el)?.value === words]).toEqual([1, true]);
});

test.skipIf(!hasDom)("the Marked read message's Reply, pressed right after a key: the open box keeps its words", async () => {
  const el = await open('First.', world.stopped);
  await act(async () => el.querySelector<HTMLElement>('section.ib-pane [data-thread-more]')!.click());
  await until(() => document.querySelector('[data-thread-read-item]') !== null, 'the menu');
  await act(async () => document.querySelector<HTMLElement>('[data-thread-read-item]')!.click());
  const reply = () => document.querySelector<HTMLButtonElement>('[data-toast-reply]');
  await until(() => reply() !== null, 'the message');
  const words = 'First. Then a whole paragraph typed afterwards.';
  type(el, words);
  act(() => reply()!.click());
  await until(async () => (await bodyOf(world.stopped)) === words, 'the save');
  expect(field(el)?.value).toBe(words);
});

test.skipIf(!hasDom)('Escape right after a key, then Reply before the save answers: the box has every word', async () => {
  const el = await open('First.');
  const words = 'First. Then more.';
  type(el, words);
  act(() => void field(el)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(field(el)).toBeNull();
  act(() => [...el.querySelectorAll<HTMLElement>('[data-reply-button]')].at(-1)!.click());
  expect(field(el)?.value).toBe(words);
});

test.skipIf(!hasDom)('a reply longer than a draft holds, the thread left and opened again: the whole reply is back, not the older draft', async () => {
  const el = await open('Short.');
  const long = 'x'.repeat(1_000_001);
  type(el, long);
  await settle();
  act(() => void (window.location.hash = '#'));
  await settle();
  act(() => void (window.location.hash = `#thread=${world.waiting}`));
  await until(() => !!field(el), 'the box');
  await settle();
  expect([field(el)!.value.length, el.querySelector('[data-draft-too-long]') !== null]).toEqual([long.length, true]);
  // Cut to what a draft holds, it is saved.
  type(el, 'Cut to size.');
  await until(async () => (await bodyOf(world.waiting)) === 'Cut to size.', 'the save');
});
