/**
 * New message's menus and panels (approval "new-message-launcher-v3", V3 · Panel): To's list, the where panel and the
 * model menu are one at a time. The failure this catches: the model menu left open (hidden under the where panel,
 * then back over the words when it closes), or two of them open at once from the keyboard, where no press outside
 * closes the other.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./ComposeDialog') : {}) as typeof import('./ComposeDialog');
const { setSelfMachine, resetMachineRoutes } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('./useMachineLaunches') : {}) as typeof import('./useMachineLaunches');

const AGENT = 'claude-code';
const HERE: InboxComposeLaunch = {
  agents: [{ agent: AGENT, name: 'Claude Code', choices: { models: ['opus', 'sonnet'], efforts: ['low', 'high', 'max'], effort_word: 'Effort' } }],
  projects: [{ id: 'prj_harbor', name: 'harbor', root: '/Users/me/code/harbor', exists: true }],
  scratch: { root: '/Users/me/scratch' },
} as InboxComposeLaunch;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  window.localStorage.clear();
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine('ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV');
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV', machines: [] });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: [], launch: HERE });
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

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** New message, then "New Claude Code session" picked in To: the folder chip and the model button are there. */
async function openStarted() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{}} phone={false} current={null} lastSent={null} home="/Users/me" onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog(`[data-compose-start="${AGENT}"]`) !== null, 'the start row');
  act(() => inDialog(`[data-compose-start="${AGENT}"]`)!.click());
  await until(() => inDialog('[data-compose-folder]') !== null && inDialog('.ib-cp-lchbtn') !== null, 'the folder chip and the model button');
}

// `.click()` alone: no pointerdown, as a key press on a focused button, so no "press outside" closes anything.
const press = (selector: string) => act(() => inDialog(selector)!.click());
const toOpen = () => inDialog('button[data-compose-to]')!.getAttribute('aria-expanded') === 'true';
const whereOpen = () => inDialog('[data-compose-panel="where"]') !== null;
const modelOpen = () => inDialog('[data-compose-choices]') !== null;

test.skipIf(!hasDom)('the model button sits in the foot just before Send, not on the To line; its menu opens from there', async () => {
  await openStarted();
  expect(inDialog('.ib-cp-to .ib-cp-lchbtn')).toBeNull();
  const foot = inDialog('.ib-cp-foot')!;
  const button = foot.querySelector<HTMLElement>('.ib-mm-btn')!;
  const send = foot.querySelector<HTMLElement>('[data-compose-send]')!;
  const items = [...foot.querySelectorAll<HTMLElement>('.ib-mm-btn, [data-compose-send]')];
  expect(items).toEqual([button, send]);
  expect(button.textContent).toBe('Default model');
  press('.ib-mm-btn');
  expect(button.parentElement!.querySelector('[data-compose-choices]')).not.toBeNull();
});

test.skipIf(!hasDom)("Send shows its key from the registry (⌘↵, or Ctrl ↵ off a Mac), drawn by CSS so the button's words stay \"Send\"", async () => {
  await openStarted();
  const send = inDialog('[data-compose-send]')!;
  const cap = send.querySelector<HTMLElement>('kbd[data-shortcut-hint$=".send"]')!;
  expect(cap.getAttribute('data-keycap')).toMatch(/^(⌘↵|Ctrl ↵)$/);
  expect(send.textContent).toBe('Send');
  expect(send.getAttribute('aria-keyshortcuts')).toBeTruthy();
});

test.skipIf(!hasDom)('one at a time: the where panel closes the model menu, To closes the where panel, the model menu closes To', async () => {
  await openStarted();
  press('.ib-cp-lchbtn');
  expect(modelOpen()).toBe(true);
  press('[data-compose-folder]');
  expect([whereOpen(), modelOpen(), toOpen()]).toEqual([true, false, false]);
  press('button[data-compose-to]');
  expect([whereOpen(), modelOpen(), toOpen()]).toEqual([false, false, true]);
  press('.ib-cp-lchbtn');
  expect([whereOpen(), modelOpen(), toOpen()]).toEqual([false, true, false]);
  // The where panel closed with Escape gives back the words, and no menu comes back with them.
  press('[data-compose-folder]');
  act(() => inDialog('[data-compose-panel="where"] input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect([whereOpen(), modelOpen(), toOpen()]).toEqual([false, false, false]);
});
