/**
 * Who the person's messages went to, in a thread with several agents (thread/authorNames.tsx `sessionName`): the
 * head's "to …" and "· tagged …", the delivery lines under it and "You added … to this thread" name a session as its
 * own messages and the reply's "to" list do. The real thread pane, the agents' list set by hand, a rename kept
 * through the Inbox's real faces route on a temp folder behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: the author line saying "harbor-api" or "Claude Code 2" while the person's message right under it
 * says "to Claude Code"; a delivery line or an add line naming the session another way; a rename on a message left
 * off the "to" line; a thread with one agent no longer saying its agent.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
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

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-01T10:00:00.000Z' };
const T = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const idOf = (i: number) => (i === 0 ? T : `msg_01M4H7AAAAAAAAAAAAAAAAAA${String(i).padStart(2, '0')}`);
const at = (minute: number) => `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
const claude = (session: string) => ({ kind: 'agent' as const, host: 'claude-code', session, name: null });
const YOU = { kind: 'person' as const };
const to = (session: string) => ({ host: 'claude-code', session });

const message = (i: number, author: InboxMessageWire['author'], minute: number, over: Partial<InboxMessageWire> = {}): InboxMessageWire => ({
  id: idOf(i),
  project_id: PROJECT.id,
  thread_id: T,
  reply_to: i === 0 ? null : T,
  author,
  subject: i === 0 ? 'Retry queue for webhook deliveries' : null,
  body: `Note ${minute}.`,
  created_at: at(minute),
  resolved_at: null,
  idempotency_key: null,
  wakes: true,
  ...over,
});

/**
 * Claude Code (ses_a) asks; the person adds a second Claude Code (ses_b) with `@`; it writes; the person answers it
 * (delivered), then ses_a writes again, then the person answers ses_b once more (waiting).
 */
const TWO = (): InboxMessageWire[] => [
  message(0, claude('ses_a'), 29),
  message(1, YOU, 30, { tags: [{ host: 'claude-code', session: 'ses_b', label: 'Claude Code (another session)', wakes: true, joined: true, delivery: { state: 'delivered', host: 'claude-code', session: 'ses_b', at: at(30) } }] }),
  message(2, claude('ses_b'), 31),
  message(3, YOU, 32, { reply_to: idOf(2), to: to('ses_b'), delivery: { state: 'delivered', host: 'claude-code', session: 'ses_b', at: at(32) } }),
  message(4, claude('ses_a'), 33),
  message(5, YOU, 34, { reply_to: idOf(2), to: to('ses_b') }),
];
const threadOf = (messages: InboxMessageWire[]): InboxThread => ({ thread_id: T, project: PROJECT, subject: 'Retry queue for webhook deliveries', thread_name: null, resolved_at: null, messages });
const agent = (session: string): InboxAgent => ({ id: session, session, host: 'claude-code', project: { id: PROJECT.id, name: 'harbor' }, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null });
const setAgents = (agents: InboxAgent[]) => act(() => setInboxAgents([{ agents, total: agents.length, ended_today: 0 }]));
const live = (session: string) => ({ session, host: 'claude-code', kind: 'live', name: null, project: PROJECT, started_at: null, last_at: at(50), busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: true });

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let file: ReturnType<typeof createInboxAgentFacesFile>;

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  window.localStorage.clear();
  faces.resetAgentFaces();
  labels.setSessionLabels({});
  file = createInboxAgentFacesFile(join(mkdtempSync(join(tmpdir(), 'pn-thread-to-names-')), 'inbox'), () => {});
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const route = createInboxAgentFaces({ file, serverSession: 'srv', readBody: async (req) => (await req.json()) as Record<string, unknown>, json }).route;
  const sessions = [live('ses_a'), live('ses_b')];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (url.pathname === '/api/inbox/agent-faces') return (await route(new Request(url, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) }), url)) ?? json({}, 404);
    if (init?.method === 'POST') return url.pathname.endsWith('/draft') ? json({ draft: { thread_id: T, body: '', updated_at: new Date().toISOString() } }) : json({ questions: [] });
    if (url.pathname.endsWith('/draft')) return json({ draft: null });
    if (url.pathname.includes('/taggable')) return json({ serverSession: 's', owner: null, sessions });
    if (url.pathname.includes('/attachments')) return json({ serverSession: 's', attachments: [], annotations: [] });
    const asker = url.searchParams.get('asker');
    if (url.pathname.includes('/sessions')) return json({ serverSession: 's', home: '/home/me', project: PROJECT, ...(asker ? { asker: { session: asker, live: true } } : {}), sessions: sessions.map((s) => ({ session: s.session, host: s.host, started_at: s.last_at, last_seen_at: s.last_at, busy: false, idle_since: null, wrote_thread: true })) });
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

async function render(thread: InboxThread) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <div className="pn-inbox">
        <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} onMessageAgent={{ open: () => {}, linked: false }} />
      </div>,
    ),
  );
  await settle();
}

const article = (i: number) => document.querySelector<HTMLElement>(`[data-message-article="${idOf(i)}"]`)!;
/** A message head's "to …" words, spaces made one. */
const toLine = (i: number) => article(i).querySelector('.ib-to')!.textContent!.replace(/\s+/g, ' ').trim();
const deliveredUnder = (i: number) => article(i).querySelector('.ib-delivered .ib-dl-text')?.textContent ?? null;
/** The newest reply's own delivery line (its owner's). */
const ownerLine = () => document.querySelector('[data-delivery][data-owner], .ib-pfoot .ib-delivered, .ib-delivered[data-delivery]:not([data-delivery="delivered"])')?.textContent ?? '';
const addLine = () => document.querySelector('[data-thread-move="added"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const authorOf = (i: number) => article(i).querySelector('.ib-fl-nm [data-author-name], .ib-fl-nm bdi')?.textContent ?? '';

test.skipIf(!hasDom)('a second Claude Code with no name of its own: the person\'s messages, their delivery lines and the add line all say "Claude Code 2", as its own messages do', async () => {
  setAgents([agent('ses_a'), agent('ses_b')]);
  await render(threadOf(TWO()));
  expect(authorOf(2)).toBe('Claude Code 2');
  expect(toLine(3)).toBe('to Claude Code 2');
  expect(deliveredUnder(3)).toStartWith('Delivered to Claude Code 2,');
  expect(toLine(5)).toBe('to Claude Code 2');
  expect(ownerLine()).toContain('Claude Code 2');
  expect(toLine(1)).toContain('Claude Code 2');
  expect(toLine(1)).not.toContain('another session');
  expect(addLine()).toContain('Claude Code 2');
});

test.skipIf(!hasDom)('a session with a name of its own: "to harbor-api" under its message, and on its delivery lines and the add line', async () => {
  setAgents([agent('ses_a'), agent('ses_b')]);
  act(() => labels.setSessionLabels({ ses_b: 'harbor-api' }));
  await render(threadOf(TWO()));
  expect(authorOf(2)).toBe('harbor-api');
  expect(toLine(3)).toBe('to harbor-api');
  expect(deliveredUnder(3)).toStartWith('Delivered to harbor-api,');
  expect(toLine(5)).toBe('to harbor-api');
  expect(ownerLine()).toContain('harbor-api');
  expect(toLine(1)).toContain('harbor-api');
  expect(addLine()).toContain('harbor-api');
  // The swarm's ghost thread: a member's words to that session say "to harbor-api", by the names the open pane holds.
  const { ghostToWords } = await import('./swarm/swarmModel');
  const { authorNamesOf } = await import('./thread/authorNameContext');
  expect(ghostToWords({ tags: [{ host: 'claude-code', session: 'ses_b', label: 'Claude Code', wakes: true }] }, authorNamesOf(T))).toBe('harbor-api');
});

test.skipIf(!hasDom)('Rename… on a message: the "to" lines and the delivery line say the new name at once', async () => {
  setAgents([agent('ses_a'), agent('ses_b')]);
  await render(threadOf(TWO()));
  expect(toLine(3)).toBe('to Claude Code 2');
  const name = [...document.querySelectorAll<HTMLButtonElement>('[data-author-name="ses_b"]')].at(-1)!;
  await act(async () => {
    name.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    name.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    name.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    name.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    name.click();
  });
  await settle();
  await act(async () => document.querySelector<HTMLElement>('[data-author-menu="ses_b"] [data-agent-action="rename"]')!.click());
  await settle();
  const field = () => document.querySelector<HTMLInputElement>('[data-message-article] input.ib-proj-rename')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'harbor-api');
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await settle();
  expect(file.wire().faces.ses_b?.name).toBe('harbor-api');
  expect(toLine(3)).toBe('to harbor-api');
  expect(toLine(5)).toBe('to harbor-api');
  expect(deliveredUnder(3)).toStartWith('Delivered to harbor-api,');
});

test('a Sent row says "To <its own name>" where the thread names the session so (two agents or more); one agent\'s row says its agent', async () => {
  const { countWords } = await import('./components/rowParts');
  const p = (session: string) => ({ host: 'claude-code', session, name: null });
  const row = (participants: ReturnType<typeof p>[]) => ({ thread_id: T, section: 'sent', addressee: { host: 'claude-code', session: 'ses_b' }, author: YOU, participants, sent: null, read_at: null, resolved_at: null }) as unknown as Parameters<typeof countWords>[0];
  const named = Object.assign(Object.create(null), { ses_b: 'harbor-api' }) as Record<string, string>;
  expect(countWords(row([p('ses_a'), p('ses_b')]), 0, false, named)?.full).toBe('To harbor-api');
  expect(countWords(row([p('ses_a'), p('ses_b')]), 0, false, null)?.full).toBe('To Claude Code');
  expect(countWords(row([p('ses_b')]), 0, false, named)?.full).toBe('To Claude Code');
});

test.skipIf(!hasDom)('a thread with one agent still says its agent: "to Claude Code", whatever the session is called', async () => {
  setAgents([agent('ses_a')]);
  act(() => labels.setSessionLabels({ ses_a: 'harbor-api' }));
  await render(threadOf([message(0, claude('ses_a'), 29), message(1, YOU, 30, { to: to('ses_a'), delivery: { state: 'delivered', host: 'claude-code', session: 'ses_a', at: at(30) } }), message(2, claude('ses_a'), 31)]));
  expect(toLine(1)).toBe('to Claude Code');
  expect(deliveredUnder(1)).toStartWith('Delivered to Claude Code,');
});
