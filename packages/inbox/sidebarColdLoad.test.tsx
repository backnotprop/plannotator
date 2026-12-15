/**
 * A cold load draws the sidebar before its settings read and its first list read land. Nothing the person sees in
 * it may move when they do: the Board row a switch adds, the Agents section and the Projects rows arrive under what
 * was already drawn, never above it. What regresses if this fails: the sidebar jumps on every load, the empty
 * Projects line ("Projects appear here…") flashes for a person who has projects, and Projects is pushed down by Agents.
 *
 * The whole window (InboxApp) over a stubbed fetch and EventSource whose settings and list reads the test lets land
 * one at a time; no Inbox. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, afterAll, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const { resetPageSessionForTests } = (hasDom ? await import('./api') : {}) as typeof import('./api');
const { readSettingsAtLoad } = (hasDom ? await import('./settingsAtLoad') : {}) as typeof import('./settingsAtLoad');

const SESSION = 'srv_sidebar_cold_load';
const settings = {
  serverSession: SESSION,
  version: '0.29.0',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: ['plannotator', 'inbox', 'mcp'],
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed: true, allowed_origin: null },
  board: { on: true },
  experimental: { decision_mode: { on: true, env: null }, grid: { on: false, env: null } },
};
const AT = '2026-12-15T09:00:00.000Z';
const harbor = { id: 'prj_harbor', name: 'harbor' };
const thread = {
  thread_id: 'msg_harbor',
  project_id: harbor.id,
  subject: 'Run it tonight or wait for Monday?',
  author: { kind: 'agent', host: 'claude-code', session: 'ses_harbor', name: 'Claude Code' },
  created_at: AT,
  last_at: AT,
  last_author: 'agent',
  message_count: 1,
  resolved_at: null,
  questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: 'Run it tonight or wait for Monday?', actions: 0 },
  waiting_on_person: true,
  project: harbor,
  waiting_since: AT,
  unseen: 1,
  last_agent_at: AT,
  section: 'waiting',
  unread: true,
};
const section = (id: string, label: string, threads: unknown[] = []) => ({ id, label, threads });
const list = () => ({
  serverSession: SESSION,
  version: '0.29.0',
  cursor: 1,
  update: null,
  notice: null,
  projects: [{ ...harbor, key: 'harbor-aaaaaa', root: '/src/harbor', created_at: AT, threads: 1, unread: 1, listed: 1, archived: 0 }],
  project: null,
  sections: [section('stopped', 'Stopped on you'), section('holding', 'Holding'), section('waiting', 'Waiting on you', [thread]), section('new', 'New since you looked'), section('sent', 'Sent'), section('quiet', 'Quiet')],
  agents: [{ agents: [{ id: 'ses_harbor', session: 'ses_harbor', host: 'claude-code', project: harbor, state: 'waiting', waiting: 1, live: false, started_at: null, last_seen_at: AT, first_thread: { id: 'msg_harbor', name: thread.subject } }] }],
});

let release: Record<'settings' | 'list', (() => void)[]> = { settings: [], list: [] };
let listFails = false;
let savedFetch: typeof fetch;
let savedEventSource: unknown;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).split('?')[0]!;
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url === '/api/inbox/settings' && (init?.method ?? 'GET') === 'GET') {
      await new Promise<void>((go) => release.settings.push(go));
      return answer(settings);
    }
    if (url === '/api/inbox/threads') {
      await new Promise<void>((go) => release.list.push(go));
      return listFails ? answer({ error: { code: 'down', message: 'The Inbox is not answering.' } }, 500) : answer(list());
    }
    if (url === '/api/inbox/health') return answer({ serverSession: SESSION, version: '0.29.0', follows: [SESSION] });
    return answer({ error: { code: 'not_found', message: 'Not here.' } }, 404);
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    removeEventListener() {}
    close() {}
  };
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
});

afterEach(() => {
  if (!hasDom) return;
  for (const go of [...release.settings, ...release.list]) go();
  release = { settings: [], list: [] };
  listFails = false;
  resetPageSessionForTests();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await pause(30);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** What the person sees in the sidebar's flow from the top (the foot keeps to the bottom), none inside a part still held. */
function seen(): string[] {
  const aside = host!.querySelector('aside.ib-side');
  if (!aside) return [];
  return [...aside.querySelectorAll<HTMLElement>('[data-sidebar-item], [data-sheet-section], [data-agents-section]')]
    .filter((el) => !el.closest('[data-held], .ib-side-foot'))
    .map((el) => el.dataset.sidebarItem ?? (el.dataset.sheetSection ? `section:${el.dataset.sheetSection}` : 'section:agents'));
}

/** Drawn later, a row the person saw first never has another put above it. */
function keptAbove(before: readonly string[], after: readonly string[]) {
  expect(after.slice(0, before.length)).toEqual([...before]);
}

async function land(read: 'settings' | 'list') {
  await until(() => release[read].length > 0, `the ${read} read`);
  await act(async () => release[read].shift()!());
  await pause(150);
}

async function open() {
  window.location.hash = '';
  host = document.createElement('div');
  document.body.appendChild(host);
  // As the page does (apps/inbox/index.tsx): the settings read goes out before the first draw.
  readSettingsAtLoad();
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  await until(() => seen().includes('inbox'), 'the sidebar');
}

test.skipIf(!hasDom)('the sidebar drawn before its reads land is not pushed down when they do', async () => {
  await open();
  const first = seen();
  expect(first).not.toContain('section:projects');

  await land('settings');
  const withSettings = seen();
  expect(withSettings).toContain('board');
  keptAbove(first, withSettings);

  await land('list');
  await until(() => seen().includes('section:projects'), 'Projects');
  const loaded = seen();
  keptAbove(withSettings, loaded);
  expect(loaded).toContain('section:agents');
  expect(host!.querySelector('aside.ib-side [data-sheet-section="projects"]')!.textContent).toContain('harbor');
}, 30_000);

test.skipIf(!hasDom)('a first list read that fails still shows the sidebar', async () => {
  listFails = true;
  await open();
  await land('settings');
  await land('list');
  await until(() => seen().includes('section:projects'), 'Projects after the failed read');
}, 30_000);
