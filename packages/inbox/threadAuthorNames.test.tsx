/**
 * Who wrote each message of a thread with several agents (thread/authorNames.tsx, parts/AuthorNameMenu.tsx): the real
 * thread pane, the agents' list set by hand, the name kept through the Inbox's real faces route on a temp folder
 * behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: two unnamed sessions of one agent both signing "Claude Code"; a message named otherwise than the
 * reply's "to" list names its session; a number that moves when a message arrives or a session ends; a thread with
 * one agent drawn differently; a renamed session's old name left on its messages; a model shown for a host that says
 * none, for an ended session, or on a message written before the session changed model; the name's menu missing, or
 * offered on the person's own message or a script's post; Rename… there not updating every message of the session;
 * a name mounting a menu of its own (one per message: the heavy thread's memory), or the thread's one menu opening at
 * the wrong name.
 *
 * DOM-gated (all but the first tests): runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { createInboxAgentFacesFile } from '../shared/inbox/agent-faces';
import { createInboxAgentFaces } from '../server/inbox-agent-faces';
import { expectFocusOn } from '../../tests/helpers/focus';
import { authorModelOn, forgetSessionModelsForTests, noteSessionModel } from './thread/authorModel';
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
const { adoptSwarmOn } = (hasDom ? await import('./swarm/swarmOn') : {}) as typeof import('./swarm/swarmOn');
const { threadMarkdown } = (hasDom ? await import('./copyMarkdown') : {}) as typeof import('./copyMarkdown');
const { useThreadAuthorName } = (hasDom ? await import('./thread/authorNameContext') : {}) as typeof import('./thread/authorNameContext');
const { Menu } = (hasDom ? await import('@base-ui/react/menu') : {}) as typeof import('@base-ui/react/menu');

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

test('a message shows a model only when this window saw its session on that model when it was written', () => {
  forgetSessionModelsForTests();
  const at = (minute: number) => Date.parse(`2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`);
  const wrote = (minute: number) => new Date(at(minute)).toISOString();
  // First seen at 10:10 (a reload, or the thread first opened): what was written before shows nothing.
  noteSessionModel('ses_m', 'Opus 5', at(10));
  expect(authorModelOn('ses_m', 'Opus 5', wrote(5), at(20))).toBeNull();
  expect(authorModelOn('ses_m', 'Opus 5', wrote(10), at(20))).toBe('Opus 5');
  expect(authorModelOn('ses_m', 'Opus 5', wrote(15), at(20))).toBe('Opus 5');
  // It changes model, seen at 10:30: only what it wrote since shows the new one; nothing shows the old one any more.
  noteSessionModel('ses_m', 'Sonnet 5', at(30));
  expect(authorModelOn('ses_m', 'Sonnet 5', wrote(15), at(40))).toBeNull();
  expect(authorModelOn('ses_m', 'Sonnet 5', wrote(31), at(40))).toBe('Sonnet 5');
  // Ended: nothing on anything; seen again later, it starts from then.
  noteSessionModel('ses_m', null, at(41));
  expect(authorModelOn('ses_m', null, wrote(35), at(42))).toBeNull();
  noteSessionModel('ses_m', 'Sonnet 5', at(50));
  expect(authorModelOn('ses_m', 'Sonnet 5', wrote(35), at(55))).toBeNull();
  expect(authorModelOn('ses_m', 'Sonnet 5', wrote(52), at(55))).toBe('Sonnet 5');
  // A model first asked for by a message (no list read noted it): since that moment.
  expect(authorModelOn('ses_n', 'Opus 5', wrote(5), at(20))).toBeNull();
  expect(authorModelOn('ses_n', 'Opus 5', wrote(21), at(25))).toBe('Opus 5');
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
const live = (session: string, host: string, project: InboxProject = PROJECT) => ({ session, host, kind: 'live', name: null, project, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: true });
/** A worktree of the project: another folder. */
const WORKTREE: InboxProject = { id: 'prj_wt', key: 'harbor-wt-abcdef', name: 'harbor-wt', root: '/work/harbor-wt', created_at: PROJECT.created_at };

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let file: ReturnType<typeof createInboxAgentFacesFile>;
let messaged: string[] = [];
/** The `@` list's and the live list's sessions (the stand-in's `/taggable` and `/sessions`). */
let taggable: ReturnType<typeof live>[] = [];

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
  forgetSessionModelsForTests();
  taggable = [live('ses_a', 'claude-code'), live('ses_b', 'claude-code'), live('ses_codex', 'codex')];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (url.pathname === '/api/inbox/agent-faces') return (await route(new Request(url, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) }), url)) ?? json({}, 404);
    if (init?.method === 'POST') return url.pathname.endsWith('/draft') ? json({ draft: { thread_id: T, body: '', updated_at: new Date().toISOString() } }) : json({ questions: [] });
    if (url.pathname.endsWith('/draft')) return json({ draft: null });
    if (url.pathname.includes('/taggable')) return json({ serverSession: 's', owner: null, sessions: taggable });
    if (url.pathname.includes('/attachments')) return json({ serverSession: 's', attachments: [], annotations: [] });
    const asker = url.searchParams.get('asker');
    if (url.pathname.includes('/sessions')) return json({ serverSession: 's', home: '/home/me', project: PROJECT, ...(asker ? { asker: { session: asker, live: taggable.some((t) => t.session === asker) } } : {}), sessions: taggable.map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: true })) });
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
  setSystemTime();
  adoptSwarmOn(false);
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
      <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} onMessageAgent={{ open: (session) => messaged.push(session) }} />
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

test.skipIf(!hasDom)('the model: after a live session\'s name, only on what it wrote since this window saw it on that model; none for Codex, a session with no model, or one that ended', async () => {
  // The window first sees the agents at 10:32: the messages of 10:29 and 10:30 were written before.
  setSystemTime(new Date('2026-11-01T10:32:00.000Z'));
  // ses_b: started by the Inbox in T3 Code on "opus" (`launch.inner`), the same rule.
  const t3 = { launch: { id: 'lch_1', thread_id: T, inner: { provider: 'claudeAgent', model: 'opus', agent: 'Claude Code' } } } as Partial<InboxAgent>;
  setAgents([agent('ses_a', 'claude-code', { model: 'claude-opus-5' }), agent('ses_b', 'claude-code', t3), agent('ses_codex', 'codex')]);
  setSystemTime(new Date('2026-11-01T10:50:00.000Z'));
  await render(threadOf(SEVERAL()));
  expect(heads()).toEqual([['Claude Code', null], ['Claude Code 2', null], ['Codex', null], ['You', null], ['Claude Code', 'Opus 5'], ['Claude Code 2', 'opus']]);
  // The open head says it to a screen reader with the name.
  expect([...trigger('ses_a')].at(-1)!.getAttribute('aria-label')).toBe('Claude Code (Opus 5)');
  // Ended: an old message is never given a model it may not have had.
  setAgents([agent('ses_a', 'claude-code', { live: false, state: 'ended', model: 'claude-opus-5' }), agent('ses_b', 'claude-code', { ...t3, live: false, state: 'ended' }), agent('ses_codex', 'codex')]);
  await settle();
  expect(heads().map(([, model]) => model)).toEqual([null, null, null, null, null, null]);
});

test.skipIf(!hasDom)('a renamed or titled session is its own name on every message', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  act(() => labels.setSessionLabels({ ses_b: 'Dead-letter page' }));
  await render(threadOf(SEVERAL()));
  expect(names()).toEqual(['Claude Code', 'Dead-letter page', 'Codex', 'You', 'Claude Code', 'Dead-letter page']);
});

test.skipIf(!hasDom)('the open head\'s name opens the agent\'s menu: New thread… and Rename…; a rename shows on every message of the session at once', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  await render(threadOf(SEVERAL()));
  // The newest message is open: its name is a button that opens a menu.
  const name = [...trigger('ses_b')].at(-1)!;
  expect(name.tagName).toBe('BUTTON');
  expect(name.closest('[aria-hidden="true"]')).toBeNull();
  await press(name);
  const menu = document.querySelector<HTMLElement>('[data-author-menu="ses_b"]')!;
  expect([...menu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim())).toEqual(['New thread…', 'Rename…']);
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

/**
 * The Base UI menu roots mounted around an element (its React parents): each one costs memory, so a name with a menu
 * root of its own costs one per message (tests/e2e/inbox-heavy-thread-budget.spec.ts).
 */
function menuRootsAround(el: Element): number {
  const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))!;
  type Fiber = { type: unknown; return: Fiber | null };
  let count = 0;
  for (let f: Fiber | null = (el as unknown as Record<string, Fiber>)[key]; f; f = f.return) if (f.type === Menu.Root) count++;
  return count;
}

test.skipIf(!hasDom)('every open head\'s name shares the thread\'s one menu: a name mounts no menu of its own, and the pressed name\'s menu opens at it', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  const messages = SEVERAL();
  await render(threadOf(messages));
  await rerender(threadOf([...messages, message(claude('ses_a'), 40), message(claude('ses_b'), 41), message(claude('ses_a'), 42), message(claude('ses_b'), 43)]));
  const heads = [...document.querySelectorAll<HTMLButtonElement>('[data-message-article] [data-author-name]')];
  expect(heads.length).toBeGreaterThanOrEqual(8);
  for (const head of heads) {
    // No more menu roots around the name than around its own head's fold button beside it.
    const fold = head.closest('.ib-fline')!.querySelector('.ib-fl-hit') ?? head.closest('.ib-fline')!;
    expect(menuRootsAround(head)).toBe(menuRootsAround(fold));
    // It says it opens a menu, and none is open.
    expect([head.getAttribute('aria-haspopup'), head.getAttribute('aria-expanded')]).toEqual(['menu', 'false']);
  }

  const expanded = () => [...document.querySelectorAll('[data-author-name][aria-expanded="true"]')];
  const menus = () => [...document.querySelectorAll<HTMLElement>('[data-author-menu]')];
  // An older head of the first session: its menu, and only its name says so.
  const first = trigger('ses_a')[0]!;
  await press(first);
  expect(menus().map((m) => m.getAttribute('data-author-menu'))).toEqual(['ses_a']);
  expect(expanded()).toEqual([first]);
  // Another session's name, pressed while that menu is open: the one menu moves there.
  const second = trigger('ses_b')[1]!;
  await press(second);
  expect(menus().map((m) => m.getAttribute('data-author-menu'))).toEqual(['ses_b']);
  expect(expanded()).toEqual([second]);
  // Pressed again, it closes.
  await press(second);
  expect(menus()).toEqual([]);
  expect(expanded()).toEqual([]);

  // From the keyboard: ↓ on a name opens its menu on its first row; Escape gives focus back to that name.
  act(() => first.focus());
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(menus().map((m) => m.getAttribute('data-author-menu'))).toEqual(['ses_a']);
  expectFocusOn(menus()[0]!.querySelector('[data-agent-action="message"]'), 'the menu\'s first row');
  await act(async () => {
    menus()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(menus()).toEqual([]);
  expectFocusOn(first, 'the name that opened the menu');
});

test.skipIf(!hasDom)('"Add an agent" names a third Claude Code "Claude Code 3" beside the thread\'s own, as the messages number them; a rename on a message shows in the "to" list and renumbers nothing', async () => {
  // A third Claude Code in the same folder runs but is not in the thread: the "to" list offers it under "Add an agent".
  taggable = [...taggable, { ...live('ses_c', 'claude-code'), wrote_thread: false }];
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex'), agent('ses_c', 'claude-code')]);
  await render(threadOf(SEVERAL()));
  expect(names()).toEqual(['Claude Code', 'Claude Code 2', 'Codex', 'You', 'Claude Code', 'Claude Code 2']);
  const reply = [...host!.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply')!;
  act(() => reply.click());
  await settle();
  const rowName = (session: string) => document.querySelector(`[data-recipient-list] [data-recipient-row="${session}"] .ib-rpick-l`)?.textContent ?? null;
  const openList = async () => {
    if (!document.querySelector('[data-recipient-list]')) act(() => host!.querySelector<HTMLButtonElement>('[data-recipient]')!.click());
    await settle();
  };
  await openList();
  expect(rowName('ses_a')).toBe('Claude Code');
  expect(rowName('ses_b')).toBe('Claude Code 2');
  // The added one takes the next free number; it never takes a name a message carries.
  expect(document.querySelector('[data-recipient-list] [data-recipient-add="ses_c"]')).not.toBeNull();
  expect(rowName('ses_c')).toBe('Claude Code 3');

  // Rename… on the second session's message: the "to" list calls it the same, and the added one keeps its number.
  await press([...trigger('ses_b')].at(-1)!);
  await act(async () => document.querySelector<HTMLElement>('[data-author-menu="ses_b"] [data-agent-action="rename"]')!.click());
  await settle();
  const field = () => document.querySelector<HTMLInputElement>('[data-message-article] input.ib-proj-rename')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'Dead-letter page');
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(names()).toEqual(['Claude Code', 'Dead-letter page', 'Codex', 'You', 'Claude Code', 'Dead-letter page']);
  await openList();
  expect(rowName('ses_a')).toBe('Claude Code');
  expect(rowName('ses_b')).toBe('Dead-letter page');
  expect(rowName('ses_c')).toBe('Claude Code 3');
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

test.skipIf(!hasDom)('outside the heads a message reads the same name: a copied thread, the right-click menu, and what the review screen and the swarm\'s ghost thread read', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  const messages = SEVERAL();
  await render(threadOf(messages));
  // A copied thread keeps the two sessions apart (the list row's Copy thread too: the open pane's names).
  const copied = threadMarkdown(threadOf(messages));
  expect(copied.match(/^\*\*[^*]+\*\*/gm)).toEqual(['**Claude Code**', '**Claude Code 2**', '**Codex**', '**You**', '**Claude Code**', '**Claude Code 2**']);
  // The review screen and the ghost thread read the open pane's names (authorNameContext.ts).
  let fromStore: string | null = null;
  function Probe() {
    fromStore = useThreadAuthorName(T)(messages[1]!);
    return null;
  }
  const probe = createRoot(document.createElement('div'));
  act(() => probe.render(<Probe />));
  expect(fromStore as string | null).toBe('Claude Code 2');
  act(() => probe.unmount());
  // The right-click menu's name.
  const article = document.querySelector<HTMLElement>(`[data-message-article="${messages[5]!.id}"]`) ?? [...document.querySelectorAll<HTMLElement>('[data-message-article]')].at(-1)!;
  await act(async () => {
    article.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
  });
  await settle();
  expect(document.querySelector('[data-message-menu][data-context]')?.getAttribute('aria-label')).toStartWith('Message from Claude Code 2, ');
});

/** The reply's "to" list, opened, as each row names its session. */
async function listNames(): Promise<Map<string, string>> {
  if (!document.querySelector('[data-recipient]')) {
    const reply = [...host!.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply');
    act(() => reply!.click());
    await settle();
  }
  if (!document.querySelector('[data-recipient-list]')) {
    act(() => host!.querySelector<HTMLButtonElement>('[data-recipient]')!.click());
    await settle();
  }
  return new Map([...document.querySelectorAll<HTMLElement>('[data-recipient-list] [data-recipient-row]')].map((row) => [row.getAttribute('data-recipient-row')!, row.querySelector('.ib-rpick-l')!.textContent!]));
}

/** Every agent session of `messages` reads one name on all its messages, and the "to" list calls it the same. */
async function expectOneName(messages: readonly InboxMessageWire[], removed: readonly string[] = []) {
  const shown = names();
  const byMessage = new Map<string, string>();
  messages.forEach((m, i) => {
    if (m.author.kind !== 'agent' || !m.author.session) return;
    const was = byMessage.get(m.author.session);
    expect(`${m.author.session}: ${shown[i]}`).toBe(`${m.author.session}: ${was ?? shown[i]}`);
    byMessage.set(m.author.session, shown[i]!);
  });
  const list = await listNames();
  for (const [session, name] of byMessage) if (!removed.includes(session)) expect(`${session}: ${list.get(session)}`).toBe(`${session}: ${name}`);
  return { byMessage, list };
}

test.skipIf(!hasDom)('the list and the messages call each session the same: two sessions, a swarm member in another folder, an ended asker with a live twin in a worktree', async () => {
  // Two sessions of one agent and another agent.
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_codex', 'codex')]);
  const plain = SEVERAL();
  await render(threadOf(plain));
  expect((await expectOneName(plain)).list.get('ses_b')).toBe('Claude Code 2');
  act(() => root!.unmount());
  host!.remove();

  // A swarm thread whose third member no message names runs the same agent in a worktree.
  n = 0;
  adoptSwarmOn(true);
  taggable = [live('ses_a', 'claude-code'), live('ses_b', 'claude-code'), live('ses_x', 'claude-code', WORKTREE)];
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_x', 'claude-code')]);
  const swarmed = [message(claude('ses_a'), 29), message(claude('ses_b'), 30), message(YOU, 31), message(claude('ses_a'), 32)];
  const member = (session: string) => ({ session, host: 'claude-code', name: 'Claude Code' });
  await render({ ...threadOf(swarmed), swarm: { on: true, ghost_id: null, members: [member('ses_a'), member('ses_b'), member('ses_x')] } } as InboxThread);
  const swarm = await expectOneName(swarmed);
  expect(swarm.byMessage.get('ses_b')).toBe('Claude Code 2');
  expect([...swarm.list]).toEqual([['ses_a', 'Claude Code'], ['ses_b', 'Claude Code 2'], ['ses_x', 'Claude Code (harbor-wt)']]);
  act(() => root!.unmount());
  host!.remove();
  adoptSwarmOn(false);

  // The asker ended; a live session of the same agent runs in a worktree, and joins the list in its place.
  n = 0;
  taggable = [live('ses_b', 'claude-code'), live('ses_w', 'claude-code', WORKTREE)];
  setAgents([agent('ses_a', 'claude-code', { live: false, state: 'ended' }), agent('ses_b', 'claude-code'), agent('ses_w', 'claude-code')]);
  const ended = [message(claude('ses_a'), 29), message(claude('ses_b'), 30), message(YOU, 31), message(claude('ses_a'), 32)];
  await render(threadOf(ended));
  const asker = await expectOneName(ended);
  expect([asker.byMessage.get('ses_a'), asker.byMessage.get('ses_b')]).toEqual(['Claude Code', 'Claude Code 2']);
  expect(asker.list.get('ses_w')).toBe('Claude Code (harbor-wt)');
});

test.skipIf(!hasDom)('a conversation that went on under a new id is one name in the list and on its messages; the next session is "Claude Code 2"', async () => {
  taggable = [live('ses_a2', 'claude-code'), live('ses_c', 'claude-code')];
  setAgents([agent('ses_a2', 'claude-code', { continues: ['ses_a'] }), agent('ses_c', 'claude-code')]);
  const messages = [message(claude('ses_a'), 29), message(claude('ses_c'), 30), message(YOU, 31), message(claude('ses_a2'), 32)];
  await render(threadOf(messages));
  expect(names()).toEqual(['Claude Code', 'Claude Code 2', 'You', 'Claude Code']);
  const { list } = await expectOneName(messages);
  expect([list.get('ses_a'), list.get('ses_a2'), list.get('ses_c')]).toEqual(['Claude Code', 'Claude Code', 'Claude Code 2']);
});

test.skipIf(!hasDom)('a title only the agents\' list carries names the session in the list as on its messages', async () => {
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code', { title: 'Billing' }), agent('ses_codex', 'codex')]);
  const messages = SEVERAL();
  await render(threadOf(messages));
  const { list } = await expectOneName(messages);
  expect(list.get('ses_b')).toBe('Billing');
});

test.skipIf(!hasDom)('numbers hold for the life of the thread: a rename and a removal renumber nothing, and a removed session\'s messages keep theirs', async () => {
  taggable = [live('ses_a', 'claude-code'), live('ses_b', 'claude-code'), live('ses_c', 'claude-code')];
  setAgents([agent('ses_a', 'claude-code'), agent('ses_b', 'claude-code'), agent('ses_c', 'claude-code')]);
  const messages = [message(claude('ses_a'), 29), message(claude('ses_b'), 30), message(claude('ses_c'), 31), message(YOU, 32), message(claude('ses_a'), 33)];
  await render(threadOf(messages));
  expect(names()).toEqual(['Claude Code', 'Claude Code 2', 'Claude Code 3', 'You', 'Claude Code']);

  // Rename the first from its name's menu.
  await press([...trigger('ses_a')].at(-1)!);
  await act(async () => document.querySelector<HTMLElement>('[data-author-menu="ses_a"] [data-agent-action="rename"]')!.click());
  await settle();
  const field = document.querySelector<HTMLInputElement>('[data-message-article] input.ib-proj-rename')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Reviewer');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(names()).toEqual(['Reviewer', 'Claude Code 2', 'Claude Code 3', 'You', 'Reviewer']);

  // Remove the second: the third is still 3, and the second's old message still 2.
  const root0 = { ...messages[0]!, removed: [{ host: 'claude-code', session: 'ses_b', at: '2026-11-01T10:40:00.000Z', after: messages.at(-1)!.id }] } as InboxMessageWire;
  const after = [root0, ...messages.slice(1)];
  await rerender(threadOf(after));
  expect(names()).toEqual(['Reviewer', 'Claude Code 2', 'Claude Code 3', 'You', 'Reviewer']);
  const { list } = await expectOneName(after, ['ses_b']);
  expect([list.get('ses_c'), list.get('ses_a')]).toEqual(['Claude Code 3', 'Reviewer']);
  // The removed one is no longer one of the thread's rows: "Add an agent" offers it back, under the number it had.
  expect(document.querySelector('[data-recipient-list] [data-recipient-row="ses_b"]')?.hasAttribute('data-recipient-add')).toBe(true);
  expect(list.get('ses_b')).toBe('Claude Code 2');
});

test.skipIf(!hasDom)('"What X got" names who the reply went to as stored, never the thread\'s numbered name', async () => {
  const { useSentReplies } = await import('./thread/useSentReplies');
  const messages = [message(claude('ses_a'), 29), message(claude('ses_b'), 30), { ...message(YOU, 31), reply_to: `msg_01M4H7AAAAAAAAAAAAAAAAAA01` }];
  let got: string | undefined;
  function Probe() {
    got = useSentReplies(messages, { attachments: [], inline_images: [], sent_message_annotations: [], earlier_annotations: [] } as never, () => 'Claude Code 2').sentCommentsByReply.get(messages[2]!.id)?.agent;
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Probe />));
  expect(got).toBe('Claude Code');
});

test.skipIf(!hasDom)('a click on the model after an open head\'s name reaches the head (it folds), never a dead name', async () => {
  // The window's rules that set `pointer-events` on a head's name (happy-dom computes no styles from a sheet).
  const css = (await Bun.file(new URL('./inbox.css', import.meta.url)).text()).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*pointer-events:\s*(auto|none)[^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), value: m[3]! }));
  const hits = (el: Element, selector: string) => {
    try {
      return el.matches(selector);
    } catch {
      return false;
    }
  };
  const pointer = (el: Element) => rules.filter((r) => hits(el, r.selector)).at(-1)?.value ?? 'inherit';
  host = document.createElement('div');
  host.className = 'pn-inbox';
  host.innerHTML =
    '<div class="ib-fline"><button class="ib-fl-hit"></button><span class="ib-fl-nm ib-who" data-session-label="" data-author-named=""><button class="ib-who-btn">Claude Code 2</button><span class="ib-fl-lbl">Sonnet 5</span></span></div>' +
    '<div class="ib-fline"><button class="ib-fl-hit"></button><span class="ib-fl-nm" data-session-label="" data-plain="">Claude Code</span></div>';
  document.body.appendChild(host);
  const named = host.querySelector<HTMLElement>('[data-author-named]')!;
  const plainName = host.querySelector<HTMLElement>('[data-plain]')!;
  // The name with a menu lets a press through to the fold button under it; its button takes the pointer itself.
  expect(pointer(named)).toBe('none');
  expect(pointer(named.querySelector('.ib-fl-lbl')!)).not.toBe('auto');
  expect(pointer(named.querySelector('.ib-who-btn')!)).toBe('auto');
  // A plain labelled name keeps its own pointer, as before.
  expect(pointer(plainName)).toBe('auto');
});

test('a row the list adds never takes a name a thread session carries: it takes the next free number', async () => {
  const { threadRowNames } = await import('./thread/threadNames');
  n = 0;
  const thread = threadOf([message(claude('ses_a'), 29), message(claude('ses_b'), 30)]);
  // The added session has no folder the list knows: named over everything it would read plain "Claude Code".
  const names = threadRowNames({ thread, added: [{ session: 'ses_x', host: 'claude-code', name: null }], folderOf: () => 'harbor', addedFolderOf: () => null });
  expect([names.get('ses_a')!.label, names.get('ses_b')!.label, names.get('ses_x')!.label]).toEqual(['Claude Code', 'Claude Code 2', 'Claude Code 3']);
});

test('a thread session with no folder of its own counts as the thread\'s project, live or not, so the others keep their names', async () => {
  const { threadFolderOf } = await import('./thread/recipientList');
  n = 0;
  const thread = threadOf([message(claude('ses_a'), 29), message(claude('ses_b'), 30)]);
  expect(threadFolderOf('ses_b', thread, null, null)).toBe('harbor');
  expect(threadFolderOf('ses_b', thread, null, { sessions: [] })).toBe('harbor');
});

test.skipIf(!hasDom)('agents a reply started are called the same on its line and over their messages, whoever writes first', async () => {
  labels.setSessionLabels({ ses_own: 'Harbor main agent' });
  const start = (reply: InboxMessageWire, session: string, label: string, minute: number) => ({ ...message(YOU, minute), reply_to: reply.id, to: { host: 'claude-code', session }, started_with: { reply: reply.id, label } });
  const kept = [['ses_own', 'Claude Code'], ['ses_a', 'Claude Code 2'], ['ses_b', 'Claude Code 3']].map(([session, name]) => ({ session: session!, name: name! }));
  const first = { ...message(claude('ses_own'), 29), agent_names: kept };
  const reply = message(YOU, 30);
  const sent = [first, reply, start(reply, 'ses_a', 'New Claude Code 2', 31), start(reply, 'ses_b', 'New Claude Code 2', 32)];
  const line = () => document.querySelector('[data-started-names]')?.textContent;
  await render(threadOf(sent));
  expect(line()).toBe(' · started Claude Code 2, Claude Code 3');
  await rerender(threadOf([...sent, message(claude('ses_b'), 33), message(claude('ses_a'), 34)]));
  expect(names().filter((name) => name?.startsWith('Claude Code'))).toEqual(['Claude Code 3', 'Claude Code 2']);
  expect(line()).toBe(' · started Claude Code 2, Claude Code 3');
});
