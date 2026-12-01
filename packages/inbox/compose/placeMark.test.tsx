/**
 * Where a new session starts, as its logo (approval "new-message-launcher-v3": "Places (Orca, T3 Code, Rex): real logo
 * only, tooltip Starts in <place>"), from the launch block's `starts_in`: after the project on New message's To line,
 * and at the end of the who panel's new-session row, for that computer and that agent only. The failures this catches:
 * no logo where the agent starts in a place, a logo on an agent that starts in the background, an empty box for a
 * place this window has no logo for.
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

const HERE = {
  agents: [
    { agent: 'claude-code', name: 'Claude Code', starts_in: 'orca' },
    { agent: 'codex', name: 'Codex' },
    // A place a newer Inbox may name that this window has no logo for: nothing drawn.
    { agent: 'pi', name: 'Pi', starts_in: 'somewhere-new' },
  ],
  projects: [{ id: 'prj_harbor', name: 'harbor', root: '/Users/me/code/harbor', exists: true }],
} as unknown as InboxComposeLaunch;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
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

async function openWho() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{}} phone={false} current={null} lastSent={null} home="/Users/me" onSent={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('[data-compose-panel="who"] [data-compose-start="claude-code"]') !== null, 'the new-session rows');
}
const row = (agent: string) => inDialog(`[data-compose-panel="who"] [data-compose-start="${agent}"]`)!;
const pick = async (agent: string) => {
  act(() => row(agent).click());
  await until(() => inDialog('[data-compose-folder]') !== null, 'the project on the To line');
};

test.skipIf(!hasDom)("the who panel: the row of an agent that starts in Orca ends with Orca's logo, named \"Starts in Orca\"; the others with none", async () => {
  await openWho();
  const mark = row('claude-code').querySelector<HTMLElement>('.ib-pnl-end [data-compose-place="orca"]')!;
  expect(mark.getAttribute('aria-label')).toBe('Starts in Orca');
  expect(mark.querySelector('svg[data-mark="orca"]')).not.toBeNull();
  expect(row('claude-code').getAttribute('aria-label')).toBe('New Claude Code session in harbor, starts in Orca');
  for (const agent of ['codex', 'pi']) {
    expect(row(agent).querySelector('[data-compose-place], .ib-pnl-end')).toBeNull();
    expect(row(agent).getAttribute('aria-label')).not.toContain('Starts in');
  }
});

test.skipIf(!hasDom)("at rest, the place's logo follows the project on the To line; an agent started in the background shows none", async () => {
  await openWho();
  await pick('claude-code');
  const chip = inDialog('.ib-cp-to [data-compose-folder]')!;
  const mark = chip.parentElement!.querySelector<HTMLElement>('[data-compose-place]')!;
  expect(mark.getAttribute('data-compose-place')).toBe('orca');
  expect(mark.getAttribute('aria-label')).toBe('Starts in Orca');
  // Right after the project's chip, the last thing on that part of the line.
  expect(chip.nextElementSibling === mark || chip.nextElementSibling?.contains(mark)).toBe(true);

  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('[data-compose-panel="who"]') !== null, 'the who panel again');
  await pick('codex');
  await until(() => inDialog('[data-compose-place]') === null, 'no place for Codex');
  act(() => inDialog('button[data-compose-to]')!.click());
  await until(() => inDialog('[data-compose-panel="who"]') !== null, 'the who panel again');
  await pick('pi');
  expect(inDialog('[data-compose-place]')).toBeNull();
});
