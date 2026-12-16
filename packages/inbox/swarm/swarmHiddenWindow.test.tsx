/**
 * Swarm ships hidden (the owner, 2026-12-02: experimental, off by default, no announcement). The window's main surfaces
 * with the switch off, each in the real component over a mocked fetch: New message (a computer's, with To's list
 * open, and a phone's, with its sheet open), a thread with two agents whose read still carries a swarm (made while it
 * was on) with the reply box's "to" list open, and Settings (General, Capabilities, a phone's list). What this
 * catches: anything that names Swarm or its ghost thread (text, an accessible name, a `data-swarm*` / `data-ghost*`
 * hook) drawn while it is off, other than its own row in Settings → Capabilities → Experimental. The per-surface
 * behaviour off is swarmCompose, swarmPhoneList, swarmReply, swarmThread and swarmPlanCard's.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import type { TaggableSession } from '../api';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { replyDraftUnsaved } = (hasDom ? await import('../replyDraft') : {}) as typeof import('../replyDraft');
const { adoptSwarmOn } = (hasDom ? await import('./swarmOn') : {}) as typeof import('./swarmOn');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-01T10:00:00.000Z' };
const ROOT_ID = 'msg_01M9HIDDENWNDW00000000000A';
const REPLY_ID = 'msg_01M9HIDDENWNDW00000000000B';
const OTHER_ID = 'msg_01M9HIDDENWNDW00000000000C';
const GHOST_ID = 'msg_01M9HIDDENWNDW00000000000G';

/** What a thread made while Swarm was on still has: its swarm record (an Inbox that is off does not send it; a window must not draw it if one does). */
const SWARM: InboxThreadSwarm = {
  on: true,
  ghost_id: GHOST_ID,
  ghost_unread: 2,
  members: [
    { session: 'ses_claude', host: 'claude-code', name: 'Claude Code', joined: true, state: 'working', doing: { text: 'Reading the exporter', at: '2026-12-01T10:04:00.000Z' } },
    { session: 'ses_codex', host: 'codex', name: 'Codex', joined: true, state: 'idle', doing: null },
  ],
};

/** Charlie Dunn's message to Claude Code and Codex, and each one's reply. */
function twoAgents(): InboxThread {
  const root = {
    id: ROOT_ID,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: null,
    author: { kind: 'person' },
    subject: 'Split the export work',
    body: 'Split the export work between you.',
    created_at: '2026-12-01T10:01:00.000Z',
    resolved_at: null,
    idempotency_key: 'c1',
    to: { host: 'claude-code', session: 'ses_claude' },
    started_by_person: true,
    tags: [{ host: 'codex', session: 'ses_codex', wakes: true }],
  } as InboxMessageWire;
  const reply = (id: string, host: string, session: string, body: string, at: string): InboxMessageWire => ({
    id,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: ROOT_ID,
    author: { kind: 'agent', host, session, name: null },
    subject: null,
    body,
    created_at: at,
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  });
  const messages = [root, reply(REPLY_ID, 'claude-code', 'ses_claude', 'I take the exporter.', '2026-12-01T10:05:00.000Z'), reply(OTHER_ID, 'codex', 'ses_codex', 'I take the tests.', '2026-12-01T10:06:00.000Z')];
  return { thread_id: ROOT_ID, project: PROJECT, subject: root.subject, thread_name: null, resolved_at: null, messages, swarm: SWARM } as InboxThread;
}

const taggable = (session: string, host: string): TaggableSession => ({
  session,
  host,
  kind: 'live',
  name: null,
  project: PROJECT,
  started_at: null,
  last_at: '2026-12-01T10:06:00.000Z',
  busy: false,
  idle_since: null,
  taggable: true,
  owner: false,
  wrote_thread: true,
});
const live = (session: string, host: string) => ({ session, host, started_at: '2026-12-01T09:00:00.000Z', last_seen_at: '2026-12-01T10:06:00.000Z', busy: false, idle_since: null, last_thread: null });
const SESSIONS = [taggable('ses_claude', 'claude-code'), taggable('ses_codex', 'codex'), taggable('ses_pi', 'pi')];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** Which surface's `sessions` answer the mock gives: New message's (every project) or a thread's (its project). */
let surface: 'compose' | 'thread' = 'compose';

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  adoptSwarmOn(false);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes('/swarm')) return Response.json({ swarm: SWARM, ghost: [] });
    if (init?.method === 'POST') {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      // The Swarm tip's claim answered "show": a tip drawn while off would be caught.
      if (path.includes('/reveal')) return Response.json({ show: body.id === 'swarm_tip', reveal: { next: null }, board: { on: false }, steps: { on: false } });
      if (path.endsWith('/draft')) return Response.json({ draft: { thread_id: ROOT_ID, body: body.body, updated_at: new Date().toISOString() } });
      return Response.json({ questions: [] });
    }
    if (path.endsWith('/draft')) return Response.json({ draft: null });
    if (path.includes('/taggable')) return Response.json({ serverSession: 's', owner: null, sessions: SESSIONS });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
    if (path.includes('/sessions')) {
      if (surface === 'compose') {
        return Response.json({ serverSession: 's', home: '/home/charlie', projects: [{ project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, sessions: [live('ses_claude', 'claude-code'), live('ses_codex', 'codex'), live('ses_pi', 'pi')] }] });
      }
      const sessions = SESSIONS.map((t) => ({ session: t.session, host: t.host, started_at: t.last_at, last_seen_at: t.last_at, busy: false, idle_since: null, wrote_thread: true }));
      return Response.json({ serverSession: 's', home: '/home/charlie', project: PROJECT, sessions });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  globalThis.fetch = savedFetch;
  surface = 'compose';
  adoptSwarmOn(false);
});

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await settle(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function mount(node: ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

function remount(node: ReactNode) {
  act(() => root!.render(node));
}

async function tap(target: Element | null) {
  if (!target) throw new Error('nothing to press');
  act(() => target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
  await settle();
}

const HIDDEN = /swarm|ghost/i;
const NAMES = ['aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'title', 'placeholder', 'alt', 'value'];

/**
 * Every element in the page (dialogs and sheets are portalled to the body) whose own text, accessible name or hook
 * names Swarm or its ghost thread, outside `allowed`. Names given by `aria-labelledby` are another element's text, so
 * they are caught there.
 */
function swarmShown(allowed: Element | null = null): string[] {
  const found: string[] = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (allowed?.contains(el)) continue;
    const own = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join('');
    const named = NAMES.map((name) => el.getAttribute(name) ?? '').join(' ');
    const hooks = [...el.attributes].filter((attr) => /^data-(swarm|ghost)/i.test(attr.name)).map((attr) => attr.name);
    if (HIDDEN.test(own) || HIDDEN.test(named) || hooks.length) found.push(`<${el.tagName.toLowerCase()}> ${[own, named, ...hooks].join(' ').replace(/\s+/g, ' ').trim()}`);
  }
  return found;
}

test.skipIf(!hasDom)('Swarm off: New message, a computer\'s with To\'s list open and a phone\'s with its sheet open, names no Swarm and no ghost thread', async () => {
  for (const phone of [false, true]) {
    mount(<ComposeDialog request={{ session: 'ses_claude' }} phone={phone} current={null} lastSent={null} home="/home/charlie" onSent={() => {}} onJoined={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
    await until(() => document.querySelector('dialog[data-compose] [data-compose-to]:not([data-loading])') !== null, 'To');
    // Long enough for a badge's settle and a tip's claim (about two seconds when on).
    await settle(2200);
    expect([phone, swarmShown()]).toEqual([phone, []]);
    await tap(document.querySelector('dialog[data-compose] [data-compose-to]'));
    await settle(50);
    expect(document.querySelector('[data-compose-session="ses_codex"]')).not.toBeNull();
    expect([phone, 'To open', swarmShown()]).toEqual([phone, 'To open', []]);
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  }
});

test.skipIf(!hasDom)('Swarm off: a thread with two agents, still carrying its swarm, names no Swarm and no ghost thread, with the reply box\'s list open', async () => {
  surface = 'thread';
  for (const phone of [false, true]) {
    mount(<ThreadPane thread={twoAgents()} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} />);
    await settle();
    await settle();
    expect(document.body.textContent).toContain('I take the tests.');
    expect([phone, swarmShown()]).toEqual([phone, []]);
    if (!document.querySelector('textarea:not([data-question-other])')) {
      await tap([...document.querySelectorAll('.ib-pfoot button')].find((b) => b.textContent?.trim() === 'Reply') ?? null);
    }
    const text = document.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Both of you: report in.');
      text.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    const list = document.querySelector('[data-recipient]');
    if (!phone) expect(list).not.toBeNull();
    if (list) await tap(list);
    if (!phone) expect(document.querySelector('[data-recipient-list]')).not.toBeNull();
    expect([phone, 'list open', swarmShown()]).toEqual([phone, 'list open', []]);
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await settle(10);
  }
});

test.skipIf(!hasDom)('Swarm off: a thread with two agents that is not a swarm offers no Make this a swarm in its opened "N sessions" list', async () => {
  surface = 'thread';
  for (const phone of [false, true]) {
    mount(<ThreadPane thread={{ ...twoAgents(), swarm: undefined }} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={phone} />);
    await settle();
    await tap(document.querySelector('.ib-ss-tog'));
    expect(document.querySelector('.ib-ss-band')).not.toBeNull();
    expect([phone, 'sessions open', swarmShown()]).toEqual([phone, 'sessions open', []]);
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    for (let i = 0; i < 100 && replyDraftUnsaved(); i += 1) await settle(10);
  }
});

const SETTINGS = {
  serverSession: 's',
  version: '0.29.4',
  port: 1,
  url: 'http://localhost:1/',
  mcp_url: 'http://127.0.0.1:1/mcp',
  mcp_command: ['plannotator', 'inbox', 'mcp'],
  home: '/home/u',
  data_dir: '/home/u/.plannotator',
  inbox_tool: { hosts: { 'claude-code': true, pi: false, opencode: false }, env: null },
  notifications: { enabled: true, dismissed: false, allowed_origin: null },
  phones: false,
  store_dir: '/home/u/.plannotator/inbox',
  board: { on: false },
  experimental: { decision_mode: { on: false, env: null }, grid: { on: false, env: null }, swarm: { on: false, env: null } },
};

test.skipIf(!hasDom)('Swarm off: Settings names it only in its own row in Capabilities → Experimental', async () => {
  const { SettingsPage } = await import('../components/Settings');
  const { SidebarProvider } = await import('../shell/sidebar');
  const noop = () => {};
  const page = (section: 'general' | 'capabilities' | null) => (
    <SidebarProvider>
      <SettingsPage
        settings={SETTINGS as never}
        context={null}
        error={null}
        onToggleTool={noop}
        onToggleExperimental={noop}
        onToggleBoard={noop}
        onToggleTailscale={noop}
        tailscaleBusy={false}
        permission="granted"
        onToggleNotifications={noop}
        onDeleteThread={async () => {}}
        onDeleteProject={async () => {}}
        section={section}
        phone={section === null}
      />
    </SidebarProvider>
  );
  mount(page('general'));
  await settle();
  expect(document.querySelector('[data-settings-section="general"]')).not.toBeNull();
  expect(['general', swarmShown()]).toEqual(['general', []]);
  remount(page(null));
  await settle();
  expect(['phone list', swarmShown()]).toEqual(['phone list', []]);
  remount(page('capabilities'));
  await settle();
  const row = document.querySelector('[data-settings-experimental] [data-settings-swarm]');
  expect(row?.querySelector('.ib-l')?.textContent).toBe('Swarm');
  expect(['capabilities', swarmShown(row)]).toEqual(['capabilities', []]);
});
