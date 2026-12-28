/**
 * One read for a run of saved answers, not one per save. A card saves on every
 * change, and each save used to read the list, the thread, the drafts and the
 * files (twice for the list and the files): the owner's debug log, 2026-11-02,
 * shows that burst behind each of 81 saves on a phone. Each save's answer
 * already brought its questions, so those reads wait for the last save, and
 * then read only what shows the pick besides the pane: the list once and the
 * drafts, never the thread or its files (its records are echoes, ownSaves.ts;
 * the owner's debug log, 2026-11-09: a full re-read behind each key typed). A
 * list read that brings nothing new draws nothing (listSame.ts). The
 * window over a REAL Inbox (tests/helpers/inbox-dom-server.ts); the saves are
 * slowed and their records handed to the stream by hand, as the record frame
 * comes while the save's answer is still on its way.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import { listPath, listQuery } from './earlyList';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';

const hasDom = typeof document !== 'undefined';
/** The window whose stream this one listens to; null: its own. */
let servedBy: string | null = null;
/** This window draws no agents (its sidebar always does here). */
let agentsHidden = false;
if (hasDom) {
  const shared = await import('./sharedEvents');
  mock.module('./sharedEvents', () => ({ ...shared, inboxEventsServedBy: () => servedBy }));
  const agents = await import('./agentsList');
  const watched = agents.inboxAgentsWatched;
  mock.module('./agentsList', () => ({ ...agents, inboxAgentsWatched: (...how: Parameters<typeof watched>) => !agentsHidden && watched(...how) }));
}
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');

/** Past the window's 80 ms pause after a record, so nothing but the hold can spare a read. */
const SAVE_MS = 130;

type World = { project: string; waiting: string };
let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let worlds: World[] = [];
let world: World = { project: '', waiting: '' };
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
/** The stream the window holds: a test hands it frames. */
let frames: Map<string, (event: MessageEvent<string>) => void>;
let seq = 1_000_000;
let saves = 0;
let reads: string[] = [];
/** Every request answered, `METHOD /path` in the order the answers came: what the open waits on. */
let answered: string[] = [];
/** The agents reads since the window opened, never cleared by a test: the load reads them twice (App.tsx `refreshAgents`). */
let agentsReads = 0;
let slow = false;
/** Runs before the window has a Send's answer: the window's wait for the list starts with that answer, not while the test still prepares it. */
let onReply: (() => Promise<void>) | null = null;
/** The next list read's answer waits for `letList()`. */
let holdList: Promise<void> | null = null;
let lastList = '';
/** Each read of the held writes, answered by the test (`outboxAsks`); null: by the Inbox. */
let outboxAsks: ((answer: OutboxView[] | null) => void)[] | null = null;
/** The list answers come without a version. */
let bareList = false;
/** The next saves never answer, as on a connection that went away without a word. */
let hang = false;
/** The next saves land only on `land()`, and their record never comes. */
let gated = false;
let land: () => void = () => {};
/** The window's commits (React's Profiler): a read that brings nothing new must add none. */
let commits = 0;
/** The question the last save answered with: what the Inbox's record of that save carries. */
let lastPicked: object | null = null;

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

const frame = (name: string, data: object) => frames.get(name)?.(new MessageEvent(name, { data: JSON.stringify(data) }));

const TESTS = 25;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-pick-reads-dom-')));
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
      const at = buffer.indexOf('\n');
      if (at >= 0 && first === null) first = buffer.slice(0, at).trim();
    }
  })();
  for (let i = 0; i < 1_000 && first === null; i++) await new Promise((r) => setTimeout(r, 25));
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
  saves = 0;
  reads = [];
  answered = [];
  agentsReads = 0;
  slow = false;
  onReply = null;
  holdList = null;
  outboxAsks = null;
  bareList = false;
  hang = false;
  gated = false;
  land = () => {};
  commits = 0;
  servedBy = null;
  agentsHidden = false;
  lastPicked = null;
  frames = new Map();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (outboxAsks && method === 'GET' && path === '/api/inbox/outbox') {
      const asks = outboxAsks;
      const entries = await new Promise<OutboxView[] | null>((answer) => asks.push(answer));
      if (!entries) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify({ waiting: entries.filter((entry) => !entry.notice), notices: entries.filter((entry) => entry.notice) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    const answer = await loopback(path, method, init?.body ? String(init.body) : undefined);
    answered.push(`${method} ${path.split('?')[0]}`);
    if (method === 'POST' && path.endsWith('/picks') && answer.status === 200) {
      saves += 1;
      lastPicked = (JSON.parse(answer.text) as { questions: object[] }).questions[0] ?? null;
      if (hang) await new Promise(() => {});
      if (gated) await new Promise<void>((r) => (land = r));
      if (slow) {
        const { questions } = JSON.parse(answer.text) as { questions: { key: string }[] };
        // The record frame beats the save's own answer.
        seq += 1;
        // As the Inbox sends it: the question with its thread.
        frame('record', { seq, kind: 'question', id: 'qst_any', thread_id: world.waiting, question: questions[0] });
        await new Promise((r) => setTimeout(r, SAVE_MS));
      }
    }
    if (method === 'POST' && path.endsWith('/reply')) await onReply?.();
    if (method === 'GET') reads.push(path.split('?')[0]!);
    if (method === 'GET' && path.split('?')[0] === '/api/inbox/threads') {
      if (bareList) answer.text = JSON.stringify({ ...JSON.parse(answer.text), list_version: undefined });
      lastList = answer.text;
      await holdList;
    }
    if (method === 'GET' && path.split('?')[0] === '/api/inbox/agents') agentsReads += 1;
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener(name: string, listener: (event: MessageEvent<string>) => void) {
      frames.set(name, listener);
    }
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
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
});

async function wait(ms: number) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await wait(20);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function open() {
  // A thread whose folder has not answered yet is read once more (thread/useReposPending.ts): that read is not a save's.
  for (let i = 0; i < 200 && (await loopback(threadRoute())).text.includes('"repos_pending":true'); i += 1) await new Promise((r) => setTimeout(r, 25));
  window.location.hash = `#thread=${world.waiting}`;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <Profiler id="inbox" onRender={() => (commits += 1)}>
        <InboxApp />
      </Profiler>,
    );
  });
  const field = () => host!.querySelector<HTMLTextAreaElement>('textarea[aria-label^="Other answer"]');
  await until(() => field() !== null, 'the question card');
  await until(() => frames.has('record'), 'the stream');
  // The thread opening records the look and then reads the list (App.tsx `usePaneOpening`). That read belongs to the
  // load, but on a slow runner it lands after the card shows and was counted as the saves' (2 for 1): wait for it.
  const seen = `POST ${threadRoute()}/seen`;
  await until(() => answered.includes(seen) && answered.slice(answered.lastIndexOf(seen) + 1).includes('GET /api/inbox/threads'), "the look's list read");
  await wait(200);
  reads = [];
  return field()!;
}

function type(field: HTMLTextAreaElement, words: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const threadRoute = () => `/api/inbox/threads/${world.waiting}`;
const count = (route: string) => reads.filter((path) => path === route).length;

async function closePane() {
  await act(async () => {
    window.location.hash = '';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await until(() => host!.querySelector('textarea[aria-label^="Other answer"]') === null, 'the pane closed');
}

for (const streams of [true, false]) {
  test.skipIf(!hasDom)(`a Send whose list ${streams ? 'comes on the stream reads no list' : 'never comes reads it once'}, and with no file in the thread none of its files`, async () => {
    await open();
    await wait(500);
    const named = JSON.parse(lastList) as { list_version: string };
    frame('deliveries', { runs: [], steps: {}, list: { asked: listQuery(false), list_version: named.list_version } });
    const button = (name: string) => [...host!.querySelectorAll('button')].filter((b) => b.textContent?.trim() === name).at(-1);
    act(() => button('Reply')!.click());
    const reply = () => host!.querySelector<HTMLTextAreaElement>('textarea[aria-label^="Reply to"]');
    await until(() => reply() !== null, 'the reply box');
    type(reply()!, 'Go on with the harbor index.');
    await wait(300);
    const send = [...host!.querySelectorAll('button')].find((b) => /^Send/.test(b.getAttribute('aria-label') ?? b.textContent ?? ''));
    let thread = { messages: [] as { id: string }[] };
    let cursor = 0;
    let handed = false;
    let letList = () => {};
    onReply = async () => {
      const { sections, snoozed, pins, coordinator_rows, serverSession, cursor: at, list_version, order_at, ...fields } = JSON.parse((await loopback(listPath('', false))).text) as Record<string, unknown> & { cursor: number };
      ({ thread } = JSON.parse((await loopback(threadRoute())).text) as { thread: typeof thread });
      cursor = at;
      const message = thread.messages.at(-1)!;
      // As the Inbox sends it: the record before the Send's own answer, its list a moment after.
      frame('record', { seq: cursor, kind: 'message', id: message.id, thread_id: world.waiting, message });
      handed = true;
      if (!streams) return void (holdList = new Promise((done) => (letList = done)));
      const lists = Object.entries({ snoozed, pins, coordinator_rows }).filter(([, rows]) => rows).map(([name]) => name);
      setTimeout(() => frame('deliveries', { runs: [], steps: {}, list: { asked: listQuery(false), serverSession, order_at, cursor, list_version, delta: { since: named.list_version, rows: [], lists: {}, same: Object.keys(fields), order_same: ['sections', ...lists] } } }), 20);
    };
    reads = [];
    act(() => send!.click());
    await until(() => handed, 'the Send');
    // With no list the Send's wait and the record's both end here, the one read for both still out as on a slow connection.
    await wait(streams ? 1_000 : 1_900);
    expect([count('/api/inbox/threads'), count(`${threadRoute()}/attachments`)]).toEqual([streams ? 0 : 1, 0]);
    if (streams) return;
    letList();
    holdList = null;
    await wait(100);
    // Nor does an agent's message that brings none.
    reads = [];
    const asks = thread.messages[0]!;
    frame('record', { seq: cursor + 1, kind: 'message', id: asks.id, thread_id: world.waiting, first: true, message: asks });
    await wait(1_000);
    expect([count(threadRoute()), count(`${threadRoute()}/attachments`)]).toEqual([0, 0]);
  });
}

test.skipIf(!hasDom)('a run of saves reads nothing until the last one lands, then the list and the drafts once, never the thread or its files', async () => {
  const field = await open();
  slow = true;
  // The first letter answers the question (open → picked): it saves at once, and its run reads what shows the pick.
  type(field, 'w');
  await until(() => saves === 1, 'the first save');
  await until(() => count('/api/inbox/drafts') > 0, 'the read after the first save');
  await wait(SAVE_MS + 120);
  // One save's echo is not a whole re-read: the list once, the drafts once (the pick is unsent work), and nothing of
  // the thread, whose pane drew the save's answer already.
  expect(count('/api/inbox/threads')).toBe(1);
  expect(count('/api/inbox/drafts')).toBe(1);
  expect(count(threadRoute())).toBe(0);
  expect(count(`${threadRoute()}/attachments`)).toBe(0);
});

test.skipIf(!hasDom)('words typed in an answer already picked save once after the pause and read nothing: no row or draft label moved', async () => {
  const field = await open();
  type(field, 'w');
  await until(() => saves === 1 && count('/api/inbox/drafts') > 0, 'the first save and its reads');
  await wait(SAVE_MS + 120);
  reads = [];
  slow = true;
  let words = 'w';
  for (let i = 0; i < 24; i += 1) {
    words += 'w';
    type(field, words);
    await wait(25);
  }
  // No save while the person types (typedAnswers.ts), then one with the last words.
  expect(saves).toBe(1);
  await until(() => saves === 2, 'the save after the pause');
  await until(() => (lastPicked as { answer?: { other?: string } } | null)?.answer?.other === words, 'the last words saved');
  await wait(SAVE_MS + 300);
  expect(field.value).toBe(words);
  // The question stayed picked: nothing the list, the decisions or the drafts show moved, so nothing is read.
  expect(reads.filter((path) => (path.startsWith('/api/inbox/threads') && !path.endsWith('/ask')) || path === '/api/inbox/drafts' || path === '/api/inbox/decisions')).toEqual([]);
});

test.skipIf(!hasDom)("a save's record that comes after its answer reads nothing more, and a list read with nothing new draws nothing", async () => {
  const field = await open();
  // The page's load is done first: it reads the agents again 2.5 s after it opened and draws what that settles, which
  // a slow run counted below as the list read's.
  await until(() => agentsReads >= 2, "the load's second agents read");
  for (let quiet = -1, i = 0; quiet !== commits && i < 50; i++) {
    quiet = commits;
    await wait(200);
  }
  type(field, 'a');
  // The save landed with no record yet: what its record will owe is read at once (the list, the drafts).
  await until(() => saves === 1 && count('/api/inbox/threads') === 1 && count('/api/inbox/drafts') === 1, 'the reads after the save');
  await wait(200);
  reads = [];
  // The record of that save, after its answer (the stream was slower than the save): an echo, already read for.
  expect(lastPicked).not.toBeNull();
  seq += 1;
  frame('record', { seq, kind: 'question', id: 'qst_own', thread_id: world.waiting, question: lastPicked });
  await wait(250);
  expect(reads.filter((path) => (path.startsWith('/api/inbox/threads') && !path.endsWith('/ask')) || path === '/api/inbox/drafts' || path === '/api/inbox/decisions')).toEqual([]);
  // Nothing changed since the last list read: it draws nothing.
  const drawn = commits;
  frame('pins', {});
  await until(() => count('/api/inbox/threads') === 1, 'the list read for the pins');
  await wait(80);
  expect(commits).toBe(drawn);
}, 20_000);

test.skipIf(!hasDom)('a record that is not a question line is read at once, whatever is saving', async () => {
  const field = await open();
  // The thread's own message as the Inbox sends it, for a later message of the same agent.
  const { thread } = JSON.parse((await loopback(threadRoute())).text) as { thread: { messages: Record<string, unknown>[] } };
  const { questions: _q, actions: _a, subject: _s, subject_question: _sq, seq: _seq, ...root } = thread.messages[0]!;
  const words = 'Meanwhile the refund worker passed on staging.';
  hang = true;
  type(field, 'a');
  await until(() => saves === 1, 'the save');
  reads = [];
  // An agent wrote meanwhile: its message shows in the open thread and the list is read now, with the save still out.
  // The window takes the message into the thread it holds (data/apply/stream.ts), so the thread itself is read again
  // only when that cannot show everything (openThreadReads.ts): a read of it is not what proves the record was heard.
  seq += 1;
  frame('record', { seq, kind: 'message', first: false, message: { ...root, id: 'msg_01MEANWHILE000000000000000', body: words } });
  await until(() => (host!.textContent ?? '').includes(words), 'the message in the open thread');
  await until(() => count('/api/inbox/threads') === 1, 'the list read for that record');
  expect(saves).toBe(1);
});

const ownQuestion = async () => {
  const { thread } = JSON.parse((await loopback(threadRoute())).text) as { thread: { messages: { questions?: object[] }[] } };
  return thread.messages[0]!.questions![0]!;
};
/** Another question's line: another window's pick, or anything else that only moves a question. */
const otherQuestion = async () => ({ ...(await ownQuestion()), message_id: 'msg_01OTHERTHREAD00000000000000', key: 'q-other' });

test.skipIf(!hasDom)("another question's record is read at once while this one saves", async () => {
  const field = await open();
  const question = await otherQuestion();
  hang = true;
  type(field, 'a');
  await until(() => saves === 1, 'the save');
  seq += 1;
  frame('record', { seq, kind: 'question', id: 'qst_other', question });
  await until(() => count(threadRoute()) === 1, 'the read of that record');
});

test.skipIf(!hasDom)("a save that never answers holds back only its own question's records, and nothing once the pane closes", async () => {
  const field = await open();
  const question = await otherQuestion();
  hang = true;
  type(field, 'a');
  await until(() => saves === 1, 'the save');
  await wait(100);
  expect(count(threadRoute())).toBe(0);

  seq += 1;
  frame('record', { seq, kind: 'question', id: 'qst_other', question });
  await until(() => count(threadRoute()) === 1 && count('/api/inbox/drafts') === 1, 'the read of that record');

  // The pane closes on the save that never answered: records read as they come.
  await closePane();
  reads = [];
  seq += 1;
  frame('record', { seq, kind: 'question', id: 'qst_own', question: await ownQuestion() });
  await until(() => count('/api/inbox/threads') > 0 && count('/api/inbox/drafts') === 1, 'the read of its own record');
});

test.skipIf(!hasDom)('closing a thread with nothing saving reads no list: the rows wait out the settle', async () => {
  await open();
  reads = [];
  await closePane();
  await wait(120);
  expect(count('/api/inbox/threads')).toBe(0);
});

test.skipIf(!hasDom)('a save that lands after the pane closed reads the list then, not at the close', async () => {
  const field = await open();
  gated = true;
  type(field, 'a');
  await until(() => saves === 1, 'the save');
  reads = [];
  await closePane();
  await wait(120);
  expect(count('/api/inbox/threads')).toBe(0);
  land();
  await until(() => count('/api/inbox/threads') > 0, 'the list read as the save landed');
});

test.skipIf(!hasDom)('a record held for a save is read as the pane closes, the save still out', async () => {
  const field = await open();
  const question = await ownQuestion();
  // A save that never lands: only the close can read for this record.
  hang = true;
  type(field, 'a');
  await until(() => saves === 1, 'the save');
  seq += 1;
  frame('record', { seq, kind: 'question', id: 'qst_own', question });
  await wait(120);
  expect(count('/api/inbox/drafts')).toBe(0);
  await closePane();
  await until(() => count('/api/inbox/drafts') === 1, 'the read the record owed');
});

test.skipIf(!hasDom)('no stream at all: the list still follows a saved answer', async () => {
  const field = await open();
  type(field, 'a');
  await until(() => saves === 1 && count('/api/inbox/threads') === 1, 'the list read after the save');
  // The stream silent, nothing else was read, and the answer is saved.
  expect(count(threadRoute())).toBe(0);
  const saved = JSON.parse((await loopback(threadRoute())).text) as { thread: { messages: { questions?: { answer: { other?: string } | null }[] }[] } };
  expect(saved.thread.messages[0]!.questions?.[0]?.answer?.other).toBe('a');
});

test.skipIf(!hasDom)('a record the list held already has reads no list; a newer one does, and so does a linked computer whose own count is behind', async () => {
  await open();
  const { cursor } = JSON.parse((await loopback('/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1')).text) as { cursor: number };
  const real = (JSON.parse((await loopback(threadRoute())).text) as { thread: { messages: { id: string }[] } }).thread.messages[0]!;
  const message = (at: number) => ({ seq: at, kind: 'message', id: real.id, thread_id: world.waiting, message: real });
  frame('record', message(cursor));
  await wait(1_000);
  expect([count('/api/inbox/threads'), count(threadRoute())]).toEqual([0, 0]);

  const far = `ibx_01K${'0'.repeat(22)}M`;
  const machines = (at: number) => ({
    machines: [{ id: far, name: 'MacBook', self: false, state: 'online', since: '2026-10-30T10:42:00.000Z', reason: null, version: '0.29.52', address: null, both_ways: true, waiting: 0, list_cursor: at }],
  });
  frame('machines', machines(1));
  await until(() => count('/api/inbox/threads') > 0, 'the list with the linked computer');
  await wait(200);
  reads = [];
  frame('machine', { machine: far, live: true, seq: 2, record: message(2) });
  frame('machines', machines(2));
  await until(() => count('/api/inbox/threads') === 1, "the linked computer's news");

  // The frame has the list's change: nothing is read. The held writes are read again only once the stream was away.
  await wait(200);
  reads = [];
  const { list_version } = JSON.parse(lastList) as { list_version: string };
  frame('machines', { ...machines(3), list: { asked: listQuery(false), list_version } });
  await wait(300);
  expect([count('/api/inbox/threads'), count('/api/inbox/outbox')]).toEqual([0, 0]);
  const missed = list_version.replace(/\d+$/, (n) => String(Number(n) + 1_000));
  frame('machines', { ...machines(4), list: { asked: listQuery(false), list_version: missed } });
  await until(() => count('/api/inbox/threads') === 1, 'the read for a list it does not have');
  frame('hello', {});
  frame('machines', machines(4));
  await until(() => count('/api/inbox/outbox') === 1, 'the held writes after a reconnect');

  await wait(200);
  reads = [];
  seq += 1;
  frame('record', message(seq));
  await until(() => count('/api/inbox/threads') === 1, 'the list for a newer record');
});

test.skipIf(!hasDom)("a list without this server's version is read again for a record its cursor has passed", async () => {
  bareList = true;
  await open();
  const { cursor } = JSON.parse(lastList) as { cursor: number };
  const real = (JSON.parse((await loopback(threadRoute())).text) as { thread: { messages: { id: string }[] } }).thread.messages[0]!;
  frame('record', { seq: cursor, kind: 'message', id: real.id, thread_id: world.waiting, message: real });
  await until(() => count('/api/inbox/threads') > 0, 'the list again');
  await wait(200);
  expect(count('/api/inbox/threads')).toBe(1);
});

test.skipIf(!hasDom)("such a list is read again too when the stream carried the one before it", async () => {
  await open();
  await wait(500);
  const { list_version, cursor } = JSON.parse(lastList) as { list_version: string; cursor: number };
  frame('deliveries', { runs: [], steps: {}, list: { asked: listQuery(false), list_version } });
  await wait(300);
  bareList = true;
  frame('deliveries', { runs: [], steps: {}, list: { asked: listQuery(false), list_version: '' } });
  await until(() => count('/api/inbox/threads') === 1, 'the list without a version');
  await wait(300);
  const real = (JSON.parse((await loopback(threadRoute())).text) as { thread: { messages: { id: string }[] } }).thread.messages[0]!;
  frame('record', { seq: cursor, kind: 'message', id: real.id, thread_id: world.waiting, message: real });
  await until(() => count('/api/inbox/threads') === 2, 'the list again');
  await wait(700);
  expect(count('/api/inbox/threads')).toBe(2);
});

test.skipIf(!hasDom)('a frame that names the list a read is bringing waits for it, and reads nothing more; one that names a later list reads once', async () => {
  await open();
  let letList = () => {};
  holdList = new Promise((done) => (letList = done));
  frame('pins', { pins: [] });
  await until(() => count('/api/inbox/threads') === 1, 'the read');
  const named = (JSON.parse(lastList) as { list_version: string }).list_version;
  frame('deliveries', { agents: true, runs: [], steps: {}, list: { asked: listQuery(false), list_version: named } });
  await wait(200);
  letList();
  holdList = null;
  await wait(300);
  expect(count('/api/inbox/threads')).toBe(1);
  const later = named.replace(/\d+$/, (n) => String(Number(n) + 1_000));
  frame('deliveries', { sessions: true, runs: [], steps: {}, list: { asked: listQuery(false), list_version: later } });
  await until(() => count('/api/inbox/threads') === 2, 'the read for a list it does not have');
});

test.skipIf(!hasDom)("a frame's list is drawn, with no read", async () => {
  await open();
  await wait(500);
  frame('pins', { pins: [] });
  await until(() => count('/api/inbox/threads') > 0, 'a read');
  await wait(300);
  reads = [];
  const { list_version: since } = JSON.parse(lastList) as { list_version: string };
  type Row = { thread_id: string; subject: string };
  const { sections, snoozed, pins, coordinator_rows, serverSession, cursor, list_version, ...fields } = JSON.parse((await loopback(listPath('', false))).text) as { sections: { threads: Row[] }[] } & Record<string, unknown>;
  const row = sections.flatMap((section) => section.threads).find((one) => one.thread_id === world.waiting)!;
  const lists = Object.entries({ snoozed, pins, coordinator_rows }).filter(([, rows]) => rows).map(([name]) => name);
  frame('deliveries', {
    agents: true,
    runs: [],
    steps: {},
    list: {
      asked: listQuery(false),
      serverSession,
      cursor,
      list_version: since.replace(/\d+$/, (n) => String(Number(n) + 1_000)),
      delta: { since, rows: [{ ...row, subject: 'Brought by the frame' }], lists: {}, same: Object.keys(fields), order_same: ['sections', ...lists] },
    },
  });
  await until(() => (host!.textContent ?? '').includes('Brought by the frame'), 'the row as the frame has it');
  expect(count('/api/inbox/threads')).toBe(0);
});

test.skipIf(!hasDom)('the report that names the list never reached the Inbox: a frame of the other list is dropped, read for once, and the report is sent again', async () => {
  await open();
  await wait(500);
  reads = [];
  answered = [];
  const { list_version } = JSON.parse(lastList) as { list_version: string };
  // Nothing else in the frame asks for a read, and its version alone would say that this window has it.
  frame('deliveries', { runs: [], steps: {}, list: { asked: listQuery(true), list_version } });
  await until(() => count('/api/inbox/threads') === 1, 'the read');
  await until(() => answered.includes('POST /api/inbox/window'), 'the report');
  await wait(300);
  expect(count('/api/inbox/threads')).toBe(1);
  expect(answered.filter((one) => one === 'POST /api/inbox/window')).toHaveLength(1);
});

test.skipIf(!hasDom)("another tab's stream has a list this one cannot use: the agents alone read nothing where none is drawn, a session's end reads once", async () => {
  await open();
  await wait(500);
  agentsHidden = true;
  servedBy = 'win_other0000000';
  reads = [];
  answered = [];
  const { list_version } = JSON.parse(lastList) as { list_version: string };
  const theirs = { runs: [], steps: {}, list: { asked: listQuery(true), list_version } };
  frame('deliveries', { agents: true, ...theirs });
  await wait(300);
  expect(count('/api/inbox/threads')).toBe(0);
  frame('deliveries', { sessions: true, ...theirs });
  await until(() => count('/api/inbox/threads') === 1, 'the read');
  // Its stream is the other tab's to steer.
  expect(answered).not.toContain('POST /api/inbox/window');
});

test.skipIf(!hasDom)('the report that the agents are drawn never reached the Inbox: a change of them with no list reads once, and the report is sent again', async () => {
  await open();
  await wait(500);
  reads = [];
  answered = [];
  frame('deliveries', { agents: true, runs: [], steps: {} });
  await until(() => count('/api/inbox/threads') === 1, 'the read');
  await until(() => answered.includes('POST /api/inbox/window'), 'the report');
});

test.skipIf(!hasDom)("a record whose list comes on the stream reads no list; one whose list never comes reads it once", async () => {
  await open();
  await wait(500);
  const named = JSON.parse(lastList) as { list_version: string; cursor: number };
  frame('deliveries', { runs: [], steps: {}, list: { asked: listQuery(false), list_version: named.list_version } });
  await wait(300);
  reads = [];
  const real = (JSON.parse((await loopback(threadRoute())).text) as { thread: { messages: { id: string }[] } }).thread.messages[0]!;
  const heard = (at: number) => frame('record', { seq: at, kind: 'message', id: real.id, thread_id: world.waiting, message: real });
  const { sections, snoozed, pins, coordinator_rows, serverSession, cursor, list_version, order_at, ...fields } = JSON.parse((await loopback(listPath('', false))).text) as Record<string, unknown> & { cursor: number };
  const lists = Object.entries({ snoozed, pins, coordinator_rows }).filter(([, rows]) => rows).map(([name]) => name);
  heard(cursor + 1_000);
  await wait(100);
  frame('deliveries', {
    runs: [], steps: {},
    list: {
      asked: listQuery(false), serverSession, order_at, cursor: cursor + 1_000,
      list_version: named.list_version.replace(/\d+$/, (n) => String(Number(n) + 1_000)),
      delta: { since: named.list_version, rows: [], lists: {}, same: Object.keys(fields), order_same: ['sections', ...lists] },
    },
  });
  await wait(700);
  expect(count('/api/inbox/threads')).toBe(0);
  heard(cursor + 2_000);
  await until(() => count('/api/inbox/threads') === 1, 'the read for a list that never came');
  await wait(700);
  expect(count('/api/inbox/threads')).toBe(1);
});

const FAR = `ibx_01K${'0'.repeat(22)}M`;
const farMachines = (at: number) => ({
  machines: [{ id: FAR, name: 'MacBook', self: false, state: 'offline', since: '2026-10-30T10:42:00.000Z', reason: null, version: '0.29.52', address: null, both_ways: true, waiting: 0, list_cursor: at }],
});
const heldReply = (more: Partial<OutboxView> = {}): OutboxView => ({
  key: 'held-1', machine: FAR, route: 'messages/msg_far/reply', state: 'queued', queued_at: '2026-12-23T10:00:00.000Z', settled_at: null, status: null, answer: null, notice: null, dismissed: false,
  words: 'Ship it on Friday', thread: world.waiting, ...more,
});
const drawn = () => host!.querySelector('[data-outbox="held-1"]') !== null;
/** A window whose stream just opened, its read of the held writes out. */
async function openedStream(asks: ((answer: OutboxView[] | null) => void)[]) {
  outboxAsks = asks;
  await open();
  frame('hello', {});
  frame('machines', farMachines(1));
  await until(() => asks.length > 0, 'the read of the held writes');
  await wait(100);
  return asks.at(-1)!;
}

test.skipIf(!hasDom)('a reply held for an away computer while the held writes are read stays: the older answer does not have it', async () => {
  const answer = await openedStream([]);
  frame('outbox', heldReply());
  await until(() => drawn(), 'the held reply');
  answer([]);
  await wait(200);
  expect(drawn()).toBe(true);
});

test.skipIf(!hasDom)('a held reply delivered while the held writes are read does not wait again', async () => {
  const asks: ((answer: OutboxView[] | null) => void)[] = [];
  (await openedStream(asks))([heldReply()]);
  await until(() => drawn(), 'the held reply');
  frame('hello', {});
  frame('machines', farMachines(2));
  await until(() => asks.length > 1, 'the read after a reconnect');
  frame('outbox', heldReply({ state: 'delivered' }));
  await until(() => !drawn(), 'the delivery');
  asks.at(-1)!([heldReply()]);
  await wait(200);
  expect(drawn()).toBe(false);
});

test.skipIf(!hasDom)('a notice dismissed while the held writes are read stays dismissed', async () => {
  const asks: ((answer: OutboxView[] | null) => void)[] = [];
  const lost = () => heldReply({ state: 'dropped', notice: { kind: 'not_delivered', at: '2026-12-23T10:01:00.000Z' } });
  (await openedStream(asks))([lost()]);
  await until(() => drawn(), 'the notice');
  frame('hello', {});
  frame('machines', farMachines(2));
  await until(() => asks.length > 1, 'the read after a reconnect');
  act(() => host!.querySelector<HTMLElement>('[data-outbox-dismiss]')!.click());
  await until(() => !drawn(), 'the notice to go');
  asks.at(-1)!([lost()]);
  await wait(200);
  expect(drawn()).toBe(false);
});

test.skipIf(!hasDom)('a read of the held writes that fails is made again at the next news of a linked computer, and one that lands is not', async () => {
  const asks: ((answer: OutboxView[] | null) => void)[] = [];
  await openedStream(asks);
  for (const answer of asks) answer(null);
  await wait(200);
  const failed = asks.length;
  frame('machines', farMachines(2));
  await until(() => asks.length === failed + 1, 'the read again');
  asks.at(-1)!([heldReply()]);
  await until(() => drawn(), 'the held reply');
  frame('machines', farMachines(3));
  await wait(200);
  expect(asks.length).toBe(failed + 1);
});
