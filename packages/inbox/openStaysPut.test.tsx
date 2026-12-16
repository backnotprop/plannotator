/**
 * The row you open stays put (design record "inbox-open-stays-put", variant
 * B, approved 2026-10-12): the whole window (InboxApp) over a REAL Inbox in a
 * temp data dir (its own process, tests/helpers/inbox-dom-server.ts with its
 * plain agent news). What is proved: opening a "New since you looked" row
 * unbolds it where it is, with focus kept on it; opening a second row moves
 * nothing; closing the thread settles the list a beat later (at once under
 * reduced motion, with no animation), and focus goes to the row now in the
 * opened row's slot, never to the page; an agent's message that arrived while
 * reading stays behind "N new · Show" after the close until Show; and where
 * the thread covers the list (a phone), Back shows the list as it was left
 * and it settles while the next thread covers it.
 *
 * The slide itself (its frames) is proved in a real browser by
 * tests/e2e/inbox-open-stays-put.spec.ts; happy-dom lays nothing out.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from 'bun:test';
import './testing/smartGroups';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { MARK_READ_LOOK_WAIT_MS } from './markRead';
import { PHONE_QUERY } from './phone';
import { rowInSlot, SETTLE_AFTER_SIDEBAR_MS, SETTLE_BEAT_MS, SHOW_LIT_AFTER_SLIDE_MS, SHOW_LIT_MS } from './settle';
import { resetListGroupsForTests } from './listGroups';
import { hover } from './testing/tooltip';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');

const SERVER_SCRIPT = resolve(import.meta.dir, '../../tests/helpers/inbox-dom-server.ts');

// A test that runs past bun's 5 s default makes bun kill "dangling" processes, which takes the shared Inbox
// (spawned in beforeAll) down with it, so every later test fails on "the list". Each `until` gives up on its own
// within about 5 s and names what it waited for; the room here lets it.
setDefaultTimeout(30_000);

type World = { project: string; news: string[] };
let child: ReturnType<typeof Bun.spawn> | null = null;
let childOut: ReadableStreamDefaultReader<Uint8Array> | null = null;
let port = 0;
let worlds: World[] = [];
let world: World = { project: '', news: [] };
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let savedMatchMedia: typeof window.matchMedia;
/** The window's event stream, which the test fires by hand (the stream itself is not needed). */
let pokeStream: (() => void) | null = null;
let posted: string[] = [];
/** The same, once the Inbox answered them. */
let answered: string[] = [];
/** The JSON bodies the window posted, with their paths. */
let postedBodies: { path: string; body: Record<string, unknown> }[] = [];
/** While set, the window's looks (`POST …/seen`) wait for it before they reach the Inbox. */
let seenGate: Promise<void> | null = null;
/** The window's list reads (`GET /api/inbox/threads?…`): how many it asked for. */
let listAsked = 0;
/**
 * Which of them (by the order asked) the window has taken: marked a macrotask after the answer is handed back, so
 * the read's own chain (the answer parsed, the latest list set) has run by then.
 */
let listTaken: number[] = [];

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

async function serverSection(threadId: string): Promise<string | undefined> {
  const model = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
  return model.sections.find((s) => s.threads.some((t) => t.thread_id === threadId))?.id;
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

/** An agent writes while the person reads (the server's stdin). */
async function agentSends(body: string, reply_to?: string): Promise<string> {
  (child!.stdin as import('bun').FileSink).write(`${JSON.stringify({ send: { project: world.project, session: 'ses_late', body, ...(reply_to ? { reply_to } : {}) } })}\n`);
  (child!.stdin as import('bun').FileSink).flush();
  return (JSON.parse(await readLine()) as { sent: string }).sent;
}

const TESTS = 23;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-staysput-dom-')));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS), 'news'], {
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

/** What the window's media queries answer in this test. */
let media = { phone: false, reduce: false };

beforeEach(() => {
  if (!hasDom) return;
  world = worlds.shift()!;
  media = { phone: false, reduce: false };
  savedFetch = globalThis.fetch;
  posted = [];
  answered = [];
  postedBodies = [];
  seenGate = null;
  listAsked = 0;
  listTaken = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'POST') {
      posted.push(String(input));
      postedBodies.push({ path: String(input), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
      if (seenGate && String(input).endsWith('/seen')) await seenGate;
    }
    const listRead = (init?.method ?? 'GET') === 'GET' && String(input).split('?')[0] === '/api/inbox/threads';
    const asked = listRead ? ++listAsked : 0;
    const answer = await loopback(String(input), init?.method ?? 'GET', init?.body ? String(init.body) : undefined);
    if ((init?.method ?? 'GET') === 'POST') answered.push(String(input));
    // This test's own list (a read answered after its test ended never marks the next test's).
    const taken = listTaken;
    if (listRead) setTimeout(() => taken.push(asked), 0);
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
      if (type === 'record') pokeStream = () => listener({ data: '' } as MessageEvent<string>);
    }
    close() {}
  };
  savedMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === PHONE_QUERY ? media.phone : query.includes('prefers-reduced-motion: reduce') ? media.reduce : false,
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
  restoreBeat?.();
  act(() => root?.unmount());
  host?.remove();
  // Which groups are closed is kept for the page (listGroups.ts): each test starts with Quiet and Snoozed closed.
  resetListGroupsForTests();
  root = null;
  host = null;
  pokeStream = null;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
  window.matchMedia = savedMatchMedia;
});

async function wait(ms: number) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await wait(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function renderApp(hash: string): Promise<HTMLElement> {
  window.location.hash = hash;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => host!.querySelector('.ib-lbody [data-thread-id]') !== null, 'the list');
  return host;
}

const rowOf = (el: HTMLElement, id: string) => el.querySelector<HTMLElement>(`.ib-listcol .ib-lbody [data-thread-id="${id}"]`);
const sectionOfRow = (el: HTMLElement, id: string) => rowOf(el, id)?.closest('[data-section-id]')?.getAttribute('data-section-id') ?? null;
/** The thread ids in the order the list shows them. */
const order = (el: HTMLElement) => [...el.querySelectorAll('.ib-listcol .ib-lbody [data-thread-id]')].map((r) => r.getAttribute('data-thread-id')!);

/** Open a row the way a keyboard does: focus it, then press it. */
async function openRow(el: HTMLElement, id: string, looked: 'quiet' | null = 'quiet') {
  const row = rowOf(el, id)!;
  act(() => {
    row.focus();
    row.click();
  });
  await until(() => el.querySelector('section.ib-pane') !== null && window.location.hash.includes(id), `the thread ${id}`);
  // The look is recorded and the list read again.
  if (looked) await until(async () => (await serverSection(id)) === looked, 'the look on the server');
  await wait(120);
}

/** Close the thread with the keyboard (Escape). */
function closeThread() {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

/** Puts the real clearTimeout back after `holdBeat` (also after a test that failed before its beat ended). */
let restoreBeat: (() => void) | null = null;

/**
 * Runs `close` with the settle's beat held (App.tsx: the close sets a timer of SETTLE_BEAT_MS, or
 * SETTLE_AFTER_SIDEBAR_MS, before the rows settle), so the test reads the list inside the beat however slow the
 * runner is. `end()` lets the beat run out, as the timer would, unless the window cleared it.
 */
function holdBeat(close: () => void): { end: () => Promise<void> } {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const held = new Map<unknown, () => void>();
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== SETTLE_BEAT_MS && ms !== SETTLE_AFTER_SIDEBAR_MS) return realSet(fn, ms, ...rest);
    const id = { heldBeat: held.size + 1 };
    held.set(id, () => fn(...rest));
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: unknown) => {
    if (held.delete(id)) return;
    return realClear(id as ReturnType<typeof setTimeout>);
  }) as typeof clearTimeout;
  restoreBeat = () => {
    globalThis.clearTimeout = realClear;
    restoreBeat = null;
  };
  try {
    close();
  } finally {
    globalThis.setTimeout = realSet;
  }
  // The close started the beat (a timer, not an immediate settle).
  expect(held.size).toBeGreaterThan(0);
  return {
    end: async () => {
      const due = [...held.values()];
      held.clear();
      restoreBeat?.();
      await act(async () => {
        for (const run of due) run();
      });
    },
  };
}

/** A mouse or a finger lands (the window's last way of acting becomes a pointer). */
function pointerDown(target: EventTarget = document.body) {
  act(() => {
    target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
}

/**
 * A mouse click: a pointer down, then a click that counts one click. (`el.click()` counts none,
 * which is how a screen reader presses a control.)
 */
function mouseClick(el: HTMLElement) {
  pointerDown(el);
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  });
}

test.skipIf(!hasDom)('opening a New row unbolds it where it is, keeps it selected and keeps focus on it', async () => {
  const el = await renderApp(`#project=${world.project}`);
  // By id, never by position: rows written in the same millisecond order by id.
  const first = world.news[0]!;
  expect(sectionOfRow(el, first)).toBe('new');
  expect(rowOf(el, first)!.classList.contains('ib-u')).toBe(true);
  const before = order(el);
  await openRow(el, first);
  // On the server the look moved it to Quiet; on screen it has not moved.
  expect(sectionOfRow(el, first)).toBe('new');
  expect(order(el)).toEqual(before);
  const row = rowOf(el, first)!;
  expect(row.classList.contains('ib-u')).toBe(false);
  expect(row.getAttribute('aria-current')).toBe('true');
  expectFocusOn(row, 'the opened row');
});

test.skipIf(!hasDom)('opening a second row while one is open moves nothing; closing settles both, and focus goes to the row now in the slot', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const [first, second] = world.news;
  const before = order(el);
  await openRow(el, first!);
  await openRow(el, second!);
  expect(order(el)).toEqual(before);
  expect(sectionOfRow(el, first!)).toBe('new');
  expect(rowOf(el, first!)!.classList.contains('ib-u')).toBe(false);

  // The beat is held while the test looks: on a slow runner a real 20 ms wait could outlast it.
  const beat = holdBeat(closeThread);
  // The list widened; the rows wait out the beat, and focus is on the closed row.
  await wait(20);
  expect(el.querySelector('section.ib-pane')).toBeNull();
  expect(order(el)).toEqual(before);
  expectFocusOn(rowOf(el, second!), 'the closed row');
  // Then the beat ends and they settle: both read rows leave for folded Quiet.
  await beat.end();
  await until(() => rowOf(el, first!) === null && rowOf(el, second!) === null, 'the settle');
  expect(el.querySelector('[data-section-id="quiet"] .ib-n')?.textContent).toBe('2');
  // Focus is never dropped to the page: the row that now sits in the closed row's slot has it.
  // (The next row on screen, else the one before: which rows follow depends on ids when times tie.)
  const slot = rowInSlot(before, second!, (id) => rowOf(el, id) !== null)!;
  expect(slot).toBeTruthy();
  expectFocusOn(rowOf(el, slot), "the row in the closed row's slot");
});

test.skipIf(!hasDom)("an agent's message that arrives while reading stays behind Show after the close; Show brings it in", async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  await openRow(el, first);
  const late = await agentSends('A late note from the agent.');
  act(() => pokeStream!());
  await until(() => el.querySelector('[data-inbox-notice]') !== null, 'the "1 new" notice');
  expect(el.querySelector('[data-inbox-notice]')!.textContent).toMatch(/^New from .+: “/);
  expect(rowOf(el, late)).toBeNull();

  closeThread();
  await wait(SETTLE_BEAT_MS + 60);
  await until(() => rowOf(el, first) === null, 'the settle');
  // Closing settled only the person's own read: the agent's message still waits.
  expect(rowOf(el, late)).toBeNull();
  expect(el.querySelector('[data-inbox-notice]')!.textContent).toMatch(/^New from .+: “/);

  // Show from the keyboard: its line goes away, and focus goes to the row it brought in, not to the page.
  const notice = el.querySelector('[data-inbox-notice]') as HTMLButtonElement;
  act(() => {
    notice.focus();
    notice.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    notice.click();
  });
  await until(() => rowOf(el, late) !== null, 'Show');
  expect(sectionOfRow(el, late)).toBe('new');
  expect(el.querySelector('[data-inbox-notice]')).toBeNull();
  expectFocusOn(rowOf(el, late), 'the row Show brought in');
});

// Show's brief light (design record "inbox-polish", item 6): the rows Show
// brings in light up where they land, once they have slid into place, and
// nothing else does; the light comes off after it fades. A thread's close
// settles without it.
test.skipIf(!hasDom)('Show lights exactly the rows it brought in, after they slid into place, and the light comes off', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  const moved = world.news[2]!;
  await openRow(el, first);
  const late = await agentSends('A late note from the agent.');
  const reply = await agentSends('One more thing on this one.', moved);
  expect(reply).toBeTruthy();
  act(() => pokeStream!());
  await until(() => el.querySelector('[data-inbox-notice]')?.textContent?.startsWith('1 new thread, 1 reply') === true, 'the "1 new thread, 1 reply" notice');
  const lit = () => [...el.querySelectorAll('.ib-listcol [data-thread-id][data-lit]')].map((r) => r.getAttribute('data-thread-id')!).sort();

  // A close settles the person's own read and lights nothing.
  closeThread();
  await wait(SETTLE_BEAT_MS + 60);
  await until(() => rowOf(el, first) === null, 'the settle');
  await wait(SHOW_LIT_AFTER_SLIDE_MS + 60);
  expect(lit()).toEqual([]);

  const before = order(el);
  mouseClick(el.querySelector('[data-inbox-notice]') as HTMLButtonElement);
  await until(() => rowOf(el, late) !== null, 'Show');
  // Not while the rows slide; then the new row and the row the agent wrote in, and no row that stayed as it was.
  expect(lit()).toEqual([]);
  await wait(SHOW_LIT_AFTER_SLIDE_MS + 60);
  expect(lit()).toEqual([late, moved].sort());
  expect(order(el).filter((id) => before.includes(id) && id !== moved).every((id) => !lit().includes(id))).toBe(true);
  await wait(SHOW_LIT_MS);
  expect(lit()).toEqual([]);
// Its own time: the test waits out the light (about 5 s), right at the default 5 s limit. Over it, the runner killed
// the Inbox this whole file shares, and every test after it failed waiting for a list.
}, 15_000);

// The failure this guards (design record "inbox-new-in-open-thread", the
// /seen race): the look sent when a thread opens marked the thread seen up to
// whatever the server held when it took the look, so a message that landed
// between the window's read and the look was marked seen without being shown.
// The look now carries `through_seq`, the newest agent message of the read.
test.skipIf(!hasDom)('the look sent on open covers the newest agent message the window read, and an arrival after it stays unseen', async () => {
  const first = world.news[0]!;
  // The thread holds two agent messages before the person opens it.
  await agentSends('A follow-up before you looked.', first);
  const read = JSON.parse((await loopback(`/api/inbox/threads/${first}`)).text) as { thread: { messages: { seq: number; author: { kind: string } }[] } };
  const newest = Math.max(...read.thread.messages.filter((m) => m.author.kind === 'agent').map((m) => m.seq));
  const el = await renderApp(`#project=${world.project}`);
  await openRow(el, first);
  const looks = postedBodies.filter((p) => p.path.startsWith(`/api/inbox/threads/${first}/seen`));
  expect(looks.length).toBe(1);
  expect(looks[0]!.body.through_seq).toBe(newest);

  // An agent message lands in the open thread: drawn, but not shown long enough to count (happy-dom lays
  // nothing out), so the store keeps it unseen and the list's "N new" never names the open thread.
  const arrival = await agentSends('Arrived while you read.', first);
  act(() => pokeStream!());
  await until(() => el.querySelector(`[data-message-article="${arrival}"]`) !== null, 'the arrival in the thread');
  await wait(1300);
  expect(await serverSection(first)).toBe('new');
  expect(el.querySelector('[data-inbox-notice]')).toBeNull();
  expect(postedBodies.filter((p) => p.path.startsWith(`/api/inbox/threads/${first}/seen`)).length).toBe(1);
});

test.skipIf(!hasDom)('under reduced motion the close settles at once, with nothing animated', async () => {
  media.reduce = true;
  const animate = HTMLElement.prototype.animate;
  let animations = 0;
  HTMLElement.prototype.animate = function (...args: Parameters<typeof animate>) {
    animations += 1;
    return animate ? animate.apply(this, args) : ({ cancel() {} } as Animation);
  };
  try {
    const el = await renderApp(`#project=${world.project}`);
    const first = world.news[0]!;
    await openRow(el, first);
    closeThread();
    // No beat: the list is settled in the same commit as the close.
    expect(rowOf(el, first)).toBeNull();
    expect(document.activeElement && document.activeElement !== document.body).toBe(true);
    expect(animations).toBe(0);
  } finally {
    HTMLElement.prototype.animate = animate;
  }
});

test.skipIf(!hasDom)('a phone: Back shows the list as it was left, and it settles while the next thread covers it', async () => {
  media.phone = true;
  const el = await renderApp(`#project=${world.project}`);
  const [first, second] = world.news;
  const before = order(el);
  await openRow(el, first!);
  // Back from the keyboard (Escape).
  closeThread();
  await until(() => el.querySelector('section.ib-pane') === null, 'Back');
  await wait(SETTLE_BEAT_MS + 60);
  // As left: the row read is in place, no longer bold, with focus on it.
  expect(order(el)).toEqual(before);
  expect(rowOf(el, first!)!.classList.contains('ib-u')).toBe(false);
  expectFocusOn(rowOf(el, first!), 'the row read');
  act(() => (document.activeElement as HTMLElement).blur());

  await openRow(el, second!);
  // Behind the thread the list caught up: the first read row went to Quiet; the one opened kept its place.
  expect(rowOf(el, first!)).toBeNull();
  expect(sectionOfRow(el, second!)).toBe('new');
  // A tap on Back: the list as left, and no row is handed focus (nothing the person did not choose).
  // (A real phone hides the list under the thread, which takes focus off the row opened; happy-dom does not.)
  act(() => (document.activeElement as HTMLElement | null)?.blur?.());
  mouseClick(el.querySelector('section.ib-pane [data-phone-back]') as HTMLButtonElement);
  await until(() => el.querySelector('section.ib-pane') === null, 'Back');
  expect(sectionOfRow(el, second!)).toBe('new');
  expect(document.activeElement?.closest('[data-thread-id]') ?? null).toBeNull();
});

// The failure this guards (App.tsx, Back over a covered list, archiveLeave.ts `leftOnBack`): a thread archived while
// it covered the list (from another tab, or by its agent) left its row behind after Back, since Back only settled a
// thread the latest list still had, and an open thread's row never leaves on a record.
test.skipIf(!hasDom)('a phone: the open thread archived elsewhere; Back shows the list without its row, nothing else moved', async () => {
  media.phone = true;
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  const before = order(el);
  await openRow(el, first);
  // Another tab archives it (the same Inbox), and this window hears of it and reads the list again. (The plain
  // `/api/inbox/threads` keeps an archived thread in Quiet; the window's own read, `archived=exclude`, drops it.)
  await inboxApi.resolve(first, true);
  const askedBefore = listAsked;
  act(() => pokeStream!());
  await until(() => listTaken.some((asked) => asked > askedBefore), 'the list read after the archive');
  // The open thread's row stays while it is open, though the list read no longer has it.
  expect(rowOf(el, first)).not.toBeNull();
  // The phone's own Back (‹). Nothing reads the list between the tap and the check below: Back itself took the row
  // out, not a later list read (which would also drop it, the thread being closed by then).
  const takenAtBack = listTaken.length;
  act(() => (document.activeElement as HTMLElement | null)?.blur?.());
  mouseClick(el.querySelector('section.ib-pane [data-phone-back]') as HTMLButtonElement);
  await until(() => el.querySelector('section.ib-pane') === null, 'Back');
  expect(listTaken.length).toBe(takenAtBack);
  expect(rowOf(el, first)).toBeNull();
  expect(order(el)).toEqual(before.filter((id) => id !== first));
  expect(el.querySelector('.ib-lbody [data-row][data-archived]')).toBeNull();
});

test.skipIf(!hasDom)('after a mouse close the window hands no row focus, and E marks nothing the person did not choose', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  await openRow(el, first);
  // A row that waits on the person (a question), so Mark read would apply to it.
  const asked = await agentSends('One question:\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::');
  act(() => pokeStream!());
  await until(() => el.querySelector('[data-inbox-notice]') !== null, 'the "1 new" notice');
  mouseClick(el.querySelector('[data-inbox-notice]') as HTMLButtonElement);
  await until(() => rowOf(el, asked) !== null, 'Show');
  mouseClick(el.querySelector('section.ib-pane [aria-label="Close the thread"]') as HTMLButtonElement);
  await wait(SETTLE_BEAT_MS + 120);
  await until(() => rowOf(el, first) === null, 'the settle');
  expect(document.activeElement?.closest('[data-thread-id]') ?? null).toBeNull();
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
  });
  await wait(150);
  expect(posted.filter((path) => path.endsWith('/read'))).toEqual([]);
});

test.skipIf(!hasDom)('Mark read inside an open thread: the toast says the row will move, and it moves when the list settles', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  await openRow(el, first);
  // A question from an agent waits on the person: Mark read writes, and the row waits for the settle.
  const asked = await agentSends('One question:\n\n:::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::');
  act(() => pokeStream!());
  await until(() => el.querySelector('[data-inbox-notice]') !== null, 'the "1 new" notice');
  act(() => (el.querySelector('[data-inbox-notice]') as HTMLButtonElement).click());
  await until(() => rowOf(el, asked) !== null, 'Show');
  await openRow(el, asked, null);
  await until(async () => (await headerReads(el)).includes('Mark read'), 'Mark read');
  const markRead = (await moreMenu(el)).querySelector<HTMLElement>('[data-thread-read-item]')!;
  act(() => markRead.click());
  await until(() => document.querySelector('[data-inbox-toast]') !== null, 'the toast');
  expect(document.querySelector('[data-inbox-toast]')!.textContent).toContain('Moves to Quiet');
  // Unlike a seen update held in New (below), this one is written: its question closes on the server.
  expect(posted).toContain(`/api/inbox/threads/${asked}/read`);
  expect(sectionOfRow(el, asked)).toBe('waiting');
  closeThread();
  await wait(SETTLE_BEAT_MS + 60);
  await until(() => rowOf(el, asked) === null, 'the settle');
});

// A plain update the person opened: the look puts it in Quiet on the server, but the list holds it in New
// while a thread is open. Mark read stays on it there (the row menu, E) and moves the row to Quiet now; the
// row's hover action is Mark unread, and the header's ⋯ offers it (the owner, 2026-11-02: "I opened it. I still
// want the ability to mark it unread").
// The row draws its hover actions while the pointer is on it (rowParts.tsx `RowWithAction`): each look goes there first.
const pointAt = (el: HTMLElement, id: string) => {
  const row = el.querySelector(`.ib-lbody [data-row="${id}"] [data-thread-id]`);
  if (row) hover(row);
};
const hoverAction = (el: HTMLElement, id: string) => (pointAt(el, id), el.querySelector<HTMLButtonElement>(`.ib-lbody [data-row="${id}"] [data-row-mark-read]`));
const hoverUnread = (el: HTMLElement, id: string) => (pointAt(el, id), el.querySelector<HTMLButtonElement>(`.ib-lbody [data-row="${id}"] [data-row-mark-unread]`));
/** The row's own hover action, by its name (an action label, pinned on purpose), or null when it has none. */
const hoverLabel = (el: HTMLElement, id: string) => {
  pointAt(el, id);
  const own = el.querySelector(`.ib-lbody [data-row="${id}"] :is([data-row-mark-read], [data-row-mark-unread], [data-row-send-now], [data-row-unarchive])`);
  return own?.getAttribute('aria-label')?.replace(/:.*$/, '') ?? null;
};
const isBold = (el: HTMLElement, id: string) => rowOf(el, id)?.classList.contains('ib-u') ?? null;
/** Open the thread header's ⋯ More; the open menu. */
async function moreMenu(el: HTMLElement): Promise<HTMLElement> {
  const more = el.querySelector<HTMLElement>('section.ib-pane [data-thread-more]')!;
  await act(async () => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    more.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    more.click();
  });
  await until(() => document.querySelector('[data-thread-menu]') !== null, 'the ⋯ menu');
  return document.querySelector<HTMLElement>('[data-thread-menu]')!;
}
/** The read actions the header's ⋯ offers, by their labels (action labels, pinned on purpose); the menu shut again after. */
async function headerReads(el: HTMLElement): Promise<string[]> {
  if (!el.querySelector('section.ib-pane [data-thread-more]')) return [];
  const menu = await moreMenu(el);
  const labels = [...menu.querySelectorAll('[data-thread-read-item], [data-thread-unread-item]')].map((item) => item.textContent?.trim() ?? '');
  await act(async () => el.querySelector<HTMLElement>('section.ib-pane [data-thread-more]')!.click());
  await until(() => document.querySelector('[data-thread-menu]') === null, 'the ⋯ menu shut');
  return labels;
}
const quietCount = (el: HTMLElement) => el.querySelector('[data-section-id="quiet"] .ib-n')?.textContent ?? '0';
const toastEl = () => document.querySelector<HTMLElement>('[data-inbox-toast]');
const pressKey = (key: string) =>
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
async function rowMenu(el: HTMLElement, id: string) {
  await act(async () => {
    rowOf(el, id)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 200 }));
  });
  await until(() => document.querySelector('[data-row-menu]')?.getAttribute('data-row-menu') === id, 'the row menu');
  return [...document.querySelectorAll<HTMLElement>('[data-row-menu] [data-row-action]')].map((item) => item.getAttribute('data-row-action'));
}
async function closeMenu() {
  pressKey('Escape');
  await until(() => document.querySelector('[data-row-menu]') === null, 'the menu closed');
}
/** The row went to Quiet (folded, so off screen) now, with the toast that says so and nothing written. */
async function movedNow(el: HTMLElement, id: string, how: string) {
  await until(() => rowOf(el, id) === null, `${how}: the row moved to Quiet`);
  expect(quietCount(el)).toBe('1');
  expect(toastEl()?.textContent).toContain('Moved to Quiet');
  expect(toastEl()?.querySelector('[data-toast-undo]')).not.toBeNull();
}

test.skipIf(!hasDom)('a seen update held in New keeps Mark read in the row menu and E, each moving the row to Quiet now; its hover action and the header are Mark unread', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  const before = order(el);
  await openRow(el, first);
  // Quiet on the server, New on screen.
  expect(sectionOfRow(el, first)).toBe('new');
  expect(quietCount(el)).toBe('0');

  // The header: Mark unread in Mark read's place (the owner, 2026-11-02), as on the row.
  expect(await headerReads(el)).toContain('Mark unread');

  // E, then Z.
  pressKey('e');
  await movedNow(el, first, 'E');
  pressKey('z');
  await until(() => sectionOfRow(el, first) === 'new', 'Z');
  expect(order(el)).toEqual(before);

  // The row's hover action: the person read it, so it offers Mark unread, never Mark read.
  expect(hoverLabel(el, first)).toBe('Mark unread');

  // The row menu: both.
  const actions = await rowMenu(el, first);
  expect(actions).toContain('read');
  expect(actions).toContain('mark-unread');
  await act(async () => {
    document.querySelector<HTMLElement>('[data-row-menu] [data-row-action="read"]')!.click();
  });
  await movedNow(el, first, 'the row menu');

  // Nothing was written: the thread was already Quiet on the server.
  expect(posted.filter((path) => path.endsWith('/read') || path.endsWith('/unread'))).toEqual([]);
  expect(await serverSection(first)).toBe('quiet');
  // The close settles it where it already is.
  closeThread();
  await wait(SETTLE_BEAT_MS + 60);
  expect(rowOf(el, first)).toBeNull();
  expect(quietCount(el)).toBe('1');
});

test.skipIf(!hasDom)("the toast's Undo puts a held row back between the same neighbours, with another thread open", async () => {
  const el = await renderApp(`#project=${world.project}`);
  const [first, second] = world.news;
  const before = order(el);
  await openRow(el, first!);
  await openRow(el, second!);
  // The first row, read and held in New beside the second's thread: its hover action is Mark unread, its row menu
  // keeps Mark read.
  expect(sectionOfRow(el, first!)).toBe('new');
  expect(hoverLabel(el, first!)).toBe('Mark unread');
  expect(await rowMenu(el, first!)).toContain('read');
  await act(async () => {
    document.querySelector<HTMLElement>('[data-row-menu] [data-row-action="read"]')!.click();
  });
  await movedNow(el, first!, 'the row menu');
  // The open thread's row did not move.
  expect(sectionOfRow(el, second!)).toBe('new');
  act(() => toastEl()!.querySelector<HTMLButtonElement>('[data-toast-undo]')!.click());
  await until(() => sectionOfRow(el, first!) === 'new', 'Undo');
  expect(order(el)).toEqual(before);
  expect(toastEl()).toBeNull();
  // It came back to its place, not to the top.
  await until(() => document.querySelector('[data-inbox-live]')?.textContent === 'Moved back.', 'the live region');
  expect(quietCount(el)).toBe('0');
  // Back where it was, read: its hover action is still Mark unread.
  expect(hoverLabel(el, first!)).toBe('Mark unread');
});

test.skipIf(!hasDom)("the owner's report (2026-11-02): the open row and the row just left offer Mark unread on hover, from the moment the look goes out, and it sticks", async () => {
  const el = await renderApp(`#project=${world.project}`);
  const [first, second] = world.news;
  // The look waits: the server still has the thread New and unseen.
  let release: () => void = () => {};
  seenGate = new Promise<void>((done) => (release = done));
  await openRow(el, first!, null);
  await until(() => posted.some((path) => path.endsWith(`/threads/${first}/seen`)), 'the look sent');
  expect(await serverSection(first!)).toBe('new');
  // Drawn as looked at already: not bold, and the hover action is Mark unread (v0.28.45: Mark read).
  await until(() => hoverLabel(el, first!) === 'Mark unread', 'Mark unread on the open row');
  expect(hoverLabel(el, first!)).toBe('Mark unread');
  expect(isBold(el, first!)).toBe(false);
  // The header says the same (before: Mark read).
  expect(await headerReads(el)).toContain('Mark unread');
  release();
  seenGate = null;
  await until(async () => (await serverSection(first!)) === 'quiet', 'the look on the server');
  await wait(120);
  // The look landed and the list was read: still Mark unread, the row still held in New.
  expect(sectionOfRow(el, first!)).toBe('new');
  expect(hoverLabel(el, first!)).toBe('Mark unread');
  expect(await headerReads(el)).toContain('Mark unread');

  // Move to another thread: the row just left keeps Mark unread (v0.28.45: Mark read).
  await openRow(el, second!);
  expect(sectionOfRow(el, first!)).toBe('new');
  expect(hoverLabel(el, first!)).toBe('Mark unread');
  act(() => hoverUnread(el, first!)!.click());
  await until(() => posted.includes(`/api/inbox/threads/${first}/mark-unread`), 'the Mark unread write');
  // It sticks: bold in place, New on the server, the other thread still open; and after the list settles.
  await until(() => rowOf(el, first!)?.classList.contains('ib-u') === true, 'the row bold again');
  expect(await serverSection(first!)).toBe('new');
  expect(window.location.hash).toContain(second!);
  expect(hoverLabel(el, first!)).toBe('Mark read');
  closeThread();
  await wait(SETTLE_BEAT_MS + 120);
  expect(sectionOfRow(el, first!)).toBe('new');
  expect(isBold(el, first!)).toBe(true);
  expect(await serverSection(first!)).toBe('new');
}, 15_000);

test.skipIf(!hasDom)('Mark unread on the open row before its look lands waits for the look, so the look cannot read the thread again; the thread closes and stays unread', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  let release: () => void = () => {};
  seenGate = new Promise<void>((done) => (release = done));
  await openRow(el, first, null);
  await until(() => posted.some((path) => path.endsWith(`/threads/${first}/seen`)), 'the look sent');
  await until(() => hoverLabel(el, first) === 'Mark unread', 'Mark unread on the open row');
  act(() => hoverUnread(el, first)!.click());
  await wait(150);
  // Not written yet: the server would find the message new still and write nothing, then the look would read it.
  expect(posted).not.toContain(`/api/inbox/threads/${first}/mark-unread`);
  release();
  seenGate = null;
  await until(() => posted.includes(`/api/inbox/threads/${first}/mark-unread`), 'the Mark unread write');
  // The open thread closes (as the header's Mark unread does), so no later look reads it again.
  await until(() => !window.location.hash.includes('thread='), 'the thread to close');
  await until(() => toastEl()?.textContent?.includes('Marked unread') === true, 'the toast');
  await wait(SETTLE_BEAT_MS + 300);
  expect(await serverSection(first)).toBe('new');
  expect(sectionOfRow(el, first)).toBe('new');
  expect(isBold(el, first)).toBe(true);
  expect(posted.filter((path) => path.endsWith(`/threads/${first}/seen`)).length).toBe(1);
}, 15_000);

test.skipIf(!hasDom)('an agent writes to the row just left while another thread is open: its Mark unread finds it new already, and the row shows that (bold, Mark read), never a dead click', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const [first, second] = world.news;
  await openRow(el, first!);
  await openRow(el, second!);
  expect(hoverLabel(el, first!)).toBe('Mark unread');
  // The agent writes to the first thread: New on the server, while the held list keeps its row as drawn (read).
  await agentSends('One more thing: the search index is rebuilt.', first!);
  act(() => pokeStream!());
  await until(() => el.querySelector('[data-inbox-notice]') !== null, 'the "1 new" notice');
  expect(await serverSection(first!)).toBe('new');
  expect(isBold(el, first!)).toBe(false);
  expect(hoverLabel(el, first!)).toBe('Mark unread');
  act(() => hoverUnread(el, first!)!.click());
  await until(() => posted.includes(`/api/inbox/threads/${first}/mark-unread`), 'the Mark unread write');
  // Nothing to make unread: the row shows the server's state in place, bold, and offers Mark read, which works.
  await until(() => isBold(el, first!) === true && hoverLabel(el, first!) === 'Mark read', 'the row bold with Mark read');
  expect(toastEl()).toBeNull();
  expect(sectionOfRow(el, first!)).toBe('new');
  expect(window.location.hash).toContain(second!);
  act(() => hoverAction(el, first!)!.click());
  await until(() => posted.includes(`/api/inbox/threads/${first}/read`), 'the Mark read write');
  await until(() => toastEl()?.textContent?.includes('Marked read') === true, 'the Mark read toast');
}, 15_000);

test.skipIf(!hasDom)('a look slower than the wait: Mark unread tries once more when it lands, so the click is not lost', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  // The look reaches the Inbox only after Mark unread has given up waiting for it.
  let land: () => void = () => {};
  seenGate = new Promise<void>((done) => (land = done));
  await openRow(el, first, null);
  await until(() => posted.some((path) => path.endsWith(`/threads/${first}/seen`)), 'the look sent');
  await until(() => hoverLabel(el, first) === 'Mark unread', 'Mark unread on the open row');
  act(() => hoverUnread(el, first)!.click());
  // The first try finds nothing to make unread; the second, after the look, writes.
  const tries = (paths: string[]) => paths.filter((path) => path === `/api/inbox/threads/${first}/mark-unread`).length;
  await until(() => tries(answered) === 1, 'the first Mark unread answered');
  land();
  await until(() => tries(posted) === 2, 'the second Mark unread');
  await until(() => !window.location.hash.includes('thread='), 'the thread to close');
  await until(() => toastEl()?.textContent?.includes('Marked unread') === true, 'the toast');
  expect(await serverSection(first)).toBe('new');
}, 15_000);

test.skipIf(!hasDom)('opening A then B before either look lands keeps both rows read on screen (no flash of A bold)', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const [first, second] = world.news;
  let release: () => void = () => {};
  seenGate = new Promise<void>((done) => (release = done));
  await openRow(el, first!, null);
  await until(() => posted.some((path) => path.endsWith(`/threads/${first}/seen`)), 'the first look sent');
  await openRow(el, second!, null);
  await until(() => posted.some((path) => path.endsWith(`/threads/${second}/seen`)), 'the second look sent');
  // Both looks on their way: both rows read as looked at.
  expect(isBold(el, first!)).toBe(false);
  expect(hoverLabel(el, first!)).toBe('Mark unread');
  expect(isBold(el, second!)).toBe(false);
  release();
  seenGate = null;
  await until(async () => (await serverSection(first!)) === 'quiet' && (await serverSection(second!)) === 'quiet', 'both looks on the server');
  await wait(150);
  expect(isBold(el, first!)).toBe(false);
  expect(hoverLabel(el, first!)).toBe('Mark unread');
}, 15_000);

test.skipIf(!hasDom)('E pressed before the look reaches the server takes the same way: it waits for the look, then moves the row now, writing nothing', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  let release: () => void = () => {};
  seenGate = new Promise<void>((done) => (release = done));
  await openRow(el, first, null);
  await until(() => posted.some((path) => path.endsWith(`/threads/${first}/seen`)), 'the look sent');
  // The look has not landed: the server still has it in New, unseen.
  expect(await serverSection(first)).toBe('new');
  // The header reads it as looked at already, as the row does: Mark unread. E stays Mark read's.
  expect(await headerReads(el)).toContain('Mark unread');
  pressKey('e');
  await wait(150);
  // Mark read waits for the look: nothing written, nothing moved yet.
  expect(posted.filter((path) => path.endsWith('/read'))).toEqual([]);
  expect(sectionOfRow(el, first)).toBe('new');
  release();
  seenGate = null;
  await movedNow(el, first, 'E after the look landed');
  expect(posted.filter((path) => path.endsWith('/read'))).toEqual([]);
  // Never marked read (no /read written): read by opening, so the header's ⋯ offers Mark unread.
  expect(await headerReads(el)).toEqual(['Mark unread']);
  expect(await serverSection(first)).toBe('quiet');
});

test.skipIf(!hasDom)('a look that never lands holds Mark read back only so long: past the wait, E writes as usual', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  // The look stalls: its request never answers.
  seenGate = new Promise<void>(() => {});
  await openRow(el, first, null);
  await until(() => posted.some((path) => path.endsWith(`/threads/${first}/seen`)), 'the look sent');
  pressKey('e');
  await wait(MARK_READ_LOOK_WAIT_MS / 2);
  expect(posted.filter((path) => path.endsWith('/read'))).toEqual([]);
  // Past the wait the thread is still New on the server: Mark read writes, and the row waits for the settle.
  await until(() => posted.includes(`/api/inbox/threads/${first}/read`), 'the Mark read write');
  await until(() => toastEl()?.textContent?.includes('Marked read') === true, 'the toast');
  expect(toastEl()!.textContent).toContain('Moves to Quiet');
  expect(sectionOfRow(el, first)).toBe('new');
  // Marked read: the header's ⋯ offers Mark unread alone, the way back to the top (no Move back, the owner, 2026-12-01).
  await until(async () => {
    const model = JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] };
    return (model.sections.flatMap((s) => s.threads).find((t) => t.thread_id === first)?.read_at ?? null) !== null;
  }, 'the Mark read on the server');
  expect(await headerReads(el)).toEqual(['Mark unread']);
}, 15_000);

test.skipIf(!hasDom)('a row already in Quiet offers no Mark read: not in the header, on hover, in the menu, nor E', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  await openRow(el, first);
  closeThread();
  await wait(SETTLE_BEAT_MS + 60);
  await until(() => rowOf(el, first) === null, 'the settle into Quiet');
  act(() => el.querySelector<HTMLButtonElement>('[data-section-id="quiet"] button.ib-band')!.click());
  await until(() => sectionOfRow(el, first) === 'quiet', 'Quiet unfolded');
  await openRow(el, first, null);
  // The header's ⋯ offers Mark unread (markRead.ts `canMarkUnread`), and no Mark read.
  expect(await headerReads(el)).toEqual(['Mark unread']);
  expect(hoverAction(el, first)).toBeNull();
  expect(await rowMenu(el, first)).not.toContain('read');
  await closeMenu();
  pressKey('e');
  await wait(150);
  expect(toastEl()).toBeNull();
  expect(sectionOfRow(el, first)).toBe('quiet');
  expect(posted.filter((path) => path.endsWith('/read'))).toEqual([]);
});

test.skipIf(!hasDom)('a screen reader closing the thread (a click with no pointer and no key before it) keeps focus on the row', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  await openRow(el, first);
  // The person used a mouse earlier; then their screen reader presses Close, which is a click counting none.
  pointerDown();
  act(() => (document.activeElement as HTMLElement | null)?.blur?.());
  act(() => (el.querySelector('section.ib-pane [aria-label="Close the thread"]') as HTMLButtonElement).click());
  await until(() => el.querySelector('section.ib-pane') === null, 'the close');
  expectFocusOn(rowOf(el, first), "the closed thread's row");
});

// Pins (approval "inbox-pinned-threads"): a pin is the person's own write on window furniture, so pinning
// the open thread from its header leaves the held list exactly as it is: its rows in their order, and the
// agent's news still waiting behind "N new".
test.skipIf(!hasDom)('pinning the open thread leaves the held row order and the "N new" line unchanged', async () => {
  const el = await renderApp(`#project=${world.project}`);
  const first = world.news[0]!;
  await openRow(el, first);
  const late = await agentSends('A late note while the thread is open.');
  act(() => pokeStream!());
  await until(() => el.querySelector('[data-inbox-notice]') !== null, 'the "1 new" notice');
  const held = order(el);
  const notice = el.querySelector('[data-inbox-notice]')!.textContent;
  expect(notice).toMatch(/^New from .+: “/);
  // Star thread from the header's ⋯ menu (Base UI opens on the pointer's press).
  const more = el.querySelector<HTMLElement>('[data-thread-more]')!;
  await act(async () => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    more.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    more.click();
  });
  await until(() => document.querySelector('[data-thread-pin-item]') !== null, 'the Star thread item');
  await act(async () => document.querySelector<HTMLElement>('[data-thread-pin-item]')!.click());
  await until(() => el.querySelector(`[data-pinned-row="${first}"]`) !== null, 'the pinned row');
  await wait(150);
  expect(order(el)).toEqual(held);
  expect(rowOf(el, late)).toBeNull();
  expect(el.querySelector('[data-inbox-notice]')!.textContent).toBe(notice);
});

// State 22 of the priority spec: a list held still with a thread open. An agent writing in a thread drawn in the
// person's Priority is news like any other: it waits behind "N new · Show", and the row stays drawn in Priority.
test.skipIf(!hasDom)("an agent's message in a Priority thread, while the list is held, waits behind Show; the row stays in Priority", async () => {
  const [first, added] = world.news as [string, string];
  const { serverSession } = JSON.parse((await loopback('/api/inbox/threads')).text) as { serverSession: string };
  expect((await loopback(`/api/inbox/threads/${added}/priority`, 'POST', JSON.stringify({ serverSession, priority: true }))).status).toBe(200);
  const el = await renderApp(`#project=${world.project}`);
  expect(sectionOfRow(el, added)).toBe('priority');
  await openRow(el, first);
  await agentSends('A late note in the Priority thread.', added);
  act(() => pokeStream!());
  await until(() => el.querySelector('[data-inbox-notice]') !== null, 'the "1 new" notice');
  expect(el.querySelector('[data-inbox-notice]')!.textContent).toMatch(/^.+ replied in “/);
  expect(sectionOfRow(el, added)).toBe('priority');

  closeThread();
  await wait(SETTLE_BEAT_MS + 60);
  await until(() => sectionOfRow(el, first) !== 'new', 'the settle');
  expect(sectionOfRow(el, added)).toBe('priority');
  expect(el.querySelector('[data-inbox-notice]')!.textContent).toMatch(/^.+ replied in “/);
  act(() => (el.querySelector('[data-inbox-notice]') as HTMLButtonElement).click());
  await until(() => el.querySelector('[data-inbox-notice]') === null, 'Show');
  expect(sectionOfRow(el, added)).toBe('priority');
});
