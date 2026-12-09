/**
 * Who wrote each message of a thread with several agents (thread/authorNames.tsx, parts/AuthorNameMenu.tsx): the real
 * thread pane, the agents' list set by hand, the name kept through the Inbox's real faces route on a temp folder
 * behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: two unnamed sessions of one agent both signing "Claude Code"; a message named otherwise than the
 * reply's "to" list names its session; a number that moves when a message arrives or a session ends; a thread with
 * one agent drawn differently; a renamed session's old name left on its messages; a model shown for a host that says
 * none, for an ended session, or on a message written before the session changed model; the name's menu missing, or
 * offered on the person's own message or a script's post; Rename… there not updating every message of the session.
 *
 * DOM-gated (all but the first tests): runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { createInboxAgentFacesFile } from '../shared/inbox/agent-faces';
import { createInboxAgentFaces } from '../server/inbox-agent-faces';
import { expectFocusOn } from '../../tests/helpers/focus';
import { authorModelOn } from './thread/authorModel';
import { sessionModel } from './agents/model';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
  Element.prototype.animate = function () {
    return { currentTime: 0, playbackRate: 1, finished: Promise.resolve(), playState: 'running', play() {}, pause() {}, cancel() {}, finish() {} } as unknown as Animation;
  } as typeof Element.prototype.animate;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const faces = (hasDom ? await import('./agents/agentFaces') : {}) as typeof import('./agents/agentFaces');
const { setInboxAgents } = (hasDom ? await import('./agentsList') : {}) as typeof import('./agentsList');
const labels = (hasDom ? await import('./sessionLabels') : {}) as typeof import('./sessionLabels');
const { replyDraftUnsaved } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');

test('the model: what a live agent runs on, in the hover card\'s words; an ended one, a host that says none: nothing', () => {
  const base = { live: true } as const;
  expect(sessionModel({ ...base, model: 'claude-opus-5' })).toBe('Opus 5');
  expect(sessionModel({ ...base, model: 'claude-sonnet-4-5-20260101' })).toBe('Sonnet 4.5');
  // Started by the Inbox in T3 Code or Orca: the model it was started on.
  expect(sessionModel({ ...base, launch: { id: 'lch_1', thread_id: 't', inner: { provider: 'claudeAgent', model: 'opus', agent: 'Claude Code' } } })).toBe('opus');
  expect(sessionModel({ live: false, model: 'claude-opus-5' })).toBeNull();
  expect(sessionModel({ ...base })).toBeNull();
  expect(sessionModel(null)).toBeNull();
});

test('a session the window saw change model shows the new one only on what it wrote after the change was seen', () => {
  const session = `ses_model_${Math.random().toString(36).slice(2)}`;
  const before = '2026-11-01T10:00:00.000Z';
  expect(authorModelOn(session, 'Opus 5', before)).toBe('Opus 5');
  // The same session now reports another model: the earlier message no longer claims one.
  expect(authorModelOn(session, 'Sonnet 5', before)).toBeNull();
  expect(authorModelOn(session, 'Sonnet 5', new Date(Date.now() + 60_000).toISOString())).toBe('Sonnet 5');
  expect(authorModelOn(session, null, new Date(Date.now() + 60_000).toISOString())).toBeNull();
});

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-01T10:00:00.000Z' };
const T = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const claude = (session: string) => ({ kind: 'agent' as const, host: 'claude-code', session, name: null });
const CODEX = { kind: 'agent' as const, host: 'codex', session: 'ses_codex', name: null };
const SCRIPT = { kind: 'agent' as const, host: null, session: null, name: null };
const YOU = { kind: 'person' as const };

let n = 0;
const message = (author: InboxMessageWire['author'], minute: number): InboxMessageWire => {
  const id = n === 0 ? T : `msg_01M4H7AAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`;
  n += 1;
  return {
    id,
    project_id: PROJECT.id,
    thread_id: T,
    reply_to: id === T ? null : T,
    author,
    subject: id === T ? 'Retry queue for webhook deliveries' : null,
    body: `Note ${minute}.`,
    created_at: `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
};
const threadOf = (messages: InboxMessageWire[]): InboxThread => ({ thread_id: T, project: PROJECT, subject: 'Retry queue for webhook deliveries', thread_name: null, resolved_at: null, messages });
const agent = (session: string, host: string, over: Partial<InboxAgent> = {}): InboxAgent => ({ id: session, session, host, project: { id: PROJECT.id, name: 'harbor' }, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null, ...over });
const setAgents = (agents: InboxAgent[]) => act(() => setInboxAgents([{ agents, total: agents.length, ended_today: 0 }]));
const live = (session: string, host: string) => ({ session, host, kind: 'live', name: null, project: PROJECT, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: true });

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let file: ReturnType<typeof createInboxAgentFacesFile>;
let messaged: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  n = 0;
  messaged = [];
  realFetch = globalThis.fetch;
  window.localStorage.clear();
  faces.resetAgentFaces();
  labels.setSessionLabels({});
  file = createInboxAgentFacesFile(join(mkdtempSync(join(tmpdir(), 'pn-thread-author-names-')), 'inbox'), () => {});
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const route = createInboxAgentFaces({ file, serverSession: 'srv', readBody: async (req) => (await req.json()) as Record<string, unknown>, json }).route;
  const taggable = [live('ses_a', 'claude-code'), live('ses_b', 'claude-code'), live('ses_codex', 'codex')];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (url.pathname === '/api/inbox/agent-faces') return (await route(new Request(url, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) }), url)) ?? json({}, 404);
    if (init?.method === 'POST') return url.pathname.endsWith('/draft') ? json({ draft: { thread_id: T, body: '', updated_at: new Date().toISOString() } }) : json({ questions: [] });
    if (url.pathname.endsWith('/draft')) return json({ draft: null });
    if (url.pathname.includes('/taggable')) return json({ serverSession: 's', owner: null, sessions: taggable });
    if (url.pathname.includes('/attachments')) return json({ serverSession: 's', attachments: [], annotations: [] });
    if (url.pathname.includes('/sessions')) return json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: taggable.map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: true })) });
    return json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  globalThis.fetch = realFetch;
  act(() => {
    setInboxAgents(null);
    faces.resetAgentFaces();
  });
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => await new Promise((done) => setTimeout(done, 0)));
};

function pane(thread: InboxThread) {
  return (
    <div className="pn-inbox">
      <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} onMessageAgent={{ open: (session) => messaged.push(session), linked: false }} />
    </div>
  );
}

async function render(thread: InboxThread) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(pane(thread)));
  await settle();
}
async function rerender(thread: InboxThread) {
  act(() => root!.render(pane(thread)));
  await settle();
}

/** Each message's author as its head draws it: the name, and the quiet model after it (null: none). */
const heads = () =>
  [...document.querySelectorAll<HTMLElement>('[data-message-article] .ib-fl-nm')].map((el) => {
    const name = el.querySelector('[data-author-name], [data-author-agent]') ?? el.querySelector('bdi') ?? el;
    return [name.textContent, el.querySelector('[data-author-label]')?.textContent ?? null] as const;
  });
const names = () => heads().map(([name]) => name);
const trigger = (session: string) => document.querySelectorAll<HTMLButtonElement>(`[data-author-name="${session}"]`);

async function press(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    el.click();
  });
  await settle();
}

const SEVERAL = () => [message(claude('ses_a'), 29), message(claude('ses_b'), 30), message(CODEX, 31), message(YOU, 33), message(claude('ses_a'), 34), message(claude('ses_b'), 35)];

test.skipIf(!hasDom)('two unnamed Claude Code sessions sign "Claude Code" and "Claude Code 2", as the reply\'s "to" list names them; numbers hold as a message arrives and a session ends', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  const messages = SEVERAL();
  await render(threadOf(messages));
  expect(names()).toEqual(['Claude Code', 'Claude Code 2', 'Codex', 'You', 'Claude Code', 'Claude Code 2']);
  // The "to" list names the second session the same way.
  const reply = [...host!.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply')!;
  act(() => reply.click());
  await settle();
  act(() => host!.querySelector<HTMLButtonElement>('[data-recipient]')!.click());
  await settle();
  expect(document.querySelector('[data-recipient-list] [data-recipient-row="ses_b"] .ib-rpick-l')?.textContent).toBe('Claude Code 2');
  expect(document.querySelector('[data-recipient-list] [data-recipient-row="ses_a"] .ib-rpick-l')?.textContent).toBe('Claude Code');

  // A third message from the second session, then the first session ends: no number moves.
  await rerender(threadOf([...messages, message(claude('ses_b'), 40)]));
  expect(names()).toEqual(['Claude Code', 'Claude Code 2', 'Codex', 'You', 'Claude Code', 'Claude Code 2', 'Claude Code 2']);
  setAgents([agent('ses_a', 'claude-code', { live: false, state: 'ended' }), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  await settle();
  expect(names()).toEqual(['Claude Code', 'Claude Code 2', 'Codex', 'You', 'Claude Code', 'Claude Code 2', 'Claude Code 2']);
});

test.skipIf(!hasDom)('a thread with one agent reads as before: its name alone, no model, no menu on the name', async () => {
  setAgents([agent('ses_a', 'claude-code', { model: 'claude-opus-5' })]);
  await render(threadOf([message(claude('ses_a'), 29), message(YOU, 30), message(claude('ses_a'), 31)]));
  expect(heads()).toEqual([['Claude Code', null], ['You', null], ['Claude Code', null]]);
  expect(document.querySelector('[data-author-name], [data-author-named]')).toBeNull();
  expect(document.querySelector('.ib-pbody')!.hasAttribute('data-session-labels')).toBe(false);
});

test.skipIf(!hasDom)('the model: after a live Claude Code session\'s name where it reports one; none for Codex, a session with no model, or one that ended', async () => {
  setAgents([agent('ses_a', 'claude-code', { model: 'claude-opus-5' }), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  await render(threadOf(SEVERAL()));
  expect(heads()).toEqual([['Claude Code', 'Opus 5'], ['Claude Code 2', null], ['Codex', null], ['You', null], ['Claude Code', 'Opus 5'], ['Claude Code 2', null]]);
  // The open head says it to a screen reader with the name.
  expect(trigger('ses_a')[0]!.getAttribute('aria-label')).toBe('Claude Code (Opus 5)');
  // Ended: an old message is never given a model it may not have had.
  setAgents([agent('ses_a', 'claude-code', { live: false, state: 'ended', model: 'claude-opus-5' }), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  await settle();
  expect(heads().map(([, model]) => model)).toEqual([null, null, null, null, null, null]);
});

test.skipIf(!hasDom)('a renamed or titled session is its own name on every message', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  act(() => labels.setSessionLabels({ ses_b: 'Dead-letter page' }));
  await render(threadOf(SEVERAL()));
  expect(names()).toEqual(['Claude Code', 'Dead-letter page', 'Codex', 'You', 'Claude Code', 'Dead-letter page']);
});

test.skipIf(!hasDom)('the open head\'s name opens the agent\'s menu: New message… and Rename…; a rename shows on every message of the session at once', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  await render(threadOf(SEVERAL()));
  // The newest message is open: its name is a button that opens a menu.
  const name = [...trigger('ses_b')].at(-1)!;
  expect(name.tagName).toBe('BUTTON');
  expect(name.closest('[aria-hidden="true"]')).toBeNull();
  await press(name);
  const menu = document.querySelector<HTMLElement>('[data-author-menu="ses_b"]')!;
  expect([...menu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim())).toEqual(['New message…', 'Rename…']);
  // Escape closes it, focus back on the name.
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(document.querySelector('[data-author-menu]')).toBeNull();
  expectFocusOn(name, 'the author name');

  await press(name);
  await act(async () => document.querySelector<HTMLElement>('[data-author-menu="ses_b"] [data-agent-action="message"]')!.click());
  await settle();
  expect(messaged).toEqual(['ses_b']);

  await press([...trigger('ses_b')].at(-1)!);
  await act(async () => document.querySelector<HTMLElement>('[data-author-menu="ses_b"] [data-agent-action="rename"]')!.click());
  await settle();
  const field = () => document.querySelector<HTMLInputElement>('[data-message-article] input.ib-proj-rename');
  expect(field()!.value).toBe('Claude Code 2');
  expectFocusOn(field(), 'the agent name field');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field()!, 'Dead-letter page');
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(field()).toBeNull();
  expect(file.wire().faces.ses_b?.name).toBe('Dead-letter page');
  expect(names()).toEqual(['Claude Code', 'Dead-letter page', 'Codex', 'You', 'Claude Code', 'Dead-letter page']);
  expectFocusOn([...trigger('ses_b')].at(-1)!, 'the renamed author name');
});

test.skipIf(!hasDom)('no menu on the person\'s own message or a script\'s post: their names stay plain text', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code')]);
  // Every message open (one each, newest last, then the person's and the script's).
  await render(threadOf([message(claude('ses_a'), 29), message(claude('ses_b'), 30), message(SCRIPT, 31), message(YOU, 32)]));
  const byName = (want: string) => [...document.querySelectorAll<HTMLElement>('[data-message-article] .ib-fl-nm')].filter((el) => el.textContent === want);
  expect(byName('Script').length).toBeGreaterThan(0);
  expect(byName('You').length).toBeGreaterThan(0);
  for (const el of [...byName('Script'), ...byName('You')]) expect(el.querySelector('button, [data-author-name]')).toBeNull();
});
