/**
 * The notifications offer above the list ("Get a desktop notice when an agent needs you.") is drawn with the first
 * rows, never inserted above rows already on screen. What regresses if this fails: on every cold load the offer
 * arrived seconds after the rows (it waited for the agent-note dialog's decision, which takes a second agents read)
 * and pushed the list down just as the person tapped a row; 200 px on a phone. A person who pressed Not now never
 * sees it, not even for a frame.
 *
 * The whole window (InboxApp) over a stubbed fetch, EventSource and Notification; no Inbox. DOM-gated: runs under
 * DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');
const { resetPageSessionForTests } = (hasDom ? await import('./api') : {}) as typeof import('./api');
const { readSettingsAtLoad } = (hasDom ? await import('./settingsAtLoad') : {}) as typeof import('./settingsAtLoad');

const SESSION = 'srv_notice_offer_place';
const AT = '2026-12-15T09:00:00.000Z';
let dismissed = false;
/** How long the settings' answer takes, in ms: past 0 the rows draw before it. */
let settingsTake = 0;
/** No thread yet: the first-run screen. */
let empty = false;
let poke: (() => void) | null = null;
const settings = () => ({
  serverSession: SESSION,
  version: '0.29.0',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: ['plannotator', 'inbox', 'mcp'],
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed, allowed_origin: null },
  sound: { enabled: true, volume: 60, when: 'messages', dialog_shown_for: null, dialog_due: false },
  reveal: { next: null, ahead: [], aside: [], setup: true, line: false, again_in: null },
  experimental: { decision_mode: { on: true, env: null }, grid: { on: false, env: null } },
});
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
  projects: empty ? [] : [{ ...harbor, key: 'harbor-aaaaaa', root: '/src/harbor', created_at: AT, threads: 1, unread: 1, listed: 1, archived: 0 }],
  project: null,
  sections: [section('stopped', 'Stopped on you'), section('holding', 'Holding'), section('waiting', 'Waiting on you', empty ? [] : [thread]), section('new', 'New since you looked'), section('sent', 'Sent'), section('quiet', 'Quiet')],
});

let savedFetch: typeof fetch;
let savedEventSource: unknown;
let savedNotification: unknown;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).split('?')[0]!;
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url === '/api/inbox/settings' && (init?.method ?? 'GET') === 'GET') {
      if (settingsTake > 0) await new Promise((r) => setTimeout(r, settingsTake));
      return answer(settings());
    }
    if (url === '/api/inbox/threads') return answer(list());
    if (url === '/api/inbox/health') return answer({ serverSession: SESSION, version: '0.29.0', follows: [SESSION] });
    return answer({ error: { code: 'not_found', message: 'Not here.' } }, 404);
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
      if (type === 'record') poke = () => listener({ data: '' } as MessageEvent<string>);
    }
    removeEventListener() {}
    close() {}
  };
  savedNotification = (window as unknown as Record<string, unknown>).Notification;
  (window as unknown as Record<string, unknown>).Notification = class {
    static get permission() {
      return 'default';
    }
    static requestPermission() {
      return Promise.resolve('default');
    }
  };
});

afterAll(() => {
  if (!hasDom) return;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
  (window as unknown as Record<string, unknown>).Notification = savedNotification;
});

afterEach(() => {
  if (!hasDom) return;
  dismissed = false;
  settingsTake = 0;
  empty = false;
  poke = null;
  resetPageSessionForTests();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const rows = () => host!.querySelector('.ib-lbody [data-thread-id]');
const offer = () => host!.querySelector('.ib-listcol [data-notification-ask]');

/** Draws the window and watches it: whether the offer was there in every draw that had rows, and whether it ever showed. */
async function load(ms: number) {
  window.location.hash = '';
  host = document.createElement('div');
  document.body.appendChild(host);
  readSettingsAtLoad();
  const seen = { rows: false, rowsWithoutOffer: false, rowsWithHeldSidebar: false, offer: false };
  const look = () => {
    if (offer()) seen.offer = true;
    if (!rows()) return;
    seen.rows = true;
    if (!offer()) seen.rowsWithoutOffer = true;
    if (host!.querySelector('.ib-side [data-sidebar-item][data-held]')) seen.rowsWithHeldSidebar = true;
  };
  const watcher = new MutationObserver(look);
  watcher.observe(host, { childList: true, subtree: true, attributes: true });
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  for (let waited = 0; waited < ms; waited += 50) await pause(50);
  watcher.disconnect();
  look();
  return seen;
}

test.skipIf(!hasDom)('the offer is drawn with the first rows, not seconds later above them', async () => {
  const seen = await load(3500);
  expect(seen.rows).toBe(true);
  expect(seen.rowsWithoutOffer).toBe(false);
  expect(offer()!.getAttribute('data-notification-ask')).toBe('ask');
}, 30_000);

// What regresses: the list read starts in the page's head and its answer came first, so on every load the rows were
// drawn alone and the line, the sidebar and the header's words came 50 ms to 1 s later, moving the rows down.
test.skipIf(!hasDom)('settings a little behind the list: the first rows already have the offer and the sidebar', async () => {
  settingsTake = 150;
  const seen = await load(1500);
  expect(seen.rows).toBe(true);
  expect(seen.rowsWithoutOffer).toBe(false);
  expect(seen.rowsWithHeldSidebar).toBe(false);
}, 30_000);

// What regresses: the line was decided before the settings had come, so it stayed away for the whole load, and a person
// whose Inbox moved to another address got no notifications and no word of it.
test.skipIf(!hasDom)('settings that come after the rows: the offer still comes, on that load', async () => {
  settingsTake = 1000;
  const seen = await load(3500);
  expect(seen.rows).toBe(true);
  expect(seen.rowsWithoutOffer).toBe(true);
  expect(offer()!.getAttribute('data-notification-ask')).toBe('ask');
}, 30_000);

test.skipIf(!hasDom)('Not now pressed on an earlier load: the offer never shows, not even for a moment', async () => {
  dismissed = true;
  const seen = await load(3500);
  expect(seen.rows).toBe(true);
  expect(seen.offer).toBe(false);
}, 30_000);

test.skipIf(!hasDom)('the first-run screen, then the first thread on that load: the offer comes with its row', async () => {
  empty = true;
  const first = await load(3500);
  expect(host!.querySelector('[data-inbox-empty]')).not.toBeNull();
  expect(first.rows).toBe(false);
  empty = false;
  const seen = { rows: false, rowsWithoutOffer: false };
  const watcher = new MutationObserver(() => {
    if (!rows()) return;
    seen.rows = true;
    if (!offer()) seen.rowsWithoutOffer = true;
  });
  watcher.observe(host!, { childList: true, subtree: true, attributes: true });
  act(() => poke!());
  for (let waited = 0; waited < 1500; waited += 50) await pause(50);
  watcher.disconnect();
  expect(seen.rows).toBe(true);
  expect(seen.rowsWithoutOffer).toBe(false);
  expect(offer()!.getAttribute('data-notification-ask')).toBe('ask');
}, 30_000);
