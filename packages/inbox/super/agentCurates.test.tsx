/**
 * "An agent curates" in the super thread dialogs (NewSuperThread.tsx, NewSuperRows.tsx, CurateRows.tsx), in their real
 * components over a faked server: the record reads and writes and the Composio app reads by a mocked fetch, the
 * agent mode's own reads at its one module (curateApi.ts `setCurateServerForTests`). What this catches: the mode
 * offered by a server that does not read events with an agent; the dialog changing frame when the mode is picked;
 * Runs as offering a session the Inbox cannot wake; Start watching going out before both rows are filled, or with
 * anything but the contract's fields; a starting point not filling Bring me; a Composio app's step 2 showing GitHub's
 * repos or kinds instead of the app's own triggers; any of it drawn while the experimental switch is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ComposeSessionsModel } from '../api';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { SuperDialogHost } = (hasDom ? await import('./SuperDialog') : {}) as typeof import('./SuperDialog');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { readSuperThreads, resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { setCurateServerForTests } = (hasDom ? await import('./curateApi') : {}) as typeof import('./curateApi');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let calls: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
let modes: string[] | undefined;
let createRefusal: Record<string, unknown> | null = null;
const now = new Date().toISOString();

const session = (id: string, hostId: string, extra: Record<string, unknown> = {}) => ({ session: id, host: hostId, started_at: now, last_seen_at: now, busy: false, idle_since: null, last_thread: null, ...extra });
const SESSIONS: ComposeSessionsModel = {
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

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  calls = [];
  modes = ['every', 'needs_me'];
  createRefusal = null;
  adoptSuperOn(false);
  resetSuperStoreForTests();
  setCurateServerForTests({ sessions: async () => SESSIONS, quiet: async () => ({ items: [], next: null }), bring: async () => ({ thread_id: 'thr_x' }), readNow: async () => ({}) });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ path, method, body });
    if (path.startsWith('/api/inbox/super/sources/composio/toolkits/linear/triggers')) {
      return Response.json({ toolkit: 'linear', triggers: [{ slug: 'LINEAR_ISSUE_CREATED', name: 'Issue created', toolkit: 'linear' }, { slug: 'LINEAR_COMMENT_ADDED', name: 'Comment added', toolkit: 'linear' }], error: null, error_code: null });
    }
    if (path.startsWith('/api/inbox/super/sources/composio/toolkits')) {
      return Response.json({ toolkits: [{ slug: 'linear', name: 'Linear', description: 'Issues and projects', triggers_count: 2, connected: true, polished: true }], error: null, error_code: null });
    }
    if (method === 'POST' && path === '/api/inbox/super' && createRefusal) return Response.json(createRefusal, { status: 422 });
    if (method === 'POST' && path === '/api/inbox/super') return Response.json({ super: { id: 'sch_new', name: body?.name } }, { status: 201 });
    if (path.startsWith('/api/inbox/super')) return Response.json({ super: [], counts: {}, sources: { github: { connected: true, state: 'ok', via: 'gh' } }, ...(modes ? { modes } : {}) });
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

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
async function openNew() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<SuperDialogHost />));
  await act(async () => openSuperDialog({ kind: 'new' }));
  await settle();
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const typeBringMe = async (text: string) => {
  const el = $<HTMLTextAreaElement>('[data-super-bring]');
  expect(el).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const agentCard = () => $<HTMLButtonElement>('[data-super-mode="agent"]')!;
const posted = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/inbox/super').map((c) => c.body);

test.skipIf(!hasDom)('the agent card keeps "Coming later." and cannot be picked while the server does not read events with an agent', async () => {
  modes = undefined;
  adoptSuperOn(true);
  await openNew();
  expect(agentCard().getAttribute('aria-disabled')).toBe('true');
  expect(agentCard().textContent).toContain(W.modeAgentWhat);
  await click(agentCard());
  expect(agentCard().getAttribute('aria-checked')).toBe('false');
  await click($('[data-super-source="github"]'));
  expect($('[data-super-value="runs-as"]')).toBeNull();
});

test.skipIf(!hasDom)('picked, the agent mode adds Runs as and Bring me in the same dialog frame', async () => {
  adoptSuperOn(true);
  await openNew();
  const dialog = $('dialog')!;
  const frame = dialog.className;
  expect(agentCard().getAttribute('aria-disabled')).toBeNull();
  expect(agentCard().textContent).toContain(W.modeAgentWhatOn);
  await click(agentCard());
  expect(agentCard().getAttribute('aria-checked')).toBe('true');
  await click($('[data-super-source="github"]'));
  expect($('dialog')).toBe(dialog);
  expect(dialog.className).toBe(frame);
  expect($('[data-super-value="mode"]')?.textContent).toBe(W.modeAgent);
  expect($('[data-super-value="runs-as"]')).not.toBeNull();
  expect($('[data-super-bring]')).not.toBeNull();
});

test.skipIf(!hasDom)('Runs as lists the running sessions the Inbox can wake and the agents it can start, never one with its Inbox off', async () => {
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="runs-as"]'));
  expect($$('[data-super-runs-session]').map((el) => el.getAttribute('data-super-runs-session'))).toEqual(['s_cc', 's_cx']);
  expect($$('[data-super-runs-new]').map((el) => el.getAttribute('data-super-runs-new'))).toEqual(['claude-code', 'codex']);
  // An agent New message can't start here is shown as New message shows it, and cannot be picked.
  expect($('[data-super-runs-blocked="pi"]')?.getAttribute('aria-disabled')).toBe('true');
  expect($('[data-super-runs-session="s_off"]')).toBeNull();
});

test.skipIf(!hasDom)('Start watching waits for both rows, a starting point fills Bring me, and it sends exactly the contract’s fields', async () => {
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  const save = $<HTMLButtonElement>('[data-super-save]')!;
  expect(save.disabled).toBe(true);
  await click($('[data-super-value="runs-as"]'));
  await click($('[data-super-runs-new="claude-code"]'));
  // A new agent: its model and effort, and where it runs.
  expect($('[data-super-value="folder"]')?.textContent).toBe(W.inFolder('harbor'));
  expect($('[data-compose-choice]')).not.toBeNull();
  expect(save.disabled).toBe(true);
  await click($(`[data-super-bring-start="${W.bringStarts[1]!.label}"]`));
  expect($<HTMLTextAreaElement>('[data-super-bring]')!.value).toBe(W.bringStarts[1]!.words);
  expect(save.disabled).toBe(false);
  await typeBringMe('Only what needs me.');
  await click(save);
  const sent = posted()[0]!;
  expect(sent.reach).toBe('needs_me');
  expect(sent.prompt).toBe('Only what needs me.');
  expect(sent.reader).toEqual({ kind: 'new' });
  expect(sent.agent).toBe('claude-code');
  expect(sent.folder).toEqual({ project_id: 'p_harbor' });
  expect('model' in sent).toBe(false);
});

test.skipIf(!hasDom)('"Starts in" is a group in Runs as’s menu, not another control on the row, and its pick is sent', async () => {
  const launch = SESSIONS.launch!;
  SESSIONS.launch = { ...launch, start_in: { default: 'inbox', places: [{ id: 'orca', agents: ['claude-code'], here: true }, { id: 't3', agents: ['codex'], here: true }] } };
  try {
    adoptSuperOn(true);
    await openNew();
    await click(agentCard());
    await click($('[data-super-source="github"]'));
    await click($('[data-super-value="runs-as"]'));
    // Before a new agent is picked there is nothing to start anywhere.
    expect($('[data-super-starts-in]')).toBeNull();
    await click($('[data-super-runs-new="claude-code"]'));
    // The row: the value, model · effort and the folder; no Starts in button of its own.
    expect($('.sp-runs [data-compose-starts-in]')).toBeNull();
    expect($('[data-super-starts-in-value]')).toBeNull();
    await click($('[data-super-value="runs-as"]'));
    // Only where this agent can start: the background and Orca (T3 Code takes only Codex here).
    expect($$('[data-super-starts-in]').map((el) => el.getAttribute('data-super-starts-in'))).toEqual(['inbox', 'orca']);
    expect($('[data-super-menu="runs-as"]')!.contains($('[data-super-starts-in="orca"]'))).toBe(true);
    await click($('[data-super-starts-in="orca"]'));
    expect($('[data-super-starts-in-value]')?.getAttribute('data-super-starts-in-value')).toBe('orca');
    await click($(`[data-super-bring-start="${W.bringStarts[1]!.label}"]`));
    await click($('[data-super-save]'));
    expect(posted()[0]!.start_in).toBe('orca');
  } finally {
    SESSIONS.launch = launch;
  }
});

test.skipIf(!hasDom)('a running session is sent as the reader, with no new agent fields', async () => {
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="runs-as"]'));
  await click($('[data-super-runs-session="s_cx"]'));
  expect($('[data-super-value="folder"]')).toBeNull();
  await typeBringMe('Failures on my PRs.');
  await click($('[data-super-save]'));
  const sent = posted()[0]!;
  expect(sent.reader).toEqual({ kind: 'session', host: 'codex', session: 's_cx' });
  expect(['agent', 'model', 'effort', 'folder'].filter((key) => key in sent)).toEqual([]);
});

test.skipIf(!hasDom)('the session picked ended before Start watching: the refusal says Runs as’s own words, not the server’s', async () => {
  createRefusal = { error: 'reader: session s_cx is not running', code: 'validation_error', field: 'reader' };
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="runs-as"]'));
  await click($('[data-super-runs-session="s_cx"]'));
  await typeBringMe('Failures on my PRs.');
  await click($('[data-super-save]'));
  expect(posted().length).toBe(1);
  expect($('[role="alert"]')?.textContent).toBe(W.readerEnded);
  expect(document.body.textContent).not.toContain('not running');
});

test.skipIf(!hasDom)('the folder button closes its open menu, and Escape or a pick gives focus back to it', async () => {
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="runs-as"]'));
  await click($('[data-super-runs-new="claude-code"]'));
  const button = $<HTMLButtonElement>('[data-super-value="folder"]')!;
  await click(button);
  expect($('[data-compose-folders]')).not.toBeNull();
  // A press on the button while its menu is open: the menu's outside press must not close it before the click.
  await act(async () => {
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    button.click();
  });
  await settle();
  expect($('[data-compose-folders]')).toBeNull();
  await click(button);
  const menu = $('[data-compose-folders]')!;
  await act(async () => {
    (document.activeElement ?? menu).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await settle();
  expect($('[data-compose-folders]')).toBeNull();
  expectFocusOn(button, 'the folder button after Escape');
  await click(button);
  await click($('[data-compose-folder-option="p_fern"]'));
  expect(button.textContent).toBe(W.inFolder('fern-api'));
  expectFocusOn(button, 'the folder button after a pick');
});

test.skipIf(!hasDom)('the server stops reading events with an agent while the dialog is open: Start watching is held', async () => {
  adoptSuperOn(true);
  await openNew();
  await click(agentCard());
  await click($('[data-super-source="github"]'));
  await click($('[data-super-value="runs-as"]'));
  await click($('[data-super-runs-session="s_cx"]'));
  await typeBringMe('Failures on my PRs.');
  const save = $<HTMLButtonElement>('[data-super-save]')!;
  expect(save.disabled).toBe(false);
  modes = ['every'];
  await act(async () => readSuperThreads());
  await settle();
  expect(save.disabled).toBe(true);
  await click(save);
  expect(posted()).toEqual([]);
});

test.skipIf(!hasDom)('a Composio app: no Repos row, Listen for offers the app’s own triggers, and its trigger is what is sent', async () => {
  adoptSuperOn(true);
  await openNew();
  await click($('[data-super-source="app:linear"]'));
  await settle();
  expect($('[data-super-add-repo]')).toBeNull();
  expect($<HTMLButtonElement>('[data-super-save]')!.disabled).toBe(true);
  await click($('[data-super-value="listen"]'));
  expect($$('[data-super-reason]').map((el) => el.getAttribute('data-super-reason'))).toEqual(['LINEAR_ISSUE_CREATED', 'LINEAR_COMMENT_ADDED']);
  await click($('[data-super-reason="LINEAR_COMMENT_ADDED"]'));
  expect($('[data-super-value="listen"]')?.textContent).toBe('Comment added');
  await click($('[data-super-save]'));
  expect(posted()[0]!.triggers).toEqual([{ kind: 'composio', toolkit: 'linear', toolkit_name: 'Linear', triggers: ['LINEAR_COMMENT_ADDED'] }]);
});

test.skipIf(!hasDom)('switched off: nothing is drawn and nothing is read', async () => {
  await openNew();
  expect($('dialog')).toBeNull();
  expect(calls).toEqual([]);
});
