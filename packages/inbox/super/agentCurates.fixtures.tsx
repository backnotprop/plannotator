/**
 * The "An agent curates" dialog DOM tests' world (agentCurates.test.tsx, agentCuratesSave.test.tsx): the real super
 * thread dialog over a faked server. The record reads and writes and the Composio app reads go through a mocked fetch;
 * the agent mode's own reads through its one module (curateApi.ts `setCurateServerForTests`). Tests only: no server,
 * no browser. `useCurateWorld()` registers the per-test setup and cleanup in the calling test file.
 */
import { afterEach, beforeEach, expect } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ComposeSessionsModel } from '../api';
import { inboxUrl } from '../inboxUrl';

export const hasDom = typeof document !== 'undefined';
const { SuperDialogHost } = (hasDom ? await import('./SuperDialogHost') : {}) as typeof import('./SuperDialogHost');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { setCurateServerForTests } = (hasDom ? await import('./curateApi') : {}) as typeof import('./curateApi');

/**
 * What the faked server saw, and how it answers: a test changes `modes`, `createRefusal`, the saved super threads
 * (`records`), whether Linear is connected (`linear`: null leaves it out of Composio's answer) or whether a Composio key
 * is saved (`composioKey`; saving one through the key route sets it) before acting.
 */
export const server: {
  calls: { path: string; method: string; body: Record<string, unknown> | null }[];
  modes: string[] | undefined;
  createRefusal: Record<string, unknown> | null;
  records: Record<string, unknown>[];
  linear: boolean | null;
  composioKey: boolean;
} = { calls: [], modes: undefined, createRefusal: null, records: [], linear: true, composioKey: true };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
const now = new Date().toISOString();

const session = (id: string, hostId: string, extra: Record<string, unknown> = {}) => ({ session: id, host: hostId, started_at: now, last_seen_at: now, busy: false, idle_since: null, last_thread: null, ...extra });
export const SESSIONS: ComposeSessionsModel = {
  serverSession: 'srv',
  home: '/home/charlie',
  projects: [
    { project: { id: 'p_harbor', name: 'harbor', root: '/home/charlie/harbor' }, sessions: [session('s_cc', 'claude-code'), session('s_off', 'codex', { inbox_off: true })] },
    { project: { id: 'p_fern', name: 'fern-api', root: '/home/charlie/fern-api' }, sessions: [session('s_cx', 'codex', { label: 'Dead letters' })] },
  ],
  launch: {
    agents: [
      { agent: 'claude-code', name: 'Claude Code', choices: { models: ['sonnet', 'opus'], efforts: ['low', 'high'], effort_word: 'Effort' } },
      { agent: 'codex', name: 'Codex' },
    ],
    projects: [
      { id: 'p_harbor', name: 'harbor', root: '/home/charlie/harbor', exists: true },
      { id: 'p_fern', name: 'fern-api', root: '/home/charlie/fern-api', exists: true },
    ],
    not_ready: [{ agent: 'pi', name: 'Pi', code: 'signed_out' }],
  },
} as ComposeSessionsModel;

export function useCurateWorld(): void {
  beforeEach(() => {
    if (!hasDom) return;
    savedFetch = globalThis.fetch;
    server.calls = [];
    server.modes = ['every', 'needs_me'];
    server.createRefusal = null;
    server.records = [];
    server.linear = true;
    server.composioKey = true;
    adoptSuperOn(false);
    resetSuperStoreForTests();
    setCurateServerForTests({ sessions: async () => SESSIONS, quiet: async () => ({ items: [], next: null }), bring: async () => ({ thread_id: 'thr_x' }), readNow: async () => ({}) });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      server.calls.push({ path, method, body });
      if (path.startsWith(inboxUrl('/super/sources/composio/toolkits/linear/triggers'))) {
        return Response.json({ toolkit: 'linear', triggers: [{ slug: 'LINEAR_ISSUE_CREATED', name: 'Issue created', toolkit: 'linear' }, { slug: 'LINEAR_COMMENT_ADDED', name: 'Comment added', toolkit: 'linear' }], error: null, error_code: null });
      }
      if (method === 'POST' && path === inboxUrl('/super/sources/composio/key')) {
        server.composioKey = body?.key != null;
        return Response.json({ composio: { state: 'ok' } });
      }
      if (path.startsWith(inboxUrl('/super/sources/composio/toolkits')) && !server.composioKey) {
        return Response.json({ toolkits: [], error: 'No Composio key is saved.', error_code: 'key_missing' });
      }
      if (path.startsWith(inboxUrl('/super/sources/composio/toolkits'))) {
        const linear = server.linear === null ? [] : [{ slug: 'linear', name: 'Linear', description: 'Issues and projects', triggers_count: 2, connected: server.linear, polished: true }];
        return Response.json({ toolkits: linear, error: null, error_code: null });
      }
      if (method === 'POST' && path === inboxUrl('/super') && server.createRefusal) return Response.json(server.createRefusal, { status: 422 });
      if (method === 'POST' && path === inboxUrl('/super')) return Response.json({ super: { id: 'sch_new', name: body?.name } }, { status: 201 });
      if (method === 'POST' && /^\/api\/inbox\/super\/sch_[a-z]+$/.test(path)) return Response.json({ super: server.records[0] });
      if (/^\/api\/inbox\/super\/sch_[a-z]+\/quiet/.test(path)) return Response.json({ items: [], next: null });
      if (path.startsWith(inboxUrl('/super'))) return Response.json({ super: server.records, counts: {}, sources: { github: { connected: true, state: 'ok', via: 'gh' } }, ...(server.modes ? { modes: server.modes } : {}) });
      return Response.json({});
    }) as typeof fetch;
  });

  afterEach(() => {
    if (!hasDom) return;
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    closeSuperDialog();
    globalThis.fetch = savedFetch;
    setCurateServerForTests(null);
    adoptSuperOn(false);
  });
}

export async function settle(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
/** The dialog is its own chunk, drawn once it has arrived after the press (SuperDialogHost): waits for that chunk. */
async function dialogDrawn() {
  await import('./SuperDialog');
  await settle();
}
export async function openNew() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<SuperDialogHost />));
  await act(async () => openSuperDialog({ kind: 'new' }));
  await dialogDrawn();
  await settle();
}
/** A saved super thread's settings (`server.records` holds it), with the switch on. `onToast`: the window's toast. */
export async function openSettings(id: string, onToast?: Parameters<typeof SuperDialogHost>[0]['onToast']) {
  adoptSuperOn(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<SuperDialogHost onToast={onToast} />));
  await act(async () => openSuperDialog({ kind: 'edit', id }));
  await dialogDrawn();
  await settle();
}
export const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
export const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
export const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
export const typeBringMe = async (text: string) => {
  const el = $<HTMLTextAreaElement>('[data-super-bring]');
  expect(el).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
export const agentCard = () => $<HTMLButtonElement>('[data-super-mode="agent"]')!;
export const posted = () => server.calls.filter((c) => c.method === 'POST' && c.path === inboxUrl('/super')).map((c) => c.body);
/** Agent mode picked, GitHub's step 2 open, and Runs as's menu open. */
export async function openRunsAs() {
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="runs-as"]'));
}
