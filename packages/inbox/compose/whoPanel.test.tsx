/**
 * New message's who panel (WhoPanel.tsx; approval "new-message-launcher-v3", agent menu round 5): "Running sessions"
 * and "New session in <project>" side by side, only To's current choice filled and checked, Enter right after opening
 * changing nothing, a plain New message (To empty) with nothing filled, another computer's not-ready agents unpickable,
 * and one "Nothing running" column. The failures this catches: a first row filled at rest (Enter would send to it), a
 * not-ready agent started anyway, the panel not following the rail.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeSession } from '@plannotator/core/inbox-types';
import { composeGroups, type MachineLaunchProject } from './model';
import { HERE, toStartKey, type ToMachine } from './toMachines';

const hasDom = typeof document !== 'undefined';
const { WhoPanel } = (hasDom ? await import('./WhoPanel') : {}) as typeof import('./WhoPanel');

const LAPTOP = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
let root: Root | null = null;
let host: HTMLElement | null = null;
let did: string[] = [];
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  did = [];
});

const s = (host: string, session: string, label: string, at: string) => ({ host, session, started_at: at, label, busy: true }) as unknown as InboxComposeSession;
const studio: ToMachine = {
  key: HERE,
  machine: null,
  name: 'Studio',
  self: true,
  asleep: false,
  since: null,
  home: '/Users/ada',
  groups: composeGroups([{ project: { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor' }, sessions: [s('claude-code', 'ses_a', 'deploy-notes', '2026-12-01T09:00:00.000Z'), s('codex', 'ses_b', '', '2026-12-01T10:00:00.000Z')] }] as never, null),
  launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }], projects: [{ id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor', exists: true }] },
  notice: null,
};
const laptop: ToMachine = {
  ...studio,
  key: LAPTOP,
  machine: LAPTOP,
  name: 'Laptop',
  self: false,
  groups: [],
  launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [{ id: 'prj_l', name: 'ledger', root: '/Users/ada/ledger', exists: true, machine: LAPTOP, machine_name: 'Laptop' } as MachineLaunchProject] },
  notReady: [{ agent: 'codex', name: 'Codex', code: 'signed_out' }],
};

function mount(machines: ToMachine[], selected: string | null) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<WhoPanel machines={machines} selected={selected} current={null} onPick={(t) => did.push(`pick:${t.session}`)} onStart={(st) => did.push(`start:${st.agent}`)} onClose={() => did.push('closed')} />);
  });
}
const input = () => host!.querySelector<HTMLInputElement>('[data-compose-panel="who"] input')!;
const key = (k: string) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
const filled = () => [...host!.querySelectorAll('.ib-pnl-row.ib-hl')].map((r) => r.getAttribute('aria-label'));
const caps = () => [...host!.querySelectorAll('.ib-pnl-cap')].map((c) => c.textContent);

test.skipIf(!hasDom)('two columns, newest first; only the current start row filled and checked; Enter on open changes nothing', () => {
  mount([studio], toStartKey(null, 'claude-code', 'prj_harbor'));
  expect(caps()).toEqual(['Running sessions', 'New session in harbor']);
  expect([...host!.querySelectorAll('[data-compose-session]')].map((r) => r.getAttribute('data-compose-session'))).toEqual(['ses_b', 'ses_a']);
  const top = host!.querySelector('[data-compose-session="ses_a"] .ib-pnl-title')!;
  expect(top.textContent).toBe('Claude Code · deploy-notes');
  expect(host!.querySelector('[data-compose-session="ses_a"] .ib-pnl-sub')!.textContent).toBe('harbor · Working');
  expect(filled()).toEqual(['New Claude Code session in harbor']);
  expect([...host!.querySelectorAll('[data-current]')]).toHaveLength(1);
  key('Enter');
  expect(did).toEqual(['closed']);
});

test.skipIf(!hasDom)('To empty: nothing filled, Enter picks nothing; ↓ then Enter answers the newest session; → into the new-session column', () => {
  mount([studio], null);
  expect(filled()).toEqual([]);
  key('Enter');
  expect(did).toEqual([]);
  key('ArrowDown');
  key('Enter');
  expect(did).toEqual(['pick:ses_b']);
  key('ArrowRight');
  key('ArrowDown');
  key('Enter');
  expect(did.at(-1)).toBe('start:codex');
});

test.skipIf(!hasDom)("linked: a Computer rail; on Laptop, nothing running there is one column, and Codex says why in core's words, never picked", () => {
  mount([studio, laptop], null);
  expect(caps()[0]).toBe('Computer');
  act(() => host!.querySelector<HTMLElement>(`[data-compose-rail="${LAPTOP}"]`)!.click());
  expect(caps()).toEqual(['Computer', 'Nothing running']);
  expect(host!.querySelector('[data-compose-start="claude-code"] .ib-pnl-title')!.textContent).toBe('New Claude Code session');
  const codex = host!.querySelector<HTMLElement>('[data-compose-start-missing="codex"]')!;
  expect(codex.querySelector('.ib-pnl-title')!.textContent).toBe("Codex isn't signed in on Laptop");
  expect(codex.getAttribute('aria-disabled')).toBe('true');
  act(() => codex.click());
  expect(did).toEqual([]);
});
