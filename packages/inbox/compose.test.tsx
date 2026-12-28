/**
 * Compose, as the window draws it (approval record "inbox-compose-to-agent"):
 * the whole window (InboxApp) over a REAL Inbox server in a temp data dir
 * (its own process, tests/helpers/inbox-dom-server.ts), the window's fetches
 * carried to it over loopback, and agent sessions made live by real bridge
 * polls with the registry's token. What is proved: with no live agent, Send
 * sends nothing and says so; Escape with words keeps them as a draft with no
 * question (approval "inbox-compose-escape-keeps"), and the toast's Reopen
 * brings it back as it was; an emptied compose keeps nothing; a kept draft
 * makes the sidebar's Drafts row and the Drafts page row; delete
 * has Undo; with a live session To is prefilled and Send starts the thread
 * addressed to it (the list row draws that agent, "To <agent>").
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
import type { InboxListSection } from '@plannotator/core/inbox-types';

import { NO_BROWSER } from '../../tests/helpers/no-browser';
import { expectFocusOn } from '../../tests/helpers/focus';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');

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
let posted: { path: string; body: Record<string, unknown> }[] = [];
/** When set, the server's answer to a compose Send (POST /api/inbox/messages) is this instead. */
let sendAnswer: { status: number; body: Record<string, unknown> } | null = null;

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
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-compose-dom-')));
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
    if (sendAnswer && method === 'POST' && path === '/api/inbox/messages') {
      return new Response(JSON.stringify(sendAnswer.body), { status: sendAnswer.status, headers: { 'Content-Type': 'application/json' } });
    }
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
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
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

async function renderApp(hash = '') {
  window.location.hash = hash;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => !!host!.querySelector('.ib-side [data-open-compose]'), 'the window');
  return host;
}

const dialog = () => document.querySelector('dialog[data-compose]') as HTMLDialogElement | null;

function type(words: string) {
  const text = dialog()!.querySelector('textarea') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const key = (k: string, extra: KeyboardEventInit = {}) =>
  act(() => {
    (dialog()!.querySelector('textarea') ?? dialog()!).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
  });

async function openCompose(el: HTMLElement) {
  act(() => (el.querySelector('.ib-side [data-open-compose]') as HTMLButtonElement).click());
  await until(() => !!dialog()?.querySelector('[data-compose-to]'), 'compose');
}

/** Pick `session` in To through the picker, as a person does (a plain New message opens with To empty). */
async function pickTo(session: string) {
  await until(() => dialog()!.querySelector('[data-compose-to]:not([data-loading])') !== null && dialog()!.querySelector('button[data-compose-to]') !== null, 'To loaded');
  act(() => (dialog()!.querySelector('button[data-compose-to]') as HTMLButtonElement).click());
  await until(() => dialog()!.querySelector(`[role="option"][data-compose-session="${session}"]`) !== null, `${session} in the picker`);
  act(() => (dialog()!.querySelector(`[role="option"][data-compose-session="${session}"]`) as HTMLElement).click());
  await until(() => dialog()!.querySelector(`[data-compose-to="${session}"]`) !== null, `To names ${session}`);
}

async function drafts(): Promise<{ id: string; body: string; status: string }[]> {
  return (JSON.parse((await loopback('/api/inbox/drafts')).text) as { drafts: { id: string; body: string; status: string }[] }).drafts;
}

test.skipIf(!hasDom)('no live agent: Send sends nothing and says so; Escape keeps the words as a draft with no question, Reopen brings them back, Delete draft and an emptied compose keep nothing', async () => {
  const el = await renderApp();
  await openCompose(el);
  await until(() => dialog()!.querySelector('[data-compose-to="none"]') !== null, 'the no-agent state');
  expect(dialog()!.querySelector('[data-compose-note="none"]')?.textContent).toContain('Nothing can be sent until one is.');
  // To is a line of text here, not a button: focus that started on To lands in the message.
  await until(() => document.activeElement === dialog()!.querySelector('textarea'), 'focus in the message');
  // Nothing written: no Save draft (an empty compose is never kept).
  expect(dialog()!.querySelector('[data-compose-save]')).toBeNull();
  // An empty compose closes at once, asking nothing.
  key('Escape');
  await until(() => dialog() === null, 'compose closed');

  await openCompose(el);
  await until(() => dialog()!.querySelector('[data-compose-to="none"]') !== null, 'the no-agent state');
  type('Rename the Quiet section to Done?');
  await until(() => chipInput().value === 'Quiet section', 'the chip named from the message');
  expect(dialog()!.querySelector('[data-compose-send]')?.getAttribute('aria-disabled')).toBe('true');
  key('Enter', { metaKey: true });
  await until(() => dialog()!.querySelector('[data-compose-error]') !== null, 'the error');
  expect(dialog()!.querySelector('[data-compose-error]')?.textContent).toBe('Nothing sent: no live agent is chosen. Save it as a draft.');
  expect(posted.some((p) => p.path === '/api/inbox/messages')).toBe(false);

  // One Escape leaves and keeps the words: nothing asks first.
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
  const kept = await drafts();
  expect(kept.map((d) => d.body)).toEqual(['Rename the Quiet section to Done?']);
  const toast = document.querySelector('[data-inbox-toast]')!;
  expect(toast.textContent).toContain('Draft saved');
  const reopen = toast.querySelector('[data-toast-action]') as HTMLButtonElement;
  expect(reopen.textContent).toBe('Reopen');
  // Reopen: the same draft, as it was.
  act(() => reopen.click());
  await until(() => dialog()?.querySelector('textarea') != null, 'compose reopened');
  expect((dialog()!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Rename the Quiet section to Done?');
  // Unchanged, it closes on Escape saving nothing new; Delete draft throws it away.
  act(() => (dialog()!.querySelector('[data-compose-delete]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'compose closed');
  await until(() => document.querySelector('[data-inbox-toast]')?.textContent?.includes('Draft saved') !== true, 'the delete toast');
  expect(await drafts()).toEqual([]);

  // Written, then emptied: Escape closes and keeps nothing.
  await openCompose(el);
  type('Never mind.');
  type('');
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
  expect(await drafts()).toEqual([]);
  // The Drafts row counts only the seeded world's unsent replies (a picked
  // question waits there), never the discarded message. Bun 1.3 passed a
  // failing `.toBeNull()` here when the element was too big to print.
  const { replies } = JSON.parse((await loopback('/api/inbox/drafts')).text) as { replies?: unknown[] };
  expect(el.querySelector('[data-drafts-nav] .ib-n')?.textContent ?? '0').toBe(String(replies?.length ?? 0));
});

test.skipIf(!hasDom)('Keep draft: the sidebar\'s Drafts row and the Drafts page list it, with no session state for no agent; delete has Undo', async () => {
  const el = await renderApp();
  await openCompose(el);
  type('Idea: group the list by session.');
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
  // The Drafts row counts the threads holding unsent work too (the world's picks not sent, approval "inbox-reply-drafts").
  const replies = (JSON.parse((await loopback('/api/inbox/drafts')).text) as { replies?: unknown[] }).replies?.length ?? 0;
  await until(() => el.querySelector('[data-drafts-nav]')?.textContent === `Drafts${1 + replies}`, 'the Drafts row');
  expect(document.querySelector('[data-inbox-toast]')?.textContent).toContain('It never sends itself');

  act(() => (el.querySelector('[data-drafts-nav]') as HTMLButtonElement).click());
  await until(() => el.querySelectorAll('[data-draft-id]').length === 1, 'the draft row');
  // The header is the name alone: no count and no description beside or under it.
  const page = el.querySelector('[data-drafts-page]')!;
  expect(page.querySelector('.ib-dh')?.textContent).toBe('Drafts');
  expect(page.querySelector('.ib-dh')?.nextElementSibling?.tagName).not.toBe('P');
  const row = el.querySelector('[data-draft-id]')!;
  // No agent: line 1 says so, and the row draws no session state ("No agent chosen" is gone).
  expect(row.getAttribute('data-draft-status')).toBe('none');
  expect(row.querySelector('[data-draft-chip]')).toBeNull();
  expect(row.textContent).not.toContain('No agent chosen');
  expect(row.textContent).toContain('Idea: group the list by session');

  // From the keyboard: the delete button has focus; with no other draft it goes to the Drafts heading, never the page.
  const del = row.querySelector('[data-draft-delete]') as HTMLButtonElement;
  act(() => del.focus());
  act(() => del.click());
  await until(() => el.querySelectorAll('[data-draft-id]').length === 0, 'the row gone');
  await until(() => document.activeElement === el.querySelector('[data-drafts-page] h1'), 'focus on the Drafts heading');
  expect(await drafts()).toEqual([]);
  act(() => (document.querySelector('[data-toast-undo]') as HTMLButtonElement).click());
  await until(() => el.querySelectorAll('[data-draft-id]').length === 1, 'the draft back');
  expect((await drafts()).map((d) => d.body)).toEqual(['Idea: group the list by session.']);
});

test.skipIf(!hasDom)('a live session: a draft saved with nobody in To reopens with To empty; picked, Send starts the thread addressed to it, and the draft it came from goes', async () => {
  await poll('ses_live_dom', 'claude-code', projects[0]!);
  const el = await renderApp('#drafts');
  await until(() => el.querySelectorAll('[data-draft-id]').length === 1, 'the draft row');
  await until(() => el.querySelector('[data-draft-id][data-draft-status="none"]') !== null, 'the draft with no agent');
  act(() => (el.querySelector('[data-draft-id] .ib-draft-open') as HTMLButtonElement).click());
  // Never filled by itself, though a session is live.
  await until(() => dialog()?.querySelector('[data-compose-to="choose"]:not([data-loading])') != null, 'To loaded, empty');
  expect(dialog()!.querySelector('[data-compose-send]')?.getAttribute('aria-disabled')).toBe('true');
  await pickTo('ses_live_dom');
  // With an agent chosen the footer has no status line (no "takes it as its next turn").
  expect(dialog()!.querySelector('[data-compose-status]')).toBeNull();
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'compose closed');
  const send = posted.find((p) => p.path === '/api/inbox/messages')!;
  expect(send.body).toMatchObject({ to: { host: 'claude-code', session: 'ses_live_dom' }, body: 'Idea: group the list by session.' });
  expect(typeof send.body.draft_id).toBe('string');
  expect(document.querySelector('[data-inbox-toast]')?.textContent).toContain('Sent to Claude Code');
  // One short line: the project, no trailing sentence; the live region still says the whole of it.
  const detail = document.querySelector('[data-inbox-toast] [data-toast-name]')?.textContent ?? '';
  expect(detail).toMatch(/^in \S/);
  expect(detail).not.toContain('next turn');
  await until(() => /^Sent to Claude Code in .+\. It takes it as its next turn\.$/.test(document.querySelector('[data-inbox-live]')?.textContent ?? ''), 'the live region says the whole sentence');
  // The row that opened it is gone: focus goes to the Drafts heading (no other draft), never the page.
  await until(() => document.activeElement === el.querySelector('[data-drafts-page] h1'), 'focus on the Drafts heading');
  expect(await drafts()).toEqual([]);
  // No message draft left: the Drafts row counts only the threads holding unsent work (none: no row).
  const replies = (JSON.parse((await loopback('/api/inbox/drafts')).text) as { replies?: unknown[] }).replies?.length ?? 0;
  await until(() => (el.querySelector('[data-drafts-nav]')?.textContent ?? 'Drafts0') === `Drafts${replies}`, 'the Drafts row without the message');
  const sections = (JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] }).sections;
  const row = sections.flatMap((s) => s.threads).find((t) => t.subject === 'Idea: group the list by session')!;
  expect(row).toMatchObject({ section: 'sent', addressee: { host: 'claude-code', session: 'ses_live_dom' } });
});

// The failure this guards (the owner, 2026-10-22: "I keep sending messages to
// the wrong agent in inbox, i think we need to leave the to: field empty."):
// To used to name the last session sent to, or the current project's, so a
// quick message went to whoever that was.
test.skipIf(!hasDom)('a plain New message opens with To empty and focus on To; Send is refused until an agent is picked; a draft and "Message <host>" keep the session they name', async () => {
  await poll('ses_empty_a', 'claude-code', projects[0]!);
  await poll('ses_empty_b', 'pi', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  const toButton = () => dialog()!.querySelector('button[data-compose-to]') as HTMLButtonElement;
  expectFocusOn(toButton(), 'To');
  await until(() => dialog()!.querySelector('[data-compose-to="choose"]:not([data-loading])') !== null, 'To loaded, empty');
  // Still empty once the live sessions are read, focus still on To.
  await new Promise((r) => setTimeout(r, 200));
  expect(toButton().getAttribute('data-compose-to')).toBe('choose');
  expect(toButton().getAttribute('aria-label')).toBe('To: choose an agent');
  expectFocusOn(toButton(), 'To, once sessions are read');
  // Pinned on purpose: the user-facing refusal while To is empty.
  expect(dialog()!.querySelector('[data-compose-status]')?.textContent).toBe('Choose an agent to send it.');
  expect(dialog()!.querySelector('[data-compose-send]')?.getAttribute('aria-disabled')).toBe('true');
  // Nothing written yet: Save draft is not offered (an empty compose is never kept).
  expect(dialog()!.querySelector('[data-compose-save]')).toBeNull();
  type('Look at the relay budget.');
  await until(() => dialog()!.querySelector('[data-compose-save]') !== null, 'Save draft once something is written');
  key('Enter', { metaKey: true });
  await until(() => dialog()!.querySelector('[data-compose-error]') !== null, 'the error');
  // Pinned on purpose: the user-facing refusal ⌘↵ gives while To is empty.
  expect(dialog()!.querySelector('[data-compose-error]')?.textContent).toBe('Nothing sent: choose a live agent first.');
  expect(posted.some((p) => p.path === '/api/inbox/messages')).toBe(false);
  // Escape in the picker with nobody picked: focus goes back to To.
  act(() => toButton().click());
  await until(() => dialog()!.querySelector('[data-compose-picker]') !== null, 'the picker');
  act(() => {
    (dialog()!.querySelector('[data-compose-picker] input') as HTMLInputElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await until(() => dialog()!.querySelector('[data-compose-picker]') === null, 'the picker closed');
  expectFocusOn(toButton(), 'To, after Escape in the picker');
  await pickTo('ses_empty_b');
  expectFocusOn(dialog()!.querySelector('textarea'), 'the message, after a pick');
  expect(dialog()!.querySelector('[data-compose-send]')?.hasAttribute('aria-disabled')).toBe(false);

  // Kept as a draft: reopened, it names the session it was for, focus in the message.
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
  act(() => (el.querySelector('[data-drafts-nav]') as HTMLButtonElement).click());
  await until(() => el.querySelector('[data-draft-id] .ib-draft-open') !== null, 'the draft row');
  act(() => (el.querySelector('[data-draft-id] .ib-draft-open') as HTMLButtonElement).click());
  await until(() => dialog()?.querySelector('[data-compose-to="ses_empty_b"]') != null, 'the draft keeps its To');
  expectFocusOn(dialog()!.querySelector('textarea'), 'the message of the reopened draft');
  act(() => (dialog()!.querySelector('[data-compose-delete]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'draft deleted');

  // The palette's "Message <host> in <project>": To names that session.
  act(() => (el.querySelector('[data-open-search]') as HTMLButtonElement).click());
  await until(() => document.querySelector('dialog[data-search-palette]') !== null, 'the palette');
  const input = document.querySelector('dialog[data-search-palette] input') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, 'claude');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await until(() => document.querySelector('[data-compose-action="message"]') !== null, 'the Message action');
  act(() => (document.querySelector('[data-compose-action="message"]') as HTMLElement).click());
  await until(() => dialog()?.querySelector('[data-compose-to="ses_empty_a"]') != null, 'To names the action\'s session');
  // The palette closing must not take focus back from the message.
  expectFocusOn(dialog()!.querySelector('textarea'), 'the message');
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
});

// The owner's own case: a message sent to session A; the next plain New
// message must not name A. The picker lists A first but highlights no row,
// so Enter there brings nothing back.
test.skipIf(!hasDom)('sent to session A, the next plain New message opens with To empty; the picker lists A first with no row highlighted, Enter picks nothing, an arrow highlights A', async () => {
  await poll('ses_owner_a', 'claude-code', projects[0]!);
  await poll('ses_owner_b', 'pi', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  await pickTo('ses_owner_a');
  type('First message to A.');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  expect(posted.find((p) => p.path === '/api/inbox/messages')!.body).toMatchObject({ to: { session: 'ses_owner_a' } });

  await openCompose(el);
  await until(() => dialog()!.querySelector('[data-compose-to]:not([data-loading])') !== null, 'To loaded');
  await new Promise((r) => setTimeout(r, 200));
  const toButton = dialog()!.querySelector('button[data-compose-to]') as HTMLButtonElement;
  expect(toButton.getAttribute('data-compose-to')).toBe('choose');

  act(() => toButton.click());
  await until(() => dialog()!.querySelector('[data-compose-picker] [role="option"]') !== null, 'the picker');
  const input = dialog()!.querySelector('[data-compose-picker] input') as HTMLInputElement;
  const options = () => [...dialog()!.querySelectorAll<HTMLElement>('[data-compose-picker] [role="option"]')];
  expect(options()[0]!.getAttribute('data-compose-session')).toBe('ses_owner_a');
  expect(options().some((o) => o.getAttribute('aria-selected') === 'true')).toBe(false);
  expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  const press = (k: string) =>
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    });
  press('Enter');
  expect(dialog()!.querySelector('[data-compose-picker]')).not.toBeNull();
  expect(toButton.getAttribute('data-compose-to')).toBe('choose');
  // An arrow key highlights the first row (A); Enter then picks it, by the person's choice.
  press('ArrowDown');
  expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
  expect(input.getAttribute('aria-activedescendant')).toBe(options()[0]!.id);
  press('Enter');
  await until(() => dialog()!.querySelector('[data-compose-to="ses_owner_a"]') !== null, 'A picked');
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
});

/** The ids of the list's rows on screen, by section. */
function rowsOnScreen(el: HTMLElement): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of el.querySelectorAll<HTMLElement>('.ib-listcol .ib-lbody [data-thread-id]')) {
    const section = r.closest('[data-section-id]')?.getAttribute('data-section-id') ?? '?';
    (out[section] ??= []).push(r.getAttribute('data-thread-id')!);
  }
  return out;
}

async function threadIdOf(subject: string): Promise<string> {
  const sections = (JSON.parse((await loopback('/api/inbox/threads?archived=exclude')).text) as { sections: InboxListSection[] }).sections;
  const row = sections.flatMap((s) => s.threads).find((t) => t.subject === subject);
  expect(row?.section).toBe('sent');
  return row!.thread_id;
}

// The failure this guards (the owner, 2026-10-16: "When I create a new thread
// and hit send, why doesn't it show up in the Sent list? I don't see it in the
// inbox list at all."): with a thread open the held list took no new row, so
// the thread the person had just started was nowhere in the list until they
// closed the thread they were reading.
test.skipIf(!hasDom)('Send with a thread open: the new thread is in the list at once, without "To Claude Code" (its icon says it), and the rows on screen keep their places', async () => {
  await poll('ses_sent_open', 'claude-code', projects[0]!);
  const el = await renderApp(`#thread=${seeded!.waiting}`);
  await until(() => el.querySelector('section.ib-pane') !== null && el.querySelector('.ib-listcol .ib-lbody [data-thread-id]') !== null, 'the thread and the list');
  const before = rowsOnScreen(el);
  await openCompose(el);
  await pickTo('ses_sent_open');
  type('Look at the flaky upload test while I read this.');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  const id = await threadIdOf('Look at the flaky upload test while I read this');
  await until(() => (rowsOnScreen(el).list ?? []).includes(id), 'the new row in the list');
  const row = el.querySelector<HTMLElement>(`.ib-listcol .ib-lbody [data-thread-id="${id}"]`)!;
  expect(row.textContent).not.toContain('To Claude Code');
  // The thread being read stays open, and every other row is where it was.
  expect(el.querySelector('section.ib-pane')).not.toBeNull();
  const after = rowsOnScreen(el);
  for (const [section, ids] of Object.entries(before)) expect((after[section] ?? []).filter((t) => t !== id)).toEqual(ids);
});

test.skipIf(!hasDom)('Send with no thread open: the new thread is in the list at once', async () => {
  await poll('ses_sent_list', 'claude-code', projects[0]!);
  const el = await renderApp();
  await until(() => el.querySelector('.ib-listcol .ib-lbody [data-thread-id]') !== null, 'the list');
  await openCompose(el);
  await pickTo('ses_sent_list');
  type('Draft the release notes for the paste fix.');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  const id = await threadIdOf('Draft the release notes for the paste fix');
  await until(() => (rowsOnScreen(el).list ?? []).includes(id), 'the new row in the list');
});

// The owner's note: after a New message the list gave no sign of where the new thread landed. The row lights as a
// row Show brings in does (data-lit), once it is drawn, and only that row.
test.skipIf(!hasDom)('Send lights the new thread\'s row once, and only it', async () => {
  await poll('ses_sent_lit', 'claude-code', projects[0]!);
  const el = await renderApp();
  await until(() => el.querySelector('.ib-listcol .ib-lbody [data-thread-id]') !== null, 'the list');
  const lit = () => [...el.querySelectorAll('.ib-listcol [data-thread-id][data-lit]')].map((r) => r.getAttribute('data-thread-id')!);
  expect(lit()).toEqual([]);
  await openCompose(el);
  await pickTo('ses_sent_lit');
  type('Check the lit row after a send.');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  const id = await threadIdOf('Check the lit row after a send');
  await until(() => lit().length > 0, 'the new row lit');
  expect(lit()).toEqual([id]);
  await until(() => lit().length === 0, 'the light off');
}, 20_000);

test.skipIf(!hasDom)('git too slow to tell the project (project_unresolved): the dialog stays with the words and says to press Send again', async () => {
  await poll('ses_live_dom', 'claude-code', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  await pickTo('ses_live_dom');
  type('Plan the retry budget.');
  sendAnswer = { status: 503, body: { code: 'project_unresolved', error: 'Could not tell which project /x belongs to: git did not answer in time. Nothing was sent or saved; try the same call again.' } };
  try {
    act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
    await until(() => dialog()!.querySelector('[data-compose-error]') !== null, 'the error');
  } finally {
    sendAnswer = null;
  }
  expect(dialog()!.querySelector('[data-compose-error]')!.textContent).toBe('Could not tell which project that session works in: git did not answer in time. Nothing was sent; press Send again.');
  expect((dialog()!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Plan the retry budget.');
  // Emptied, Escape closes keeping nothing (no draft left behind for the next test).
  type('');
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
});

test.skipIf(!hasDom)('the To picker: one line per session, a start time only where one project has two live sessions, and To names the agent and project', async () => {
  const other = join(dir!, 'other-project');
  mkdirSync(other, { recursive: true });
  await poll('ses_pair_a', 'claude-code', projects[0]!);
  await poll('ses_pair_b', 'pi', projects[0]!);
  await poll('ses_solo', 'claude-code', other);
  const el = await renderApp();
  await openCompose(el);
  await until(() => dialog()!.querySelector('[data-compose-to="choose"]:not([data-loading])') !== null, 'To loaded, empty');
  act(() => (dialog()!.querySelector('[data-compose-to]') as HTMLButtonElement).click());
  await until(() => dialog()!.querySelector('[data-compose-session="ses_solo"]') !== null, 'the picker');
  const option = (session: string) => dialog()!.querySelector(`[role="option"][data-compose-session="${session}"]`)!;
  // No project groups: the options sit straight in the listbox.
  expect(dialog()!.querySelector('[role="listbox"] [role="group"]')).toBeNull();
  expect(option('ses_solo').parentElement!.getAttribute('role')).toBe('listbox');
  // Two live sessions in one project: each names its start; the project with one does not.
  expect(option('ses_pair_a').querySelector('[data-compose-started]')).not.toBeNull();
  expect(option('ses_pair_b').querySelector('[data-compose-started]')).not.toBeNull();
  expect(option('ses_solo').querySelector('[data-compose-started]')).toBeNull();
  expect(option('ses_pair_a').getAttribute('aria-label')).toContain(', started ');
  expect(option('ses_solo').getAttribute('aria-label')).not.toContain('started');
  expect(option('ses_solo').getAttribute('aria-label')).toContain('Claude Code in other-project');
  // Pick the solo session: To names the agent and the project (the approved "Claude Code · plannotator").
  act(() => (option('ses_solo') as HTMLElement).click());
  await until(() => dialog()!.querySelector('[data-compose-to="ses_solo"]') !== null, 'To changed');
  const to = dialog()!.querySelector('[data-compose-to]')!;
  expect(to.querySelector('b')!.textContent).toBe('Claude Code');
  expect(to.querySelector('.ib-cp-tod')!.textContent).toBe('· other-project');
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
});

const chip = () => dialog()!.querySelector('[data-compose-thread-name]') as HTMLElement;
const chipInput = () => dialog()!.querySelector('[data-compose-thread-name] input') as HTMLInputElement;
const chipError = () => dialog()!.querySelector('[data-compose-thread-name-error]');
/** Type into the chip as a person does: focus, the value, the input event. */
function fillChip(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    chipInput().focus();
    setter.call(chipInput(), value);
    chipInput().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const blurChip = () => act(() => chipInput().blur());

test.skipIf(!hasDom)('the thread chip follows the message until typed in; typed, it stays; emptied, it follows again once focus leaves; a draft keeps only a typed name', async () => {
  await poll('ses_named', 'claude-code', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  await pickTo('ses_named');
  // Nothing written yet: an empty chip with its placeholder, right under To, before the message.
  expect(chip().getAttribute('data-compose-thread-name')).toBe('auto');
  expect(chip().hasAttribute('data-empty')).toBe(true);
  expect(chipInput().value).toBe('');
  expect(chipInput().placeholder).toBe('Name this thread');
  expect(dialog()!.querySelector('[data-compose-thread-row] .ib-cp-tol')!.textContent).toBe('Thread');
  expect(dialog()!.querySelector('[data-compose-subject]')).toBeNull();

  // It follows the message, a short name, live, marked as following (muted, and heard through aria-describedby).
  type('can you fix the paste bug in the reply box');
  await until(() => chipInput().value === 'Paste bug', 'the chip named from the message');
  expect(chip().hasAttribute('data-auto')).toBe(true);
  const described = () => chipInput().getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent).join(' ');
  expect(described()).toContain('Named from your message until you type here.');
  expect(chipInput().hasAttribute('title')).toBe(false);
  type('I want to explore what adding a board would look like. Kanban specifically.');
  await until(() => chipInput().value === 'Kanban board', 'the chip follows the message');
  // A bare question has nothing to name: the placeholder again, nothing invented.
  type('What do you think?');
  await until(() => chipInput().value === '', 'nothing to name');

  // Typed in, it is the person's: the message no longer moves it.
  type('I want to explore what adding a board would look like. Kanban specifically.');
  await until(() => chipInput().value === 'Kanban board', 'named again');
  fillChip('Board ideas');
  expect(chip().getAttribute('data-compose-thread-name')).toBe('edited');
  expect(chip().hasAttribute('data-auto')).toBe(false);
  expect(described()).toContain('Your name for the thread.');
  type('can you fix the paste bug in the reply box');
  await new Promise((r) => setTimeout(r, 400));
  expect(chipInput().value).toBe('Board ideas');

  // Emptied: empty while the caret is in it, then it follows the message again.
  fillChip('');
  await new Promise((r) => setTimeout(r, 300));
  expect(chipInput().value).toBe('');
  blurChip();
  await until(() => chipInput().value === 'Paste bug', 'following the message again');
  expect(chip().getAttribute('data-compose-thread-name')).toBe('auto');

  // A draft of a chip that follows the message keeps no name; reopened, it is worked out again.
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
  let saved = (JSON.parse((await loopback('/api/inbox/drafts')).text) as { drafts: { id: string; thread_name?: string }[] }).drafts;
  expect(saved.map((d) => d.thread_name)).toEqual([undefined]);
  act(() => (el.querySelector('[data-drafts-nav]') as HTMLButtonElement).click());
  await until(() => el.querySelectorAll('[data-draft-id]').length === 1, 'the draft row');
  act(() => (el.querySelector('[data-draft-id] .ib-draft-open') as HTMLButtonElement).click());
  await until(() => dialog()?.querySelector('[data-compose-to="ses_named"]') != null && chipInput()?.value === 'Paste bug', 'reopened, named from the message');

  // A typed name is kept by the draft, as typed.
  fillChip('Kanban board');
  key('Escape');
  await until(() => dialog() === null, 'compose closed');
  saved = (JSON.parse((await loopback('/api/inbox/drafts')).text) as { drafts: { id: string; thread_name?: string }[] }).drafts;
  expect(saved.map((d) => d.thread_name)).toEqual(['Kanban board']);
});

test.skipIf(!hasDom)('Send: a typed name goes as thread_name (checked first), the chip that follows the message as thread_name_auto; the row has either as its chip', async () => {
  await poll('ses_named', 'claude-code', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  await pickTo('ses_named');
  type('I want to explore what adding a board would look like. Kanban specifically.');
  await until(() => chipInput().value === 'Kanban board', 'named from the message');
  // Not a valid name: Send sends nothing and says why on the chip.
  fillChip('Kanban\u202eboard');
  posted = [];
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => chipError() !== null, 'the error on the chip');
  expect(chipError()!.textContent).toBe('Thread name must not contain bidirectional control characters.');
  expect(chip().hasAttribute('data-invalid')).toBe(true);
  expect(chipInput().getAttribute('aria-invalid')).toBe('true');
  expect(dialog()!.querySelector('[data-compose-error]')).toBeNull();
  expect(posted.some((p) => p.path === '/api/inbox/messages')).toBe(false);
  // Typing again clears it; ⌘↵ in the chip sends.
  fillChip('Kanban board');
  expect(chipError()).toBeNull();
  act(() => {
    chipInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
  });
  await until(() => dialog() === null, 'sent');
  let send = posted.find((p) => p.path === '/api/inbox/messages')!;
  expect(send.body.thread_name).toBe('Kanban board');
  expect(send.body.thread_name_auto).toBeUndefined();

  // The chip left as it was goes as compose's suggestion.
  await openCompose(el);
  await pickTo('ses_named');
  type('can you fix the paste bug in the reply box');
  await until(() => chipInput().value === 'Paste bug', 'named from the message');
  posted = [];
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  send = posted.find((p) => p.path === '/api/inbox/messages')!;
  expect(send.body).toMatchObject({ thread_name: 'Paste bug', thread_name_auto: true });

  const sections = (JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] }).sections;
  const rows = sections.flatMap((s) => s.threads);
  expect(rows.find((t) => t.subject === 'I want to explore what adding a board would look like')!.thread_name).toBe('Kanban board');
  expect(rows.find((t) => t.subject === 'can you fix the paste bug in the reply box')!.thread_name).toBe('Paste bug');
});

test.skipIf(!hasDom)('a typed name another open thread has: refused (409) and said on the chip; a suggestion another thread has is simply not used; the limit counts characters, not UTF-16 units', async () => {
  await poll('ses_taken', 'claude-code', projects[0]!);
  // An open thread of the project already has the name.
  const { serverSession } = JSON.parse((await loopback('/api/inbox/settings')).text) as { serverSession: string };
  const first = await loopback(
    '/api/inbox/messages',
    'POST',
    JSON.stringify({ serverSession, to: { session: 'ses_taken' }, body: 'Relay retry budget, five a minute.', idempotency_key: 'taken-1', thread_name: 'Relay budget' }),
  );
  expect(first.status).toBe(200);

  const el = await renderApp();
  await openCompose(el);
  await pickTo('ses_taken');
  // 130 emoji (260 UTF-16 units): kept to 120 characters, as the server counts them.
  fillChip('🎉'.repeat(130));
  expect([...chipInput().value].length).toBe(120);

  type('Another idea about the relay.');
  fillChip('relay  BUDGET');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => chipError() !== null, 'the refusal on the chip');
  expect(chipError()!.textContent).toContain('Another open thread in this project has this name.');
  // The Inbox's refusal names the thread that has it, so the way through is offered, with that thread's own name.
  expect(dialog()!.querySelector('[data-compose-thread-pill]')!.getAttribute('aria-label')).toBe('Relay budget, with Claude Code');
  expect(dialog()!.querySelector('[data-compose-thread-name-join]')).not.toBeNull();
  // With the way through it is an offer: the chip is marked, not as an error.
  expect(chip().hasAttribute('data-offer')).toBe(true);
  expect(chip().hasAttribute('data-invalid')).toBe(false);
  expect(dialog()!.querySelector('[data-compose-error]')).toBeNull();
  // Editing the name clears the mark and the message.
  fillChip('Relay budget v2');
  expect(chip().hasAttribute('data-offer')).toBe(false);
  expect(chipError()).toBeNull();
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');

  // A suggestion that is taken: the Send goes, the thread just has no name yet (its agent names it).
  await openCompose(el);
  await pickTo('ses_taken');
  type('Thinking about the relay budget again.');
  await until(() => chipInput().value === 'Relay budget', 'a taken suggestion');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent anyway');
  const rows = (JSON.parse((await loopback('/api/inbox/threads')).text) as { sections: InboxListSection[] }).sections.flatMap((s) => s.threads);
  expect(rows.find((t) => t.subject === 'Thinking about the relay budget again')!.thread_name ?? null).toBeNull();
});

test.skipIf(!hasDom)('dictation or a paste into the chip that cannot be a name is never cut short: it goes to the message, and the chip says so', async () => {
  await poll('ses_named', 'claude-code', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  await pickTo('ses_named');
  type('Kanban board idea.');
  await until(() => chipInput().value !== '', 'named');
  const before = chipInput().value;
  const paste = (text: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    Object.defineProperty(event, 'clipboardData', { value: { getData: (kind: string) => (kind === 'text/plain' ? text : ''), files: [], items: [], types: ['text/plain'] } });
    act(() => {
      chipInput().focus();
      chipInput().dispatchEvent(event);
    });
    return event;
  };
  // A dictated sentence far longer than a name: into the message, whole.
  const long = 'And the columns should follow every state a thread can be in, '.repeat(3).trim();
  const event = paste(long);
  expect(event.defaultPrevented).toBe(true);
  const text = dialog()!.querySelector('textarea') as HTMLTextAreaElement;
  await until(() => text.value === `Kanban board idea. ${long}`, 'the words in the message');
  expect(chipInput().value).toBe(before);
  expect(dialog()!.querySelector('[data-compose-thread-name-note]')!.textContent).toBe('Too long for a name, so it went into your message.');
  // A paste with a line break goes there too; a short one is the name's.
  paste('Line one\nline two');
  await until(() => text.value.endsWith('\nLine one\nline two'), 'the lines in the message');
  // A dictated sentence of eight words or more is a sentence, not a name, even when it would fit.
  expect(paste('this is a sentence the person said out loud').defaultPrevented).toBe(true);
  expect(paste('Short').defaultPrevented).toBe(false);
});

// A draft can carry a Board card; what regresses: the draft dropping it, so the later Send starts a thread the card
// never links.
test.skipIf(!hasDom)('a draft that carries a Board card keeps it: deleted and undone, then sent from Drafts, its thread is linked to the card', async () => {
  expect((await loopback('/api/inbox/settings', 'POST', JSON.stringify({ board: { on: true } }))).status).toBe(200);
  await loopback('/api/inbox/board/intro', 'POST', '{}');
  const project = (JSON.parse((await loopback('/api/inbox/projects')).text) as { projects: { id: string; root: string }[] }).projects[0]!;
  const made = JSON.parse((await loopback('/api/inbox/cards', 'POST', JSON.stringify({ project: project.id, title: 'Draft card link' }))).text) as { card: { id: string } };
  await poll('ses_draft_card', 'claude-code', project.root);
  const kept = { id: `drf_${'1'.repeat(26)}` };
  const saved = await loopback(`/api/inbox/drafts/${kept.id}`, 'POST', JSON.stringify({ body: 'Draft card link\n\nWhich of the two search modes?', to: { host: 'claude-code', session: 'ses_draft_card' }, project: { id: project.id, name: 'x', root: project.root }, files: [], base: null, card: { id: made.card.id, title: 'Draft card link' } }));
  expect(saved.status).toBe(200);
  const el = await renderApp();

  await until(() => el.querySelector('[data-drafts-nav]') !== null, 'Drafts');
  // Deleted from Drafts and brought back with Undo: it still names the card (review of #2248).
  act(() => (el.querySelector('[data-drafts-nav]') as HTMLButtonElement).click());
  await until(() => el.querySelector(`[data-draft-id="${kept.id}"]`) !== null, 'the draft row');
  act(() => (el.querySelector(`[data-draft-id="${kept.id}"] [data-draft-delete]`) as HTMLButtonElement).click());
  await until(() => el.querySelector(`[data-draft-id="${kept.id}"]`) === null, 'the row gone');
  act(() => (document.querySelector('[data-toast-undo]') as HTMLButtonElement).click());
  await until(() => el.querySelector(`[data-draft-id="${kept.id}"]`) !== null, 'the draft back');
  const restored = (await drafts()).find((d) => d.id === kept.id) as unknown as { card?: { id: string; title: string } };
  expect(restored.card).toEqual({ id: made.card.id, title: 'Draft card link' });

  // Later, from Drafts: the draft reopens naming the card, and its Send links the thread.
  act(() => (el.querySelector(`[data-draft-id="${kept.id}"] .ib-draft-open`) as HTMLButtonElement).click());
  await until(() => dialog()?.querySelector(`[data-compose-card="${made.card.id}"]`) != null, 'the draft names the card');
  await until(() => dialog()!.querySelector('[data-compose-to="ses_draft_card"]') !== null, 'To keeps the session');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  const thread = await threadIdOf('Draft card link');
  await until(async () => (JSON.parse((await loopback(`/api/inbox/cards/${made.card.id}`)).text) as { card: { threads: string[] } }).card.threads.includes(thread), 'the thread linked to the card');
  // A draft naming something that is not a card is refused, not kept with a broken link.
  const refused = await loopback(`/api/inbox/drafts/drf_${'0'.repeat(26)}`, 'POST', JSON.stringify({ body: 'x', base: null, card: { id: 'msg_x', title: 'x' } }));
  expect(refused.status).toBe(422);
  expect(JSON.parse(refused.text)).toMatchObject({ code: 'validation_error', field: 'card' });
});

// The Board chip (approval "inbox-compose-board-chip"). What regresses: the chip shown while the Board is off
// (it would ask an agent for cards the Board refuses), the request not reaching the server, the person's words
// changed, the choice forgotten, or the sent message unmarked.
const BOARD_CHOICE_KEY = 'plannotator-inbox-compose-board';
const boardChip = () => dialog()!.querySelector<HTMLButtonElement>('[data-compose-board]');

test.skipIf(!hasDom)('Board chip: none while the Board is off', async () => {
  expect((await loopback('/api/inbox/settings', 'POST', JSON.stringify({ board: { on: false } }))).status).toBe(200);
  // The browser's last choice is on: with the Board off, the chip is still not drawn.
  localStorage.setItem(BOARD_CHOICE_KEY, '1');
  try {
    await poll('ses_chip_off', 'claude-code', projects[0]!);
    const el = await renderApp();
    await openCompose(el);
    await until(() => dialog()!.querySelector('[data-compose-thread-row]') !== null, 'the Thread row');
    expect(boardChip()).toBeNull();
  } finally {
    localStorage.removeItem(BOARD_CHOICE_KEY);
  }
});

test.skipIf(!hasDom)('Board chip: off by default; on, the Send asks for the Board with the words as typed, the sent message is marked, and the next compose remembers it', async () => {
  expect((await loopback('/api/inbox/settings', 'POST', JSON.stringify({ board: { on: true } }))).status).toBe(200);
  await loopback('/api/inbox/board/intro', 'POST', '{}');
  localStorage.removeItem(BOARD_CHOICE_KEY);
  await poll('ses_chip', 'claude-code', projects[0]!);
  let el = await renderApp();
  await openCompose(el);
  await until(() => boardChip() !== null, 'the Board chip');
  expect(boardChip()!.getAttribute('aria-pressed')).toBe('false');
  // The accessible name, pinned on purpose: the approval's name for the control (it holds its visible word, WCAG 2.5.3).
  expect(boardChip()!.getAttribute('aria-label')).toBe('Track on Board');
  act(() => boardChip()!.click());
  expect(boardChip()!.getAttribute('aria-pressed')).toBe('true');
  expect(localStorage.getItem(BOARD_CHOICE_KEY)).toBe('1');
  await pickTo('ses_chip');
  type('Chip tracked work\n\nMove the retry budget into config.');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  const sendBody = posted.find((p) => p.path === '/api/inbox/messages')!.body;
  expect(sendBody.board_request).toBe(true);
  const threadId = await threadIdOf('Chip tracked work');
  const stored = JSON.parse((await loopback(`/api/inbox/threads/${threadId}`)).text) as { thread: { messages: { body: string; board_request?: boolean }[] } };
  expect(stored.thread.messages[0]).toMatchObject({ body: 'Chip tracked work\n\nMove the retry budget into config.', board_request: true });

  // The next compose starts on (this browser's last choice); turned off, it is remembered off.
  await openCompose(el);
  await until(() => boardChip() !== null, 'the Board chip again');
  expect(boardChip()!.getAttribute('aria-pressed')).toBe('true');
  act(() => boardChip()!.click());
  expect(localStorage.getItem(BOARD_CHOICE_KEY)).toBeNull();
  key('Escape');
  await until(() => dialog() === null, 'closed');

  // The sent message carries the quiet mark, not the agent's block.
  act(() => root?.unmount());
  host?.remove();
  el = await renderApp(`#thread=${threadId}`);
  await until(() => el.querySelector(`[data-message-article] [data-board-request]`) !== null, 'the Board mark');
  expect(el.textContent).not.toContain('plannotator-board-request');
});

test.skipIf(!hasDom)('Board chip: a draft keeps it, whatever the browser chose since', async () => {
  expect((await loopback('/api/inbox/settings', 'POST', JSON.stringify({ board: { on: true } }))).status).toBe(200);
  await loopback('/api/inbox/board/intro', 'POST', '{}');
  localStorage.removeItem(BOARD_CHOICE_KEY);
  await poll('ses_chip_draft', 'claude-code', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  await until(() => boardChip() !== null, 'the Board chip');
  act(() => boardChip()!.click());
  type('Chip draft kept\n\nLater.');
  key('Escape');
  await until(() => dialog() === null, 'kept as a draft');
  const kept = (await drafts()).find((d) => d.body.startsWith('Chip draft kept')) as unknown as { id: string; board_request?: boolean };
  expect(kept.board_request).toBe(true);
  localStorage.removeItem(BOARD_CHOICE_KEY);
  act(() => (el.querySelector('[data-drafts-nav]') as HTMLButtonElement).click());
  await until(() => el.querySelector(`[data-draft-id="${kept.id}"]`) !== null, 'the draft row');
  act(() => (el.querySelector(`[data-draft-id="${kept.id}"] .ib-draft-open`) as HTMLButtonElement).click());
  await until(() => boardChip() !== null, 'the draft opens with the chip');
  expect(boardChip()!.getAttribute('aria-pressed')).toBe('true');
});

// New message's `/ship` (compose/shipCompose.ts). What regresses: the Ship it chip coming back; `/ship` not reaching
// the Send, or reaching the agent as words; a message that only says "ship it" shipping; a draft that drops it.
const sentMessage = () => posted.filter((p) => p.path === '/api/inbox/messages').at(-1)!.body;

test.skipIf(!hasDom)('/ship in New message: the Send carries ship_it and the words after it; "ship it" alone is words; a draft keeps it', async () => {
  await poll('ses_ship_chip', 'claude-code', projects[0]!);
  const el = await renderApp();
  await openCompose(el);
  expect(dialog()!.querySelector('[data-compose-ship-it]')).toBeNull();
  await pickTo('ses_ship_chip');
  type('/ship Fix the harbor retry');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent');
  expect(sentMessage().ship_it).toBe(true);
  expect(sentMessage().body).toBe('Fix the harbor retry');

  await openCompose(el);
  await pickTo('ses_ship_chip');
  type('Ship it when the checks pass');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'sent plain');
  expect(sentMessage().ship_it).toBeUndefined();

  posted = [];
  await openCompose(el);
  await pickTo('ses_ship_chip');
  type('/ship Draft kept for harbor');
  key('Escape');
  await until(() => dialog() === null, 'kept as a draft');
  const kept = (await drafts()).find((d) => d.body.startsWith('/ship Draft kept')) as unknown as { id: string };
  expect(kept).toBeDefined();
  act(() => (el.querySelector('[data-drafts-nav]') as HTMLButtonElement).click());
  await until(() => el.querySelector(`[data-draft-id="${kept.id}"]`) !== null, 'the draft row');
  act(() => (el.querySelector(`[data-draft-id="${kept.id}"] .ib-draft-open`) as HTMLButtonElement).click());
  await until(() => dialog()?.querySelector('[data-compose-to="ses_ship_chip"]') != null, 'the draft keeps To');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'the draft sent');
  expect(sentMessage()).toMatchObject({ ship_it: true, body: 'Draft kept for harbor' });
});

// The latest unsent draft, offered in an empty New message (compose/UnsentDraftLine.tsx). What regresses: the person is
// not told their words were kept and writes them again; the draft does not take the empty message's place (or a second
// dialog stands behind it); a draft just sent or being deleted is still offered; focus is lost on the way.
const offered = () => dialog()?.querySelector('[data-unsent-draft-open]')?.textContent ?? null;

test.skipIf(!hasDom)('an empty New message offers the latest unsent draft: opened in its place, sent it is offered no more, one being deleted never, and the second link leads to Drafts', async () => {
  const { serverSession } = JSON.parse((await loopback('/api/inbox/drafts')).text) as { serverSession: string };
  for (const { id } of await drafts()) await loopback(`/api/inbox/drafts/${id}/delete`, 'POST', JSON.stringify({ serverSession }));
  await poll('ses_offer', 'claude-code', projects[0]!);
  const el = await renderApp();
  const keep = async (words: string) => {
    await openCompose(el);
    type(words);
    key('Escape');
    await until(() => dialog() === null, `"${words}" kept`);
  };
  await openCompose(el);
  expect(offered()).toBeNull();
  key('Escape');
  await until(() => dialog() === null, 'compose closed');

  await keep('Harbor ledger is late');
  await keep('Nightly export runs twice');
  const pencil = el.querySelector<HTMLButtonElement>('.ib-side [data-open-compose]')!;
  act(() => pencil.focus());
  await openCompose(el);
  expect(offered()).toBe('Nightly export runs twice');
  expect(dialog()!.querySelector('[data-unsent-draft-all]')?.textContent).toBe('Show both drafts');

  // The draft takes the empty message's place: one dialog, its words in it, focus inside.
  act(() => (dialog()!.querySelector('[data-unsent-draft-open]') as HTMLButtonElement).click());
  await until(() => dialog()?.querySelector('textarea')?.value === 'Nightly export runs twice', 'the draft');
  expect(document.querySelectorAll('dialog[data-compose]').length).toBe(1);
  expect(offered()).toBeNull();
  expect(dialog()!.contains(document.activeElement)).toBe(true);
  // Closed as it was: focus goes back to what opened New message, and the draft is still there.
  key('Escape');
  await until(() => dialog() === null, 'the draft closed');
  await until(() => document.activeElement === pencil, 'focus back on New message');
  expect((await drafts()).length).toBe(2);

  // Sent: the next empty message offers the other one.
  await openCompose(el);
  act(() => (dialog()!.querySelector('[data-unsent-draft-open]') as HTMLButtonElement).click());
  await until(() => dialog()?.querySelector('textarea')?.value === 'Nightly export runs twice', 'the draft again');
  await pickTo('ses_offer');
  act(() => (dialog()!.querySelector('[data-compose-send]') as HTMLButtonElement).click());
  await until(() => dialog() === null, 'the draft sent');
  await openCompose(el);
  expect(offered()).toBe('Harbor ledger is late');
  expect(dialog()!.querySelector('[data-unsent-draft-all]')).toBeNull();
  key('Escape');
  await until(() => dialog() === null, 'compose closed');

  // The second link: the dialog goes, and focus is on the Drafts page.
  await keep('Rename the quiet section');
  await openCompose(el);
  act(() => (dialog()!.querySelector('[data-unsent-draft-all]') as HTMLButtonElement).click());
  await until(() => dialog() === null && el.querySelectorAll('[data-draft-id]').length === 2, 'the Drafts page');
  await until(() => document.activeElement === el.querySelector('[data-drafts-page] h1'), 'focus on the Drafts heading');

  // Being deleted, the Inbox's answer still on its way: the list holds it, New message no longer offers it.
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  const through = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/delete')) await held;
    return through(input, init);
  }) as typeof fetch;
  act(() => (el.querySelector('[data-draft-id] [data-draft-delete]') as HTMLButtonElement).click());
  await openCompose(el);
  expect(el.querySelectorAll('[data-draft-id]').length).toBe(2);
  expect(offered()).toBe('Harbor ledger is late');
  answer();
  await until(() => el.querySelectorAll('[data-draft-id]').length === 1, 'the row gone');
  expect(offered()).toBe('Harbor ledger is late');
});
