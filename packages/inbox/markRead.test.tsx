/**
 * Mark read and the Send that skips, as the window draws them (design record
 * "inbox-mark-read", approved 2026-10-11): the whole window (InboxApp) over a
 * REAL Inbox server in a temp data dir (its own process,
 * tests/helpers/inbox-dom-server.ts), the window's fetches carried to it over
 * loopback. What is proved: the reply box's skip chip (Keep open by default
 * for words alone, skip once the Send carries a pick: approval
 * "inbox-words-only-reply"), the
 * header's Mark read button and its pressed "Read" state, `E` and `Z`, the
 * Undo toast, the warning (with Reply) when an agent is stopped on the
 * thread, the row's hover action, that the person's own action never
 * reorders the list while the thread stays open, and that one Send is one
 * reply when one session wrote the thread.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import './testing/smartGroups';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { InboxListSection, InboxQuestion } from '@plannotator/core/inbox-types';
import { inboxStillOpenRevise } from '@plannotator/core/inbox-questions';
import { resetListGroupsForTests } from './listGroups';
import { hover } from './testing/tooltip';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');

/** The real Inbox, in its own process: happy-dom's Response cannot be served from this one. */
const SERVER_SCRIPT = resolve(import.meta.dir, '../../tests/helpers/inbox-dom-server.ts');

let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
/** One seeded project per test: the window keeps the first server session it saw, so every test shares one server. */
type World = {
  project: string;
  stopped: string;
  waiting: string;
  mixed: string;
  update: string;
  same: string;
  sameUpdate: string;
  picked: string;
  pickedUpdate: string;
  filed: string;
  attachment: string;
};
let worlds: World[] = [];
let ids: World = { project: '', stopped: '', waiting: '', mixed: '', update: '', same: '', sameUpdate: '', picked: '', pickedUpdate: '', filed: '', attachment: '' };
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let posted: { path: string; body: Record<string, unknown> }[] = [];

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

async function api<T>(path: string): Promise<T> {
  return JSON.parse((await loopback(path)).text) as T;
}

async function questionStates(threadId: string): Promise<{ state: string; answer: InboxQuestion['answer'] }[]> {
  const model = await api<{ thread: { messages: { questions?: InboxQuestion[] }[] } }>(`/api/inbox/threads/${threadId}`);
  return model.thread.messages.flatMap((m) => m.questions ?? []).map((q) => ({ state: q.state, answer: q.answer }));
}

async function serverSection(threadId: string): Promise<string | undefined> {
  const model = await api<{ sections: InboxListSection[] }>('/api/inbox/threads');
  return model.sections.find((s) => s.threads.some((t) => t.thread_id === threadId))?.id;
}

const TESTS = 16;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-markread-dom-')));
  // Never the real tailscale, never the real data dir.
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS)], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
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
  const started = JSON.parse(line.trim()) as { port: number; worlds: typeof worlds };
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
    if (method === 'POST') posted.push({ path, body: body ? JSON.parse(body) : {} });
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

function button(el: ParentNode, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.replace(/\s+/g, ' ').trim() === text);
  if (!found) throw new Error(`no button "${text}" in ${[...el.querySelectorAll('button')].map((b) => b.textContent?.trim()).join(' | ')}`);
  return found as HTMLButtonElement;
}

const sectionOfRow = (el: HTMLElement, threadId: string) =>
  el.querySelector(`.ib-listcol [data-row="${threadId}"]`)?.closest('[data-section-id]')?.getAttribute('data-section-id') ?? null;

const press = (key: string, target: EventTarget = document.body) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

// The read actions live in the thread header's ⋯ More (the owner, 2026-11-11), not as a button in the bar.
const more = (el: HTMLElement) => el.querySelector<HTMLElement>('section.ib-pane [data-thread-more]')!;
const READ_ITEMS = '[data-thread-read-item], [data-thread-unread-item]';
async function openMore(el: HTMLElement): Promise<HTMLElement> {
  await until(() => el.querySelector('section.ib-pane [data-thread-more]') !== null, 'the header ⋯');
  await act(async () => more(el).click());
  await until(() => document.querySelector('[data-thread-menu]') !== null, 'the ⋯ menu');
  return document.querySelector<HTMLElement>('[data-thread-menu]')!;
}
/** The ⋯ menu's read actions, by label (action labels, pinned on purpose); the menu shut again after. */
async function readItems(el: HTMLElement): Promise<string[]> {
  const labels = [...(await openMore(el)).querySelectorAll(READ_ITEMS)].map((item) => item.textContent?.trim() ?? '');
  await act(async () => more(el).click());
  await until(() => document.querySelector('[data-thread-menu]') === null, 'the ⋯ menu shut');
  return labels;
}
/** Whether the open thread (one whose questions wait) is marked read: its ⋯ offers Mark unread and no Mark read. */
const markedRead = async (el: HTMLElement) => {
  const items = await readItems(el);
  return items.includes('Mark unread') && !items.includes('Mark read');
};
/** Choose a read action in the ⋯ menu (`[data-thread-read-item]` and so on). */
async function chooseRead(el: HTMLElement, selector: string) {
  const item = (await openMore(el)).querySelector<HTMLElement>(selector)!;
  await act(async () => item.click());
}

function type(el: HTMLElement, words: string) {
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test.skipIf(!hasDom)('the reply box says what a Send does with the questions; after Skip them, a words-only Send skips them, and the row moves only after the thread is left', async () => {
  const el = await renderApp(`#thread=${ids.stopped}`);
  act(() => button(el, 'Reply').click());
  await settle();
  // The questions stay open unless the person says otherwise (approval "inbox-explicit-skip").
  const chip = el.querySelector('[data-skip-chip]') as HTMLElement;
  expect(chip.getAttribute('data-skip-chip')).toBe('keep');
  expect(chip.textContent).toContain('2 questions stay open');
  act(() => button(chip, 'Skip them').click());
  expect(el.querySelector('[data-skip-chip]')?.textContent).toContain('2 questions will be skipped');
  act(() => button(el.querySelector('[data-skip-chip]')!, 'Keep open').click());
  expect(el.querySelector('[data-skip-chip]')?.getAttribute('data-skip-chip')).toBe('keep');
  act(() => button(el.querySelector('[data-skip-chip]')!, 'Skip them').click());
  expect(el.querySelector('[data-skip-chip]')?.getAttribute('data-skip-chip')).toBe('skip');

  type(el, 'Redo the design.');
  act(() => button(el, 'Send').click());
  await until(() => el.querySelector('textarea:not([data-question-other])') === null, 'the Send');
  const reply = posted.find((p) => p.path.endsWith('/reply'))!;
  expect(reply.body).toMatchObject({ words: 'Redo the design.', questions: [] });
  expect((reply.body.skip as unknown[]).length).toBe(2);
  expect(reply.body.skip_unanswered).toBeUndefined();
  const questions = await questionStates(ids.stopped);
  expect(questions.map((q) => q.state)).toEqual(['sent', 'sent']);
  expect(questions.every((q) => q.answer?.skipped && q.answer.by_reply)).toBe(true);
  expect(await serverSection(ids.stopped)).toBe('sent');
  // While the thread stays open the row keeps its place; it moves when the person leaves.
  expect(sectionOfRow(el, ids.stopped)).toBe('stopped');
  act(() => (el.querySelector('.ib-phead [aria-label="Close the thread"]') as HTMLButtonElement).click());
  await until(() => sectionOfRow(el, ids.stopped) === 'sent', 'the row in Sent');
  // Sent sits below New since you looked, just above Quiet.
  const order = [...el.querySelectorAll('[data-section-id]')].map((g) => g.getAttribute('data-section-id'));
  expect(order.indexOf('sent')).toBeGreaterThan(order.indexOf('waiting'));
});

test.skipIf(!hasDom)('words only: Keep open by default; the Send leaves the questions open and tells the agent so', async () => {
  const el = await renderApp(`#thread=${ids.stopped}`);
  act(() => button(el, 'Reply').click());
  await settle();
  type(el, 'Thinking about it.');
  expect(el.querySelector('[data-skip-chip]')?.getAttribute('data-skip-chip')).toBe('keep');
  act(() => button(el, 'Send').click());
  await until(() => el.querySelector('textarea:not([data-question-other])') === null, 'the Send');
  expect(posted.find((p) => p.path.endsWith('/reply'))!.body.skip).toBeUndefined();
  expect((await questionStates(ids.stopped)).map((q) => q.state)).toEqual(['open', 'open']);
  const mine = await personMessages(ids.stopped);
  expect(mine.map((m) => m.body)).toEqual([
    `Thinking about it.\n\nNo questions answered yet; all 2 are still open. Don't re-ask them; the person will answer in the Inbox. ${inboxStillOpenRevise(2)}`,
  ]);
  // Nothing was answered: the thread still waits on the person.
  expect(await serverSection(ids.stopped)).toBe('stopped');
});

test.skipIf(!hasDom)('a pick never turns the default to skip (approval "inbox-explicit-skip"): the rest stay open and the agent is told so', async () => {
  const el = await renderApp(`#thread=${ids.stopped}`);
  act(() => button(el, 'Reply').click());
  await settle();
  expect(el.querySelector('[data-skip-chip]')?.getAttribute('data-skip-chip')).toBe('keep');
  // Pick the first question's first choice.
  act(() => (el.querySelector('fieldset[data-question-key] [data-question-option] input') as HTMLInputElement).click());
  await settle();
  await until(() => el.querySelector('[data-skip-chip]')?.textContent?.includes('1 question stays open') === true, 'the chip counts the other one');
  expect(el.querySelector('[data-skip-chip]')?.getAttribute('data-skip-chip')).toBe('keep');
  act(() => button(el, 'Send').click());
  await until(() => el.querySelector('textarea:not([data-question-other])') === null, 'the Send');
  const reply = posted.find((p) => p.path.endsWith('/reply'))!;
  expect(reply.body.skip).toBeUndefined();
  expect((await personMessages(ids.stopped))[0]!.body.split("\n")).toContain(
    "You have 1 other question open in this thread. It stays open; the person will answer it in the Inbox. Don't re-ask it. If your work changed it (new pictures, choices or words), ask the new version and put the old one's id in supersedes, so its card closes.",
  );
  expect((reply.body.questions as unknown[]).length).toBe(1);
  expect((await questionStates(ids.stopped)).map((q) => q.state)).toEqual(['sent', 'open']);
});

test.skipIf(!hasDom)('E marks the open thread read; a stopped thread warns with Reply; E is not taken while typing; Z undoes', async () => {
  const el = await renderApp(`#thread=${ids.stopped}`);
  // Opened, its questions still waiting: Mark read and Mark unread both (owner, 2026-11-25).
  expect(await readItems(el)).toEqual(['Mark read', 'Mark unread']);

  press('e');
  await until(() => posted.at(-1)?.path === `/api/inbox/threads/${ids.stopped}/read`, 'the Mark read');
  await until(() => markedRead(el), 'Mark unread alone in ⋯');
  // A thread marked read draws no bar of its own (the owner, 2026-12-01): the way back is ⋯'s Mark unread.
  expect(el.querySelector('section.ib-pane')!.textContent).not.toContain('It stays out of the top');
  const toast = document.querySelector('[data-inbox-toast]') as HTMLElement;
  expect(toast.querySelector('.ib-tlead')?.textContent).toBe('Marked read');
  expect(toast.querySelector('.ib-tdetail')?.textContent).toBe('Claude Code was stopped');
  expect(toast.querySelector('[data-toast-reply]')).not.toBeNull();
  // The window's live region says it once, as sentences (the toast itself is not a live region).
  await until(() => document.querySelector('[data-inbox-live]')?.textContent === 'Marked read. Claude Code was stopped. Press Z to undo.', 'the live region');
  expect(toast.getAttribute('role')).toBeNull();
  expect((await questionStates(ids.stopped)).map((q) => q.state)).toEqual(['closed', 'closed']);
  expect(await serverSection(ids.stopped)).toBe('quiet');
  // The row keeps its place while the thread is open.
  expect(sectionOfRow(el, ids.stopped)).toBe('stopped');

  act(() => button(el, 'Reply').click());
  await settle();
  const before = posted.length;
  press('e', el.querySelector('textarea:not([data-question-other])')!);
  await settle();
  expect(posted.length).toBe(before);
  act(() => (el.querySelector('[data-reply-close]') as HTMLButtonElement).click());

  press('z');
  await until(() => posted.at(-1)?.path === `/api/inbox/threads/${ids.stopped}/unread`, 'the undo');
  expect(await readItems(el)).toEqual(['Mark read', 'Mark unread']);
  expect(document.querySelector('[data-inbox-toast]')).toBeNull();
  expect((await questionStates(ids.stopped)).map((q) => q.state)).toEqual(['open', 'open']);
});

test.skipIf(!hasDom)('the header has no full-screen or read button; ⋯ More (which holds Mark read and Archive) sits beside the close at the right, only the hairline before it', async () => {
  // Owner, 2026-10-16: "the archive button needs to move next to the close button."
  // The hairline is approval "inbox-thread-artifacts" (2026-10-23): icons at the right, then | and the close.
  // ⋯ More (the copy menu) after Archive is design record "inbox-copy-message", option B (2026-10-28).
  const el = await renderApp(`#thread=${ids.stopped}`);
  await until(() => el.querySelector('section.ib-pane .ib-phead [data-thread-more]') !== null, 'the header');
  const head = el.querySelector('section.ib-pane .ib-phead')!;
  const buttons = [...head.querySelectorAll('button')];
  const more = head.querySelector('[data-thread-more]')!;
  const close = head.querySelector('button[aria-label="Close the thread"]');
  // DOM order is the tab order. A desktop beside the list: Archive is in ⋯ More, the hairline, then the close last.
  // Node identity as a boolean: a failing toBe on happy-dom nodes runs out of memory.
  expect(head.querySelector('[data-full-in]')).toBeNull();
  expect(head.querySelector('.ib-readbtn')).toBeNull();
  expect(head.querySelector('[data-archive]')).toBeNull();
  expect(more.previousElementSibling?.getAttribute('aria-label')).not.toBe('Archive the thread');
  expect(close !== null).toBe(true);
  expect(buttons.at(-1) === close).toBe(true);
  expect(more.nextElementSibling?.className).toBe('ib-vsep');
  expect(more.nextElementSibling?.nextElementSibling === close).toBe(true);
  expect(head.querySelectorAll('.ib-vsep').length).toBe(1);
});

test.skipIf(!hasDom)('the toast Undo moves a Mark read back; on a thread marked read ⋯ has no Move back, and its Mark unread brings the thread back to the top', async () => {
  const el = await renderApp(`#thread=${ids.stopped}`);
  const last = () => posted.at(-1)?.path;
  const read = `/api/inbox/threads/${ids.stopped}/read`;
  const unread = `/api/inbox/threads/${ids.stopped}/unread`;
  await chooseRead(el, '[data-thread-read-item]');
  await until(() => document.querySelector('[data-toast-undo]') !== null && last() === read, 'the toast');
  act(() => (document.querySelector('[data-toast-undo]') as HTMLButtonElement).click());
  await until(() => last() === unread, 'Undo');
  await until(async () => !(await markedRead(el)), 'Mark read in ⋯ after Undo');
  expect(await serverSection(ids.stopped)).toBe('stopped');

  await chooseRead(el, '[data-thread-read-item]');
  await until(() => last() === read, 'Read');
  await until(() => markedRead(el), 'Mark unread alone in ⋯');
  expect(await readItems(el)).toEqual(['Mark unread']);
  await chooseRead(el, '[data-thread-unread-item]');
  await until(() => last() === `/api/inbox/threads/${ids.stopped}/mark-unread`, 'Mark unread');
  // Mark unread closes the open thread once its write is back. Wait for it: left for later, that close empties the
  // next test's address, and its thread never opens.
  await until(() => el.querySelector('section.ib-pane') === null, 'the thread closed');
  // The Mark read no longer stands: its questions reopen and the thread is back on top.
  await until(async () => (await serverSection(ids.stopped)) === 'stopped', 'back in Stopped');
  expect((await questionStates(ids.stopped)).map((q) => q.state)).toEqual(['open', 'open']);
}, 15_000);

test.skipIf(!hasDom)("the toast's × closes it early and drops its Undo: Z no longer undoes, and focus goes back where it was", async () => {
  // Owner, 2026-10-20: "a way to grab toasts to swipe remove them or way to clear a toast manually".
  const el = await renderApp(`#thread=${ids.stopped}`);
  await until(() => el.querySelector('section.ib-pane [data-thread-more]') !== null, 'the header');
  more(el).focus();
  await chooseRead(el, '[data-thread-read-item]');
  await until(() => document.querySelector('[data-toast-dismiss]') !== null && posted.at(-1)?.path === `/api/inbox/threads/${ids.stopped}/read`, 'the toast');
  // The menu hands focus back to its ⋯.
  await until(() => document.activeElement === more(el), 'focus back on ⋯');
  const close = document.querySelector('[data-toast-dismiss]') as HTMLButtonElement;
  expect(close.getAttribute('aria-label')).toBe('Dismiss');
  // Tabbed onto the ×, then pressed: the toast goes, focus returns to the ⋯ that marked it read (never the page body).
  act(() => close.focus());
  act(() => close.click());
  expect(document.querySelector('[data-inbox-toast]')).toBeNull();
  expectFocusOn(more(el), 'the thread ⋯ button');
  // Closing never undoes, and Z has nothing left to undo.
  const before = posted.length;
  press('z');
  await settle();
  expect(posted.length).toBe(before);
  expect(await serverSection(ids.stopped)).toBe('quiet');
});

test.skipIf(!hasDom)('the row hover action marks read without opening the thread, in place; after a tidy the Quiet row says Read', async () => {
  const el = await renderApp(`#project=${ids.project}`);
  // The row draws its hover actions while the pointer is on it (rowParts.tsx `RowWithAction`).
  hover(el.querySelector(`[data-row="${ids.waiting}"] [data-thread-id]`)!);
  const action = el.querySelector(`[data-row="${ids.waiting}"] [data-row-mark-read]`) as HTMLButtonElement;
  expect(action.getAttribute('aria-label')).toStartWith('Mark read: ');
  const subject = action.getAttribute('aria-label')!.replace(/^Mark read: /, '');
  act(() => action.click());
  await until(() => document.querySelector('[data-inbox-toast]') !== null, 'the toast');
  expect(window.location.hash).toBe(`#project=${ids.project}`);
  // The list holds still (approval "inbox-list-view", R7): the row stays in Waiting, not bold, Quiet as it was.
  await until(() => el.querySelector(`[data-row="${ids.waiting}"] [data-row-mark-unread]`) !== null || el.querySelector(`[data-row="${ids.waiting}"] [data-thread-id]:not(.ib-u)`) !== null, 'the row read in place');
  expect(sectionOfRow(el, ids.waiting)).toBe('waiting');
  expect(el.querySelector(`[data-row="${ids.waiting}"] [data-thread-id]`)!.classList.contains('ib-u')).toBe(false);
  expect(el.querySelector('[data-section-id="quiet"]')).toBeNull();
  // A plain toast that names the row, which has not moved: no warning, no Reply.
  const toast = document.querySelector('[data-inbox-toast]') as HTMLElement;
  expect(toast.querySelector('.ib-tlead')?.textContent).toBe('Marked read');
  expect(toast.textContent).toContain(subject);
  expect(toast.textContent).not.toContain('Moved to Quiet');
  expect(toast.querySelector('[data-toast-reply]')).toBeNull();
  // The tidy (the list's title refreshes it): the row takes its place in folded Quiet.
  act(() => (el.querySelector('[data-list-refresh]') as HTMLButtonElement).click());
  await until(() => el.querySelector('[data-section-id="quiet"] .ib-n')?.textContent === '1', 'the row in Quiet');
  expect(sectionOfRow(el, ids.waiting)).toBeNull();
  // Quiet is folded: open it, and the row says why it is there, with no action of its own.
  act(() => (el.querySelector('[data-section-id="quiet"] .ib-band') as HTMLButtonElement).click());
  expect(el.querySelector(`[data-row="${ids.waiting}"] .ib-c .ib-cs`)?.textContent).toBe('Read');
  expect(el.querySelector(`[data-row="${ids.waiting}"] [data-row-mark-read]`)).toBeNull();
});

test.skipIf(!hasDom)('with another thread open, marking a row read names that row, never words that read as the open thread', async () => {
  const el = await renderApp(`#thread=${ids.stopped}`);
  await until(() => el.querySelector(`[data-row="${ids.waiting}"] [data-thread-id]`) !== null, 'the row');
  hover(el.querySelector(`[data-row="${ids.waiting}"] [data-thread-id]`)!);
  await until(() => el.querySelector(`[data-row="${ids.waiting}"] [data-row-mark-read]`) !== null, 'the row action');
  // The row action names its row: "Mark read: <subject>".
  const subject = el.querySelector(`[data-row="${ids.waiting}"] [data-row-mark-read]`)?.getAttribute('aria-label')?.replace(/^Mark read: /, '');
  expect(subject).toBeTruthy();
  const toastSays = () => {
    const toast = document.querySelector('[data-inbox-toast]');
    return toast ? [toast.querySelector('.ib-tlead')?.textContent, toast.querySelector('.ib-tdetail')?.textContent] : null;
  };

  // The row's hover action.
  act(() => (el.querySelector(`[data-row="${ids.waiting}"] [data-row-mark-read]`) as HTMLButtonElement).click());
  await until(() => toastSays() !== null, 'the toast');
  expect(posted.at(-1)!.path).toBe(`/api/inbox/threads/${ids.waiting}/read`);
  expect(toastSays()).toEqual(['Marked read', `“${subject}”`]);
  // The open thread was not marked.
  expect(await markedRead(el)).toBe(false);
  press('z');
  await until(() => posted.at(-1)!.path === `/api/inbox/threads/${ids.waiting}/unread` && toastSays() === null, 'Undo');

  // E on the row the keyboard is on says the same.
  const rowButton = el.querySelector(`.ib-listcol [data-row="${ids.waiting}"] button:not([data-row-mark-read])`) as HTMLButtonElement;
  act(() => rowButton.focus());
  press('e', rowButton);
  await until(() => toastSays() !== null, 'the toast after E');
  expect(posted.at(-1)!.path).toBe(`/api/inbox/threads/${ids.waiting}/read`);
  expect(toastSays()).toEqual(['Marked read', `“${subject}”`]);
});

test.skipIf(!hasDom)("the warning toast's Reply moves the thread back and opens the reply box", async () => {
  const el = await renderApp(`#thread=${ids.stopped}`);
  await chooseRead(el, '[data-thread-read-item]');
  await until(() => document.querySelector('[data-toast-reply]') !== null, 'the warning toast');
  act(() => (document.querySelector('[data-toast-reply]') as HTMLButtonElement).click());
  await until(() => el.querySelector('textarea:not([data-question-other])') !== null, 'the reply box');
  expect(posted.at(-1)!.path).toBe(`/api/inbox/threads/${ids.stopped}/unread`);
  expect((await questionStates(ids.stopped)).map((q) => q.state)).toEqual(['open', 'open']);
});

test.skipIf(!hasDom)('session A asked, session B posted a later update: the skip goes to A, the words reach B', async () => {
  const el = await renderApp(`#thread=${ids.mixed}`);
  act(() => button(el, 'Reply').click());
  await settle();
  act(() => button(el.querySelector('[data-skip-chip]')!, 'Skip it').click());
  type(el, 'Thanks, carry on.');
  act(() => button(el, 'Send').click());
  await until(() => el.querySelector('textarea:not([data-question-other])') === null, 'the Send');
  const replies = posted.filter((p) => p.path.endsWith('/reply'));
  expect(replies.map((p) => p.path)).toEqual([`/api/inbox/messages/${ids.mixed}/reply`, `/api/inbox/messages/${ids.update}/reply`]);
  expect(replies[0]!.body).toMatchObject({ words: '', skip: [{ key: expect.any(String) }] });
  expect(replies[1]!.body).toMatchObject({ words: 'Thanks, carry on.', questions: [] });
  // On the server: the words are a reply to B's message, which is what hands them to B's session.
  const model = await api<{ thread: { messages: { author: { kind: string }; reply_to: string | null; body: string }[] } }>(`/api/inbox/threads/${ids.mixed}`);
  const words = model.thread.messages.find((m) => m.author.kind === 'person' && m.body.includes('Thanks, carry on.'))!;
  expect(words.reply_to).toBe(ids.update);
  expect((await questionStates(ids.mixed)).map((q) => q.state)).toEqual(['sent']);
});

type ThreadMessages = { thread: { messages: { id: string; author: { kind: string }; reply_to: string | null; body: string }[] } };
const personMessages = async (threadId: string) =>
  (await api<ThreadMessages>(`/api/inbox/threads/${threadId}`)).thread.messages.filter((m) => m.author.kind === 'person');

test.skipIf(!hasDom)('one session asked, then posted a later update: a words-only Send after Skip it is ONE reply, carrying the skip and the words', async () => {
  const el = await renderApp(`#thread=${ids.same}`);
  act(() => button(el, 'Reply').click());
  await settle();
  expect(el.querySelector('[data-skip-chip]')?.textContent).toContain('1 question stays open');
  act(() => button(el.querySelector('[data-skip-chip]')!, 'Skip it').click());
  expect(el.querySelector('[data-skip-chip]')?.textContent).toContain('1 question will be skipped');
  type(el, 'Ship it as it is.');
  act(() => button(el, 'Send').click());
  await until(() => el.querySelector('textarea:not([data-question-other])') === null, 'the Send');
  const replies = posted.filter((p) => p.path.endsWith('/reply'));
  expect(replies.map((p) => p.path)).toEqual([`/api/inbox/messages/${ids.same}/reply`]);
  expect(replies[0]!.body).toMatchObject({ words: 'Ship it as it is.', questions: [], skip: [{ key: expect.any(String) }] });
  // On the server: one person message, the skip and the words together.
  const mine = await personMessages(ids.same);
  expect(mine).toHaveLength(1);
  expect(mine[0]!.reply_to).toBe(ids.same);
  expect(mine[0]!.body).toStartWith('Skipped 1 question.');
  expect(mine[0]!.body).toContain('Ship it as it is.');
  expect((await questionStates(ids.same)).map((q) => q.state)).toEqual(['sent']);
});

test.skipIf(!hasDom)('one session, a pick waiting: a picks-only Send is one reply to the message asked, with no words', async () => {
  const el = await renderApp(`#thread=${ids.picked}`);
  act(() => button(el.querySelector('.ib-pfoot') as HTMLElement, 'Send').click());
  await until(() => posted.some((p) => p.path.endsWith('/reply')) && el.querySelector('.ib-pfoot button[disabled]') === null, 'the Send');
  await settle();
  const replies = posted.filter((p) => p.path.endsWith('/reply'));
  expect(replies.map((p) => p.path)).toEqual([`/api/inbox/messages/${ids.picked}/reply`]);
  expect(replies[0]!.body).toMatchObject({ words: '' });
  expect(replies[0]!.body.skip).toBeUndefined();
  expect((replies[0]!.body.questions as unknown[]).length).toBe(1);
  expect(await personMessages(ids.picked)).toHaveLength(1);
  expect((await questionStates(ids.picked)).map((q) => q.state)).toEqual(['sent']);
});

test.skipIf(!hasDom)('one session, words only (Keep open by default): the words alone go to the latest message, the question stays open', async () => {
  const el = await renderApp(`#thread=${ids.same}`);
  act(() => button(el, 'Reply').click());
  await settle();
  expect(el.querySelector('[data-skip-chip]')?.getAttribute('data-skip-chip')).toBe('keep');
  type(el, 'Still deciding.');
  act(() => button(el, 'Send').click());
  await until(() => el.querySelector('textarea:not([data-question-other])') === null, 'the Send');
  const replies = posted.filter((p) => p.path.endsWith('/reply'));
  expect(replies.map((p) => p.path)).toEqual([`/api/inbox/messages/${ids.sameUpdate}/reply`]);
  expect(replies[0]!.body).toMatchObject({ words: 'Still deciding.', questions: [] });
  expect(replies[0]!.body.skip).toBeUndefined();
  expect((await questionStates(ids.same)).map((q) => q.state)).toEqual(['open']);
  // The reply the session gets (on its update) still says its question is open.
  const mine = await personMessages(ids.same);
  expect(mine.map((m) => [m.reply_to, m.body])).toEqual([
    [ids.sameUpdate, `Still deciding.\n\nNo question answered yet; it is still open. Don't re-ask it; the person will answer in the Inbox. ${inboxStillOpenRevise(1)}`],
  ]);
});

test.skipIf(!hasDom)('two sessions, words only (Keep open by default): the words go to B, and B is told nothing about A\'s questions', async () => {
  const el = await renderApp(`#thread=${ids.mixed}`);
  act(() => button(el, 'Reply').click());
  await settle();
  expect(el.querySelector('[data-skip-chip]')?.getAttribute('data-skip-chip')).toBe('keep');
  type(el, 'Thanks, carry on.');
  act(() => button(el, 'Send').click());
  await until(() => el.querySelector('textarea:not([data-question-other])') === null, 'the Send');
  const replies = posted.filter((p) => p.path.endsWith('/reply'));
  expect(replies.map((p) => p.path)).toEqual([`/api/inbox/messages/${ids.update}/reply`]);
  const mine = await personMessages(ids.mixed);
  expect(mine.map((m) => [m.reply_to, m.body])).toEqual([[ids.update, 'Thanks, carry on.']]);
  expect((await questionStates(ids.mixed)).map((q) => q.state)).toEqual(['open']);
});

test.skipIf(!hasDom)('with a file open beside the thread, E stands down in the viewer and on the page; aimed at the thread it still marks read', async () => {
  const el = await renderApp(`#thread=${ids.filed}&file=${ids.attachment}`);
  await until(() => el.querySelector('.ib-view') !== null, 'the file viewer');
  const inViewer = el.querySelector('.ib-view button') as HTMLButtonElement;
  press('e', inViewer);
  press('e');
  await settle();
  expect(posted.filter((p) => p.path.endsWith('/read'))).toEqual([]);
  // A key aimed at the thread pane is the thread's.
  press('e', el.querySelector('section.ib-pane [data-thread-more]')!);
  await until(() => posted.some((p) => p.path === `/api/inbox/threads/${ids.filed}/read`), 'the Mark read');
  // Z inside the viewer does not undo.
  press('z', el.querySelector('.ib-view button')!);
  await settle();
  expect(posted.some((p) => p.path.endsWith('/unread'))).toBe(false);
});
