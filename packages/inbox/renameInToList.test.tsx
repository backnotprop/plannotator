/**
 * Rename… on an agent's row of the reply's "to" list (the owner's pick, "Rename in the thread", 2026-11-30): the real
 * thread pane and the real sidebar Agents section side by side, the name kept through the Inbox's real faces route on
 * a temp folder behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: a row with no ⋯, or a menu with more than Rename…; a field that is not the sidebar's (its name,
 * its keys, an empty name resetting); a rename that does not show at once in the list, the thread's author lines and
 * the sidebar, or that the sidebar's rename does not see; Remove moved or changed by it; Escape closing the whole list
 * instead of the field; focus left on the page; a phone's sheet with no way to rename.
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
import type { MachineView } from './api';
import { createInboxAgentFacesFile } from '../shared/inbox/agent-faces';
import { createInboxAgentFaces } from '../server/inbox-agent-faces';
import { expectFocusOn } from '../../tests/helpers/focus';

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
const { AgentsSection } = (hasDom ? await import('./agents/AgentsSection') : {}) as typeof import('./agents/AgentsSection');
const faces = (hasDom ? await import('./agents/agentFaces') : {}) as typeof import('./agents/agentFaces');
const motion = (hasDom ? await import('./agents/motion') : {}) as typeof import('./agents/motion');
const { setInboxAgents } = (hasDom ? await import('./agentsList') : {}) as typeof import('./agentsList');
const labels = (hasDom ? await import('./sessionLabels') : {}) as typeof import('./sessionLabels');
const { replyDraftUnsaved } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');
const { machinesModel } = await import('./machines');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-01T10:00:00.000Z' };
const CLAUDE = { kind: 'agent' as const, host: 'claude-code', session: 'ses_claude', name: null };
const PI = { kind: 'agent' as const, host: 'pi', session: 'ses_pi', name: null };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const M2 = 'msg_01M4H7AAAAAAAAAAAAAAAAAAAA';

const message = (id: string, author: InboxMessageWire['author'], minute: number): InboxMessageWire => ({
  id,
  project_id: PROJECT.id,
  thread_id: M1,
  reply_to: id === M1 ? null : M1,
  author,
  subject: id === M1 ? 'Rollback notes' : null,
  body: `Message ${id.slice(-4)}.`,
  created_at: `2026-11-01T10:${String(minute).padStart(2, '0')}:00.000Z`,
  resolved_at: null,
  idempotency_key: null,
  wakes: true,
});
const THREAD: InboxThread = { thread_id: M1, project: PROJECT, subject: 'Rollback notes', thread_name: null, resolved_at: null, messages: [message(M1, CLAUDE, 41), message(M2, PI, 45)] };
const agent = (session: string, host: string): InboxAgent => ({ id: session, session, host, project: { id: PROJECT.id, name: 'harbor' }, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null });
const live = (session: string, host: string) => ({ session, host, kind: 'live', name: null, project: PROJECT, started_at: null, last_at: '2026-11-01T10:50:00.000Z', busy: false, idle_since: null, taggable: true, owner: false, wrote_thread: true });

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let saved: Record<string, unknown>[] = [];
let file: ReturnType<typeof createInboxAgentFacesFile>;

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  saved = [];
  window.localStorage.clear();
  motion.agentMotionOptions.simulatedDom = true;
  faces.resetAgentFaces();
  labels.setSessionLabels({});
  setInboxAgents([{ agents: [agent('ses_claude', 'claude-code'), agent('ses_pi', 'pi')], total: 2, ended_today: 0 }]);
  file = createInboxAgentFacesFile(join(mkdtempSync(join(tmpdir(), 'pn-rename-in-to-list-')), 'inbox'), () => {});
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const route = createInboxAgentFaces({ file, serverSession: 'srv', readBody: async (req) => (await req.json()) as Record<string, unknown>, json }).route;
  const taggable = [live('ses_claude', 'claude-code'), live('ses_pi', 'pi')];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (url.pathname === '/api/inbox/agent-faces') {
      if (init?.method === 'POST') saved.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return (await route(new Request(url, { method: init?.method ?? 'GET', ...(init?.body ? { body: init.body } : {}) }), url)) ?? json({}, 404);
    }
    if (init?.method === 'POST') return url.pathname.endsWith('/draft') ? json({ draft: { thread_id: M1, body: '', updated_at: new Date().toISOString() } }) : json({ questions: [] });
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

async function render(phone = false, machine: MachineView | null = null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <div className="pn-inbox">
        <AgentsSection machines={machinesModel([])} rows={[]} machineId={null} agentId={null} page="inbox" closed={false} onToggle={() => {}} labelId="l" bodyId="b" header={() => null} onAgentFilter={() => {}} onMessageAgent={() => {}} onAddAgent={() => {}} pick={(go) => go} phone={phone} onRename={async () => true} />
        <ThreadPane thread={THREAD} machine={machine} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} />
      </div>,
    ),
  );
  await settle();
  // Open the reply box, then the "to" list (a computer's chip, a phone's pill).
  const reply = [...host.querySelectorAll<HTMLButtonElement>('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply')!;
  act(() => reply.click());
  await settle();
  act(() => host!.querySelector<HTMLButtonElement>('[data-recipient]')!.click());
  await settle();
}

const row = (session: string) => document.querySelector<HTMLElement>(`[data-recipient-list] [data-recipient-row="${session}"]`)!;
const field = () => document.querySelector<HTMLInputElement>('[data-recipient-list] input.ib-proj-rename');
const sidebarName = (session: string) => document.querySelector(`[data-sidebar-agent="${session}"] .ib-proj .ib-name`)?.textContent;
/** The messages' author names (in a thread of two sessions, the session's name leads). */
const authorLabels = () => [...document.querySelectorAll('[data-message-article] .ib-fl-nm')].map((el) => el.textContent);

async function openMore(session: string) {
  const more = row(session).querySelector<HTMLElement>('[data-recipient-more]')!;
  await act(async () => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    more.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    more.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    more.click();
  });
  await settle();
}
async function pickRename(session: string) {
  await act(async () => document.querySelector<HTMLElement>(`[data-recipient-menu="${session}"] [data-recipient-action="rename"]`)!.click());
  await settle();
}
async function rename(session: string) {
  await openMore(session);
  await pickRename(session);
}
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field()!, text);
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function key(name: string) {
  await act(async () => {
    field()!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  await settle();
}

test.skipIf(!hasDom)('⋯ → Rename… → Enter: the name shows at once in the "to" list, the thread\'s author lines and the sidebar; focus goes back to the row\'s ⋯', async () => {
  await render();
  // Unnamed, the sidebar names it by its project (the `list` ladder), the thread by its agent (the `thread` ladder).
  expect(sidebarName('ses_pi')).toBe('harbor');
  expect(authorLabels()).not.toContain('Harbor rollback');
  const more = row('ses_pi').querySelector<HTMLElement>('[data-recipient-more]')!;
  expect(more.getAttribute('aria-label')).toBe('Pi options');
  await openMore('ses_pi');
  expect([...document.querySelectorAll('[data-recipient-menu="ses_pi"] [role="menuitem"]')].map((el) => el.textContent?.trim())).toEqual(['Rename…']);
  await pickRename('ses_pi');
  // The sidebar's field: its name, the name it holds, its placeholder (what an empty name gives back), in the row.
  expect(row('ses_pi').contains(field())).toBe(true);
  expect(field()!.getAttribute('aria-label')).toBe('Agent name');
  expect(field()!.value).toBe('Pi');
  expect(field()!.placeholder).toBe('Pi');
  expectFocusOn(field(), 'the agent name field');
  // The list stays open around the field, the other row as it was.
  expect(row('ses_claude').querySelector('.ib-rpick-name')).not.toBeNull();
  await type('Harbor rollback');
  await key('Enter');
  expect(field()).toBeNull();
  expect(saved.map(({ serverSession: _, ...change }) => change)).toEqual([{ agent: 'ses_pi', sessions: [], name: 'Harbor rollback' }]);
  expect(file.wire().faces.ses_pi?.name).toBe('Harbor rollback');
  expect(row('ses_pi').querySelector('.ib-rpick-l')?.textContent).toBe('Harbor rollback');
  expect(authorLabels()).toContain('Harbor rollback · Pi');
  expect(sidebarName('ses_pi')).toBe('Harbor rollback');
  expectFocusOn(row('ses_pi').querySelector('[data-recipient-more]'), 'Pi options');
  // Then the other row picked alone: the list closes with the ⋯ that had focus, and focus is back in the reply's words.
  await act(async () => row('ses_claude').querySelector<HTMLElement>('.ib-rpick-name')!.click());
  await settle();
  expect(document.querySelector('[data-recipient-list]')).toBeNull();
  expectFocusOn(host!.querySelector('.ib-rbox textarea'), 'the reply box');
});

test.skipIf(!hasDom)("a linked computer's thread: a row whose agent the agents' list knows has its ⋯; one it does not list (an ended agent) has none, so its name is never kept on this computer", async () => {
  setInboxAgents([{ agents: [agent('ses_claude', 'claude-code')], total: 1, ended_today: 0 }]);
  await render(false, { id: 'mch_laptop', name: 'Laptop', self: false, state: 'online', since: '2026-11-02T09:00:00.000Z', reason: null, version: '0.29.5', address: null, both_ways: true, waiting: 0, marks: ['agent-name'] });
  expect(row('ses_claude').querySelector('[data-recipient-more]')).not.toBeNull();
  expect(row('ses_pi')).not.toBeNull();
  expect(row('ses_pi').querySelector('[data-recipient-more]')).toBeNull();
});

test.skipIf(!hasDom)('↓ and ↑ in the rename field stay in the field: the list\'s own arrow keys never take a rename\'s focus (which would end it)', async () => {
  await render();
  await rename('ses_pi');
  await type('Fern notes');
  const before = field()!;
  before.focus();
  await key('ArrowDown');
  await key('ArrowUp');
  expect(field()).toBe(before);
  expect(document.activeElement === before).toBe(true);
  expect(field()!.value).toBe('Fern notes');
});

test.skipIf(!hasDom)('Escape cancels the field and leaves the list open; an empty name gives a renamed agent its own name back; Remove is where it was, after the ⋯', async () => {
  await render();
  const order = (session: string) => [...row(session).children].map((el) => el.className);
  expect(order('ses_pi')).toEqual(['ib-rpick-name', 'ib-rpick-dots', 'ib-rpick-rm', 'ib-rpick-tick']);
  expect(row('ses_pi').querySelector('[data-recipient-remove]')!.getAttribute('aria-label')).toBe('Remove Pi from this thread');
  await rename('ses_pi');
  // While the name is the field: no ⋯ and no Remove beside it.
  expect(row('ses_pi').querySelector('[data-recipient-remove], [data-recipient-more]')).toBeNull();
  await type('Fern notes');
  await key('Escape');
  expect(field()).toBeNull();
  expect(row('ses_pi')).not.toBeNull();
  expect(saved).toEqual([]);
  expectFocusOn(row('ses_pi').querySelector('[data-recipient-more]'), 'Pi options');
  expect(order('ses_pi')).toEqual(['ib-rpick-name', 'ib-rpick-dots', 'ib-rpick-rm', 'ib-rpick-tick']);

  await rename('ses_claude');
  await type('Ledger review');
  await key('Enter');
  expect(sidebarName('ses_claude')).toBe('Ledger review');
  await rename('ses_claude');
  expect(field()!.value).toBe('Ledger review');
  await type('');
  await key('Enter');
  expect(file.wire().faces.ses_claude).toBeUndefined();
  expect(row('ses_claude').querySelector('.ib-rpick-l')?.textContent).toBe('Claude Code');
  expect(sidebarName('ses_claude')).toBe('harbor');
});

test.skipIf(!hasDom)('a phone: each agent row of the sheet has its ⋯; Rename… puts the field in the row, and Enter shows the name in the sheet and the sidebar', async () => {
  await render(true);
  const sheetRow = () => document.querySelector<HTMLElement>('[data-sheet] [data-recipient-row="ses_pi"]')!;
  expect(sheetRow().querySelector('[data-recipient-more]')!.getAttribute('aria-label')).toBe('Pi options');
  await rename('ses_pi');
  expect(sheetRow().getAttribute('data-recipient-rename')).toBe('ses_pi');
  // Still the list's option, as the row it stands in for.
  expect(sheetRow().getAttribute('role')).toBe('option');
  expect(field()!.value).toBe('Pi');
  await type('Quill drafts');
  await key('Enter');
  expect(field()).toBeNull();
  expect(sheetRow().querySelector('.ib-sheet-t')?.textContent).toBe('Quill drafts');
  expect(sidebarName('ses_pi')).toBe('Quill drafts');
  // The sheet stayed open, and a press on the ⋯ never picked the row.
  expect(document.querySelector('[data-sheet][data-recipient-list]')).not.toBeNull();
});
