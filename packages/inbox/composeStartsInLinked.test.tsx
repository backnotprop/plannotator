/**
 * New message's "Starts in" with a linked computer in To (approval "new-message-starts-in"): the control reads that
 * computer's own launch block. A pick made for this computer that the linked one can't use is dropped as To moves
 * there, and the Send through that computer carries no choice; a place that is that computer's setting but not there
 * says "Not on <its name>" and can't be picked; an older linked Inbox that sends no `start_in` block gets no control
 * and no field on the Send.
 *
 * The failures this catches: a pick for Studio's T3 Code sent to a Laptop that has none, a control drawn from this
 * computer's runtimes for another computer, a field an older Inbox does not know sent to it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch, InboxComposeStartIn } from '@plannotator/core/inbox-types';
import type { MachineView } from './api';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { setSelfMachine, resetMachineRoutes } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('./compose/useMachineLaunches') : {}) as typeof import('./compose/useMachineLaunches');

const STUDIO = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const LAPTOP = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const BUTTON = 'button[data-compose-starts-in]';
const TODAY = new Date(new Date().setHours(9, 10, 0, 0)).toISOString();
const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: false, state: 'online', since: TODAY, reason: null, version: '0.30.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over }) as MachineView;

const AGENTS: InboxComposeLaunch['agents'] = [{ agent: 'claude-code', name: 'Claude Code' }];
const places = (here: { orca: boolean | null; rex: boolean | null; t3: boolean | null }): InboxComposeStartIn['places'] => [
  { id: 'orca', agents: ['claude-code'], here: here.orca },
  { id: 'rex', agents: ['claude-code'], here: here.rex },
  { id: 't3', agents: ['claude-code'], here: here.t3 },
];
const STUDIO_LAUNCH: InboxComposeLaunch = {
  agents: AGENTS,
  projects: [{ id: 'prj_hb', name: 'harbor', root: '/Users/me/harbor', exists: true }],
  start_in: { default: 'inbox', places: places({ orca: true, rex: false, t3: true }) },
};
/** Laptop's block: absent `start_in` stands for an older Inbox. */
let laptopStartIn: InboxComposeStartIn | undefined;
const laptopLaunch = (): InboxComposeLaunch => ({
  agents: AGENTS,
  projects: [{ id: 'prj_fa', name: 'fern-api', root: '/Users/laptop/fern-api', exists: true }],
  ...(laptopStartIn ? { start_in: laptopStartIn } : {}),
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, unknown> }[] = [];
let placesAsked: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine(STUDIO);
  posts = [];
  placesAsked = [];
  laptopStartIn = { default: 'inbox', places: places({ orca: false, rex: false, t3: false }) };
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'POST') {
      if (path.endsWith('/messages')) {
        posts.push({ path, body: JSON.parse(String(init!.body)) });
        return Response.json({ thread_id: 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT1' });
      }
      return Response.json({});
    }
    if (path.includes('/launch/places?')) {
      placesAsked.push(path);
      return Response.json({ start_in: 'orca', places: [{ place: { orca_workspace: 'wt-auth' }, name: 'fern-api-auth' }] });
    }
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: STUDIO, machines: [view(STUDIO, 'Studio', { self: true, launch: null }), view(LAPTOP, 'Laptop')] });
    if (/^\/api\/inbox\/m\/ibx_\w+\/sessions/.test(path)) return Response.json({ serverSession: 't', home: '/Users/laptop', projects: [], launch: laptopLaunch() });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: [], launch: STUDIO_LAUNCH });
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

const inDialog = (selector: string) => document.querySelector('dialog[data-compose]')?.querySelector<HTMLElement>(selector) ?? null;
const text = (selector: string) => (inDialog(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const click = (el: HTMLElement | null) => {
  if (!el) throw new Error('nothing to click');
  act(() => el.click());
};

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function open() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{}} phone={false} current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}

/** To: a new Claude Code session on `machine` ('here': Studio). */
async function startOn(machine: 'here' | typeof LAPTOP) {
  click(inDialog('button[data-compose-to]'));
  await until(() => inDialog(`[data-compose-switch="${LAPTOP}"]`) !== null, 'the machine switch');
  click(inDialog(`[data-compose-switch="${machine}"]`));
  await until(() => inDialog('[data-compose-start="claude-code"]') !== null, 'the start row');
  click(inDialog('[data-compose-start="claude-code"]'));
  await until(() => inDialog('[data-compose-to="start"]') !== null, 'To names the start');
}

function write(words: string) {
  const field = inDialog('textarea') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test.skipIf(!hasDom)("a pick Laptop can't use is dropped as To moves there, and the Send through Laptop carries no choice", async () => {
  laptopStartIn = { default: 'inbox', places: places({ orca: true, rex: false, t3: false }) };
  await open();
  await startOn('here');
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  click(inDialog(BUTTON));
  click(inDialog('[data-compose-starts-in-value="t3"]'));
  expect(text(BUTTON)).toBe('Starts in T3 Code');
  click(inDialog(BUTTON));
  await startOn(LAPTOP);
  // Laptop has Orca but no T3 Code: its own setting (the background) stands, and its menu is its own.
  await until(() => text(BUTTON) === 'Starts in the background', "Laptop's setting");
  click(inDialog(BUTTON));
  expect([...document.querySelectorAll('dialog[data-compose] [data-compose-starts-in-value]')].map((r) => r.getAttribute('data-compose-starts-in-value'))).toEqual(['inbox', 'orca']);
  click(inDialog(BUTTON));
  // The pick went for good: back on Studio it is Studio's setting again, not T3 Code.
  await startOn('here');
  await until(() => inDialog(BUTTON) !== null, "Studio's button");
  expect(text(BUTTON)).toBe('Starts in the background');
  await startOn(LAPTOP);
  write('Bump the fern-api client.');
  click(inDialog('[data-compose-send]'));
  await until(() => posts.length === 1, 'the Send');
  expect(posts[0]!.path).toBe(`/api/inbox/m/${LAPTOP}/messages`);
  expect((posts[0]!.body.to as { launch: Record<string, unknown> }).launch).not.toHaveProperty('start_in');
});

test.skipIf(!hasDom)("Laptop's own setting that is not on Laptop says so and can't be picked; its other places are its own", async () => {
  laptopStartIn = { default: 't3', places: places({ orca: true, rex: false, t3: false }) };
  await open();
  await startOn(LAPTOP);
  await until(() => inDialog(BUTTON) !== null, 'the Starts in button');
  expect(text(BUTTON)).toBe('Starts in the background');
  click(inDialog(BUTTON));
  expect([...document.querySelectorAll('dialog[data-compose] [data-compose-starts-in-value]')].map((r) => r.getAttribute('data-compose-starts-in-value'))).toEqual(['inbox', 'orca', 't3']);
  expect(text('[data-compose-starts-in-value="t3"]')).toBe('T3 Code Not on Laptop');
  expect(inDialog('[data-compose-starts-in-value="t3"]')!.getAttribute('aria-disabled')).toBe('true');
  click(inDialog('[data-compose-starts-in-value="t3"]'));
  expect(text(BUTTON)).toBe('Starts in the background');
});

test.skipIf(!hasDom)("Laptop's Rex not known (null through the forward): as its setting it is where it starts and can be picked; otherwise not listed", async () => {
  laptopStartIn = { default: 'rex', places: places({ orca: true, rex: null, t3: null }) };
  await open();
  await startOn(LAPTOP);
  await until(() => text(BUTTON) === 'Starts in Rex', "Laptop's setting, Rex");
  click(inDialog(BUTTON));
  // T3 Code not known and not the setting: not offered. Rex not known but the setting: offered, never "Not on Laptop".
  expect([...document.querySelectorAll('dialog[data-compose] [data-compose-starts-in-value]')].map((r) => r.getAttribute('data-compose-starts-in-value'))).toEqual(['inbox', 'orca', 'rex']);
  expect(text('[data-compose-starts-in-value="rex"]')).toBe('Rex default');
  expect(inDialog('[data-compose-starts-in-value="rex"]')!.getAttribute('aria-disabled')).not.toBe('true');
  click(inDialog(BUTTON));
  write('Bump the fern-api client.');
  click(inDialog('[data-compose-send]'));
  await until(() => posts.length === 1, 'the Send');
  expect(posts[0]!.path).toBe(`/api/inbox/m/${LAPTOP}/messages`);
  // No pick: Laptop's own setting (Rex) decides there.
  expect((posts[0]!.body.to as { launch: Record<string, unknown> }).launch).not.toHaveProperty('start_in');
});

test.skipIf(!hasDom)('an older linked Inbox (no start_in in its block): no control, and the Send carries no field it would not know', async () => {
  laptopStartIn = undefined;
  await open();
  await startOn('here');
  await until(() => inDialog(BUTTON) !== null, "Studio's Starts in button");
  await startOn(LAPTOP);
  await until(() => inDialog(BUTTON) === null, 'no control for the older Inbox');
  write('Bump the fern-api client.');
  click(inDialog('[data-compose-send]'));
  await until(() => posts.length === 1, 'the Send');
  expect(posts[0]!.path).toBe(`/api/inbox/m/${LAPTOP}/messages`);
  expect((posts[0]!.body.to as { launch: Record<string, unknown> }).launch).not.toHaveProperty('start_in');
});

test.skipIf(!hasDom)("Laptop's places are read on Laptop, through the forward, only when its list is opened; the Send through Laptop carries the pick", async () => {
  laptopStartIn = { default: 'orca', places: places({ orca: true, rex: false, t3: false }), lists: true };
  await open();
  await startOn(LAPTOP);
  await until(() => text(BUTTON) === 'Starts in Orca', "Laptop's setting");
  click(inDialog(BUTTON));
  expect(placesAsked).toEqual([]);
  click(inDialog('[data-compose-starts-in-choose]'));
  await until(() => inDialog('[data-compose-starts-in-place-row]') !== null, "Laptop's workspaces");
  expect(placesAsked).toEqual([`/api/inbox/m/${LAPTOP}/launch/places?start_in=orca&project=prj_fa`]);
  click(inDialog('[data-compose-starts-in-place-row]'));
  expect(text(BUTTON)).toBe('Starts in Orca · fern-api-auth');
  write('Bump the fern-api client.');
  click(inDialog('[data-compose-send]'));
  await until(() => posts.length === 1, 'the Send');
  expect(posts[0]!.path).toBe(`/api/inbox/m/${LAPTOP}/messages`);
  expect((posts[0]!.body.to as { launch: Record<string, unknown> }).launch).toMatchObject({ start_in: 'orca', place: { orca_workspace: 'wt-auth' } });
});
