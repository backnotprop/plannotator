/**
 * New message with "Starts in: Claude cloud", through the real dialog. What regresses: choosing it the first time not
 * opening the setup; the setup made on this computer when To's project is on a linked one; the pairing's text left in
 * the window once the sheet closes; the Send without `claude-cloud` and its pairing, or with this computer's model.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import type { MachineView } from './api';
import type { ClaudeCloudPairing } from './compose/claudeCloud';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { setSelfMachine, resetMachineRoutes } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('./compose/useMachineLaunches') : {}) as typeof import('./compose/useMachineLaunches');

const STUDIO = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const LAPTOP = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const PAIRING = 'cloud.0123456789ab';
const SECRET = 'plannotator-pairing-2-made-up';
const TODAY = new Date().toISOString();
const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: false, state: 'online', since: TODAY, reason: null, version: '0.30.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over }) as MachineView;

let pairings: ClaudeCloudPairing[] = [];
const launch = (id: string, name: string, root: string): InboxComposeLaunch => ({
  agents: [{ agent: 'claude-code', name: 'Claude Code', choices: { models: ['opus', 'sonnet'], efforts: ['low', 'high'], effort_word: 'Effort' } as never }],
  projects: [{ id, name, root, exists: true }],
  start_in: { default: 'inbox', places: [], claude_cloud: { agents: ['claude-code'], ready: true, pairings } } as never,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, any> }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine(STUDIO);
  posts = [];
  pairings = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if ((init?.method ?? 'GET') === 'POST') {
      posts.push({ path, body: JSON.parse(String(init!.body)) });
      if (path.endsWith('/messages')) return Response.json({ thread_id: 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT1', message: {} });
      if (path.endsWith('/cloud-agents')) return Response.json({ agent: { session: PAIRING, name: 'Claude cloud' }, setup: { kind: 'steps', title: '', lead: '', steps: [{ id: 'domains', label: 'Allowed domains', text: 'plannotator.ai' }, { id: 'script', label: 'Setup script', text: SECRET }] } });
      return Response.json({});
    }
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: STUDIO, machines: [view(STUDIO, 'Studio', { self: true, launch: null }), view(LAPTOP, 'Laptop')] });
    if (/^\/api\/inbox\/m\/ibx_\w+\/sessions/.test(path)) return Response.json({ serverSession: 't', home: '/Users/laptop', projects: [], launch: launch('prj_fa', 'fern-api', '/Users/laptop/fern-api') });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: [], launch: launch('prj_hb', 'harbor', '/Users/me/harbor') });
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  globalThis.fetch = savedFetch;
});

const find = (selector: string) => document.querySelector<HTMLElement>(`dialog[data-compose] ${selector}`);
const click = (selector: string) => {
  const el = find(selector);
  if (!el) throw new Error(`nothing to click at ${selector}`);
  act(() => el.click());
};
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const BUTTON = 'button[data-compose-starts-in]';

async function openOn(machine: 'here' | typeof LAPTOP) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{}} phone={false} current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => !!find('[data-compose-to]:not([data-loading])'), 'To');
  click('button[data-compose-to]');
  await until(() => !!find(`[data-compose-switch="${LAPTOP}"]`), 'the machine switch');
  click(`[data-compose-switch="${machine}"]`);
  await until(() => !!find('[data-compose-start="claude-code"]'), 'the start row');
  click('[data-compose-start="claude-code"]');
  await until(() => !!find(BUTTON), 'the Starts in button');
}

async function sendIt() {
  const field = find('textarea') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Fix the login test.');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  click('[data-compose-send]');
  await until(() => posts.some((p) => p.path.endsWith('/messages')), 'the Send');
  return posts.find((p) => p.path.endsWith('/messages'))!;
}

for (const machine of ['here', LAPTOP] as const) {
  test.skipIf(!hasDom)(`the first time, on ${machine === 'here' ? 'this computer' : 'a linked one'}: set up there, then sent through that pairing`, async () => {
    await openOn(machine);
    click(BUTTON);
    click('[data-compose-starts-in-value="claude-cloud"]');
    await until(() => !!find('[data-cloud-copy-block="script"]'), 'the steps');
    const prefix = machine === 'here' ? '/api/inbox' : `/api/inbox/m/${LAPTOP}`;
    expect(posts.filter((p) => p.path.includes('cloud-agents')).map((p) => [p.path, p.body.preset])).toEqual([[`${prefix}/cloud-agents`, 'claude-environment']]);
    click('[data-claude-cloud-done]');
    expect(find('[data-dialog="claude-cloud-setup"]')).toBeNull();
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(find(BUTTON)!.dataset.composeStartsIn).toBe('claude-cloud');
    const sent = await sendIt();
    expect(sent.path).toBe(`${prefix}/messages`);
    expect(sent.body.to.launch).toMatchObject({ agent: 'claude-code', start_in: 'claude-cloud', pairing: PAIRING });
    expect(sent.body.to.launch).not.toHaveProperty('model');
  });
}

test.skipIf(!hasDom)('Cancel leaves the start as it was; once paired, choosing it opens no setup', async () => {
  await openOn('here');
  click(BUTTON);
  click('[data-compose-starts-in-value="claude-cloud"]');
  await until(() => !!find('[data-cloud-copy-block="script"]'), 'the steps');
  click('[data-claude-cloud-cancel]');
  expect(find(BUTTON)!.dataset.composeStartsIn).toBe('inbox');
  act(() => root!.unmount());
  host!.remove();
  pairings = [{ session: PAIRING, name: 'Claude cloud', connected: true }];
  await openOn('here');
  click(BUTTON);
  click('[data-compose-starts-in-value="claude-cloud"]');
  expect(find('[data-dialog="claude-cloud-setup"]')).toBeNull();
  expect((await sendIt()).body.to.launch.pairing).toBe(PAIRING);
});

test.skipIf(!hasDom)('a start taken back opens as it was: Claude Code, its project, Claude cloud and its pairing', async () => {
  pairings = [{ session: 'cloud.aaaaaaaaaaaa', name: 'Work', connected: true }, { session: PAIRING, name: 'Claude cloud', connected: true }];
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const draft = { v: 1, id: 'drf_01ARZ3NDEKTSV4RRFFQ69G5FD1', created_at: TODAY, updated_at: TODAY, body: 'Fix it.', to: null, project: { id: 'prj_hb', root: '/Users/me/harbor', name: 'harbor' }, files: [], start_in: 'claude-cloud', pairing: PAIRING, status: 'none' } as const;
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{ draft: draft as never }} phone={false} current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => find(BUTTON)?.dataset.composeStartsIn === 'claude-cloud', 'Claude cloud');
  expect((await sendIt()).body.to.launch).toMatchObject({ agent: 'claude-code', project_id: 'prj_hb', start_in: 'claude-cloud', pairing: PAIRING });
});
