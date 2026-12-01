/**
 * New message's To sheet on a phone (PhoneToSheet.tsx; the who panel's rules, whoItems.ts). The failures this catches:
 * the filter's `aria-controls` naming the sessions while the highlight is on an agent in the foot (a screen reader then
 * reads a list the highlight is not in), another computer's name answered with this computer's agents and nothing saying
 * which computer, a new-session row in another project marked as To's choice while words are typed, and an empty sheet
 * that says nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeSession } from '@plannotator/core/inbox-types';
import { composeGroups, type MachineLaunchProject } from './model';
import { HERE, toStartKey, type ToMachine } from './toMachines';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { PhoneToSheet } = (hasDom ? await import('./PhoneToSheet') : {}) as typeof import('./PhoneToSheet');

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
  if (hasDom) document.body.innerHTML = '';
});

const s = (agent: string, session: string, label: string, at: string) => ({ host: agent, session, started_at: at, label, busy: true }) as unknown as InboxComposeSession;
const studio: ToMachine = {
  key: HERE,
  machine: null,
  name: 'Studio',
  self: true,
  asleep: false,
  since: null,
  home: '/Users/ada',
  groups: composeGroups([{ project: { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor' }, sessions: [s('claude-code', 'ses_a', 'deploy-notes', '2026-12-01T09:00:00.000Z'), s('codex', 'ses_b', '', '2026-12-01T10:00:00.000Z')] }] as never, null),
  launch: {
    agents: [
      { agent: 'claude-code', name: 'Claude Code' },
      { agent: 'codex', name: 'Codex' },
      { agent: 'opencode', name: 'OpenCode' },
    ],
    projects: [
      { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor', exists: true },
      { id: 'prj_bill', name: 'billing-svc', root: '/Users/ada/code/billing-svc', exists: true },
    ],
  },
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
  const dialog = document.createElement('dialog');
  dialog.setAttribute('open', '');
  document.body.appendChild(dialog);
  act(() => {
    root = createRoot(host!);
    root.render(
      <PhoneToSheet
        open
        host={dialog}
        groups={machines[0]!.groups}
        selected={selected}
        machines={machines}
        onPick={(t) => did.push(`pick:${t.session}`)}
        onStart={(st) => did.push(`start:${st.agent}:${st.project.id}`)}
        onClose={() => did.push('closed')}
      />,
    );
  });
}
const input = () => document.querySelector<HTMLInputElement>('[data-compose-to-sheet] input')!;
const type = (words: string) =>
  act(() => {
    const field = input();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const agents = () => [...document.querySelectorAll<HTMLElement>('[data-compose-to-foot] [data-compose-start]')];
const footCaps = () => [...document.querySelectorAll('[data-compose-to-foot] .ib-sheet-cap')].map((c) => c.textContent);

test.skipIf(!hasDom)('the filter controls the list that holds the highlight: the sessions, or the agents in the foot', () => {
  mount([studio], null);
  type('deploy');
  const listOf = () => document.getElementById(input().getAttribute('aria-activedescendant') ?? '')?.closest('[role="listbox"]');
  expect(listOf()?.id).toBe(input().getAttribute('aria-controls')!);
  expect(listOf()?.getAttribute('aria-label')).toBe('Running sessions');
  type('opencode');
  expect(document.getElementById(input().getAttribute('aria-activedescendant')!)!.getAttribute('data-compose-start')).toBe('opencode');
  expect(listOf()?.id).toBe(input().getAttribute('aria-controls')!);
  expect(listOf()?.getAttribute('aria-label')).toBe('New session in harbor');
});

test.skipIf(!hasDom)("words naming another computer offer that computer's agents, and the foot names the computer", () => {
  mount([studio, laptop], null);
  type('laptop');
  expect(agents().map((a) => a.getAttribute('data-compose-start-machine'))).toEqual([LAPTOP]);
  expect(footCaps()).toEqual(['New session in ledger on Laptop']);
  const codex = document.querySelector('[data-compose-to-foot] [data-compose-start-missing="codex"]')!;
  // Why on its own line, the help under it with its commands as code (the who panel's way), no stray backticks.
  expect(codex.querySelector('.ib-to-nrline')!.textContent).toBe("Codex isn't signed in on Laptop");
  expect([...codex.querySelectorAll('.ib-to-nrfix code')].map((c) => c.textContent)).toEqual(['codex login', 'plannotator inbox restart']);
  expect(codex.textContent).not.toContain('`');
  // No words: the chips choose the computer, and the foot is this computer's, as before.
  type('');
  expect(agents().map((a) => a.getAttribute('data-compose-start-machine'))).toEqual([HERE, HERE, HERE]);
  expect(footCaps()).toEqual(['New session in harbor']);
});

test.skipIf(!hasDom)("words typed: an agent in another project is not To's choice, and a tap starts it there", () => {
  mount([studio], toStartKey(null, 'claude-code', 'prj_harbor'));
  type('billing');
  const claude = agents().find((a) => a.getAttribute('data-compose-start') === 'claude-code')!;
  expect(claude.getAttribute('data-compose-start-project')).toBe('billing-svc');
  expect(claude.getAttribute('aria-selected')).toBe('false');
  act(() => claude.click());
  expect(did).toEqual(['start:claude-code:prj_bill']);
});

const press = (el: Element, init: KeyboardEventInit = {}) => {
  let went = true;
  act(() => void (went = el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))));
  return went;
};
/** The names of the rows that wear the highlight (To is empty in these tests, so no row is filled for being To's). */
const lit = () => [...document.querySelectorAll('[data-compose-to-sheet] [data-on], [data-compose-to-sheet] .ib-hl')].map((r) => r.getAttribute('aria-label'));

test.skipIf(!hasDom)('words that match nothing highlight nothing, and Enter starts nothing; the agents shown stay a tap away', () => {
  mount([studio], null);
  type('biling');
  expect(agents().length).toBeGreaterThan(0);
  expect(lit()).toEqual([]);
  expect(input().hasAttribute('aria-activedescendant')).toBe(false);
  press(input());
  expect(did).toEqual([]);
  act(() => agents()[0]!.click());
  expect(did).toEqual(['start:claude-code:prj_harbor']);
});

test.skipIf(!hasDom)('Enter on a focused session row or agent button is that row\'s, not the highlighted one\'s; ⌘↵ there picks nothing', () => {
  mount([studio], null);
  type('harbor');
  const older = document.querySelector<HTMLElement>('[data-compose-to-sheet] [data-compose-session="ses_a"]')!;
  act(() => older.focus());
  expectFocusOn(older, 'the older session row');
  press(older);
  expect(did).toEqual(['pick:ses_a']);
  did = [];
  const codex = agents().find((a) => a.getAttribute('data-compose-start') === 'codex')!;
  act(() => codex.focus());
  expectFocusOn(codex, 'the Codex agent button');
  // A plain Enter is left to the button (the browser clicks it); the highlighted row is not picked.
  expect(press(codex)).toBe(true);
  expect(did).toEqual([]);
  expect(press(codex, { metaKey: true })).toBe(false);
  expect(press(codex, { ctrlKey: true })).toBe(false);
  expect(did).toEqual([]);
});

test.skipIf(!hasDom)("words typed: the chosen computer's notice never shows under another computer's caption", () => {
  const off: ToMachine = { ...studio, launch: null, notice: 'Starting agents is off on Studio' };
  mount([off, laptop], null);
  expect(document.querySelector('[data-compose-to-foot] [data-compose-start-notice]')?.textContent).toBe('Starting agents is off on Studio');
  type('laptop');
  expect(footCaps()).toEqual(['New session in ledger on Laptop']);
  expect(document.querySelector('[data-compose-to-foot] [data-compose-start-notice]')).toBeNull();
});

test.skipIf(!hasDom)('two rows that would read the same name their folder after the project, as the who panel does; other rows read as they are', () => {
  const wt = (session: string, root: string, at: string) => ({ ...s('claude-code', session, 'Hotfix', at), root }) as unknown as InboxComposeSession;
  const m: ToMachine = {
    ...studio,
    groups: composeGroups([{ project: { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor' }, sessions: [wt('ses_code', '/Users/ada/code/harbor', '2026-12-01T09:00:00.000Z'), wt('ses_work', '/Users/ada/work/harbor', '2026-12-01T08:00:00.000Z'), s('codex', 'ses_b', '', '2026-12-01T10:00:00.000Z')] }] as never, null),
  };
  mount([m], null);
  const detail = (id: string) => document.querySelector(`[data-compose-to-sheet] [data-compose-session="${id}"] .ib-sheet-d`)!.textContent;
  // Both end in "harbor", so each names two folders, as the who panel's rows do.
  expect(detail('ses_code')).toBe('harbor · code/harbor · Working');
  expect(detail('ses_work')).toBe('harbor · work/harbor · Working');
  expect(document.querySelector('[data-compose-session="ses_code"]')!.getAttribute('aria-label')).toContain('in harbor, code/harbor');
  expect(detail('ses_b')).toBe('harbor · Working');
});

test.skipIf(!hasDom)('nothing running and nothing to start: the sheet says "No live session matches."', () => {
  mount([{ ...studio, groups: [], launch: null }], 'ses_gone');
  expect(document.querySelector('[data-compose-to-sheet] .ib-sheet-none')?.textContent).toBe('No live session matches.');
});
