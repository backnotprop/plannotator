/**
 * New message's who panel (WhoPanel.tsx; approval "new-message-launcher-v3", agent menu round 5): "Running sessions"
 * and "New session in <project>" side by side, only To's current choice filled and checked, Enter right after opening
 * changing nothing, a plain New message (To empty) with nothing filled, another computer's not-ready agents unpickable,
 * and one "Nothing running" column. The failures this catches: a first row filled at rest (Enter would send to it), a
 * not-ready agent started anyway, the panel not following the rail; and, with words typed, a new-session row in another
 * project taken for To's choice (the pick kept the old project), another computer's name answered with this computer's
 * agents, type-then-Enter doing nothing, and ⌘↵ in the panel sending to the To being changed; an agent that can't start
 * squeezed into the narrow column beside running sessions (its help wrapped to six lines). Running rows keep their
 * Rex place, tell two worktrees of one project apart and show a cut title whole in a tooltip; an empty panel says so.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeSession } from '@plannotator/core/inbox-types';
import { composeGroups, type MachineLaunchProject } from './model';
import { HERE, toStartKey, type ToMachine } from './toMachines';
import { settle, sized, tooltipOf, unhover } from '../testing/tooltip';

const hasDom = typeof document !== 'undefined';
const { WhoPanel } = (hasDom ? await import('./WhoPanel') : {}) as typeof import('./WhoPanel');

const LAPTOP = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
let root: Root | null = null;
let host: HTMLElement | null = null;
let did: string[] = [];
let startedIn: string[] = [];
/** ⌘↵ / Ctrl+Enter that reach the dialog around the panel unhandled: ComposeDialog's rule sends on each. */
let sends = 0;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  did = [];
  startedIn = [];
  sends = 0;
  if (hasDom) document.body.innerHTML = '';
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

function mount(machines: ToMachine[], selected: string | null, current: { id: string | null; root: string | null } | null = null) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
  });
  draw(machines, selected, current);
}
/** The panel again with new data (the list is read again while it is open). */
function draw(machines: ToMachine[], selected: string | null, current: { id: string | null; root: string | null } | null = null) {
  act(() => {
    root!.render(
      <div onKeyDown={(event) => event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.defaultPrevented && sends++}>
        <WhoPanel
          machines={machines}
          selected={selected}
          current={current}
          onPick={(t) => did.push(`pick:${t.session}`)}
          onStart={(st) => {
            did.push(`start:${st.agent}`);
            startedIn.push(st.project.id);
          }}
          onClose={() => did.push('closed')}
        />
      </div>,
    );
  });
}
const input = () => host!.querySelector<HTMLInputElement>('[data-compose-panel="who"] input')!;
const key = (k: string, init: KeyboardEventInit = {}) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })));
const type = (words: string) =>
  act(() => {
    const field = input();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const startRows = () => [...host!.querySelectorAll<HTMLElement>('[data-compose-start]')];
const filled = () => [...host!.querySelectorAll('.ib-pnl-row.ib-hl')].map((r) => r.getAttribute('aria-label'));
/** Every caption in the panel: the new-session column's sizer, never seen, adds none. */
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
  // In the one wide column it stays a row; its commands still read as code.
  expect([...codex.querySelectorAll('.ib-pnl-sub code')].map((c) => c.textContent)).toEqual(['codex login', 'plannotator inbox restart']);
  act(() => codex.click());
  expect(did).toEqual([]);
});

test.skipIf(!hasDom)("the new-session column holds every computer's rows in a hidden sizer, the same whichever computer is picked, so it keeps one width and the running titles never reflow", () => {
  const busyLaptop: ToMachine = {
    ...laptop,
    groups: composeGroups([{ project: { id: 'prj_l', name: 'ledger', root: '/Users/ada/ledger' }, sessions: [s('claude-code', 'ses_l', 'Release prep', '2026-12-01T09:30:00.000Z')] }] as never, null),
    // OpenCode starts in Orca there: its place mark is in the sizer only as its width.
    launch: { ...laptop.launch!, agents: [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'opencode', name: 'OpenCode Enterprise', starts_in: 'orca' }] as never },
    notReady: [],
  };
  mount([studio, busyLaptop], null);
  const sizer = () => host!.querySelector<HTMLElement>('.ib-pnl-side > [data-compose-who-sizer]')!;
  const names = () => [...sizer().querySelectorAll('.ib-pnl-title')].map((t) => t.getAttribute('data-w'));
  const sized = () => [...sizer().querySelectorAll('.ib-pnl-szcap')].map((c) => c.getAttribute('data-w'));
  // On Studio: Laptop's longest agent name and project are in the column too, though Studio shows its own rows.
  expect(names()).toEqual(['Claude Code', 'Codex', 'Claude Code', 'OpenCode Enterprise']);
  expect(sized()).toEqual(['New session in harbor', 'New session in ledger']);
  expect(sizer().querySelectorAll('.ib-pnl-szplace')).toHaveLength(1);
  const onStudio = sizer().innerHTML;
  expect([...host!.querySelectorAll('.ib-pnl-side [data-compose-start]')].map((r) => r.getAttribute('data-compose-start'))).toEqual(['claude-code', 'codex']);
  // Never seen, never read, never picked, never found: no words in the page, no options, roles, ids, marks, row data
  // or captions, and the keys walk only the real rows. The panel's captions are the shown ones alone.
  expect(sizer().getAttribute('aria-hidden')).toBe('true');
  expect(sizer().hasAttribute('inert')).toBe(true);
  expect(sizer().textContent).toBe('');
  expect(sizer().querySelector('[role], [id], [aria-label], [data-compose-start], [data-compose-place], svg, img, .ib-pnl-cap, .ib-pnl-note')).toBeNull();
  expect(caps()).toEqual(['Computer', 'Running sessions', 'New session in harbor']);
  // On Laptop the sizer is the same, so the column's width does not change.
  act(() => host!.querySelector<HTMLElement>(`[data-compose-rail="${LAPTOP}"]`)!.click());
  expect([...host!.querySelectorAll('.ib-pnl-side [data-compose-start]')].map((r) => r.getAttribute('data-compose-start'))).toEqual(['claude-code', 'opencode']);
  expect(sizer().innerHTML).toBe(onStudio);
  // The rail lists every computer whichever is picked: its width never changes either.
  expect([...host!.querySelectorAll('.ib-pnl-rail [data-compose-rail]')].map((r) => r.getAttribute('data-compose-rail'))).toEqual([HERE, LAPTOP]);
});

test.skipIf(!hasDom)("beside running sessions, an agent that can't start says why under the columns, across the panel, its commands as code, never a row to pick", () => {
  const busyLaptop: ToMachine = {
    ...laptop,
    groups: composeGroups([{ project: { id: 'prj_l', name: 'ledger', root: '/Users/ada/ledger' }, sessions: [s('claude-code', 'ses_l', 'Release prep', '2026-12-01T09:30:00.000Z')] }] as never, null),
    notReady: [
      { agent: 'pi', name: 'Pi', code: 'unknown' },
      { agent: 'codex', name: 'Codex', code: 'signed_out' },
    ],
  };
  mount([studio, busyLaptop], null);
  act(() => host!.querySelector<HTMLElement>(`[data-compose-rail="${LAPTOP}"]`)!.click());
  expect(caps()).toEqual(['Computer', 'Running sessions', 'New session in ledger']);
  // The narrow new-session column holds the agents that start there, and only them.
  const side = host!.querySelector<HTMLElement>('.ib-pnl-side')!;
  expect([...side.querySelectorAll('[data-compose-start]')].map((r) => r.getAttribute('data-compose-start'))).toEqual(['claude-code']);
  expect(side.querySelector('[data-compose-start-missing]')).toBeNull();
  // The ones that can't: in the panel's foot, under every column, in the order core gives.
  const missing = [...host!.querySelectorAll<HTMLElement>('[data-compose-start-missing]')];
  expect(missing.map((m) => m.getAttribute('data-compose-start-missing'))).toEqual(['pi', 'codex']);
  for (const m of missing) {
    expect(m.closest('.ib-pnl-foot')).not.toBeNull();
    expect(m.closest('.ib-pnl-col')).toBeNull();
    // Words to read, not options: never in a listbox, never picked.
    expect(m.closest('[role="listbox"]')).toBeNull();
    expect(m.getAttribute('role')).toBeNull();
  }
  const codex = missing[1]!;
  // What is wrong on its own line, how to fix it under it, the commands as code and no stray backticks.
  expect(codex.querySelector('.ib-pnl-nrline')!.textContent).toBe("Codex isn't signed in on Laptop");
  const fix = codex.querySelector('.ib-pnl-nrfix')!;
  expect([...fix.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['codex login', 'plannotator inbox restart']);
  expect(fix.textContent).not.toContain('`');
  expect(missing[0]!.querySelector('.ib-pnl-nrfix')).toBeNull();
  // A screen reader hears why from the new-session list: the strip describes it (they were options in it before).
  const describedBy = side.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  const strip = document.getElementById(describedBy!)!;
  expect(strip.contains(codex) && strip.contains(missing[0]!)).toBe(true);
  // On Studio, where every agent can start, there is no strip and the list points at nothing.
  act(() => host!.querySelector<HTMLElement>(`[data-compose-rail="${HERE}"]`)!.click());
  expect(host!.querySelector('[data-compose-not-ready]')).toBeNull();
  expect(host!.querySelector('.ib-pnl-side')!.hasAttribute('aria-describedby')).toBe(false);
  act(() => host!.querySelector<HTMLElement>(`[data-compose-rail="${LAPTOP}"]`)!.click());
  act(() => codex.click());
  // The keys walk the new-session column and never land on them: → then ↓ ↓ then Enter starts the one agent there.
  key('ArrowRight');
  key('ArrowRight');
  key('ArrowDown');
  key('ArrowDown');
  key('Enter');
  expect(did).toEqual(['start:claude-code']);
});

const harborBilling: ToMachine = {
  ...studio,
  launch: {
    agents: [
      { agent: 'claude-code', name: 'Claude Code' },
      { agent: 'codex', name: 'Codex' },
    ],
    projects: [
      { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor', exists: true },
      { id: 'prj_bill', name: 'billing-svc', root: '/Users/ada/code/billing-svc', exists: true },
    ],
  },
};

test.skipIf(!hasDom)("words typed: a new-session row in another project is not To's choice, and its pick moves To there", () => {
  // To is "New Claude Code session in harbor".
  mount([harborBilling], toStartKey(null, 'claude-code', 'prj_harbor'), { id: 'prj_harbor', root: '/Users/ada/harbor' });
  type('billing');
  const claude = host!.querySelector<HTMLElement>('[data-compose-start="claude-code"]')!;
  expect(claude.getAttribute('data-compose-start-project')).toBe('billing-svc');
  expect(claude.hasAttribute('data-current')).toBe(false);
  act(() => claude.click());
  expect(did).toEqual(['start:claude-code']);
  expect(startedIn).toEqual(['prj_bill']);
});

test.skipIf(!hasDom)("words naming another computer offer that computer's agents, never this one's, and the caption names the computer", () => {
  mount([studio, laptop], null);
  type('laptop');
  expect(startRows().map((r) => r.getAttribute('data-compose-start-machine'))).toEqual([LAPTOP]);
  expect(startRows()[0]!.getAttribute('aria-label')).toBe('New Claude Code session in ledger, on Laptop');
  expect(caps()).toEqual(['Running sessions', 'New session in ledger on Laptop']);
  // An agent's name: each computer that starts it, each under a caption naming its computer.
  act(() => root?.unmount());
  host?.remove();
  mount([studio, laptop], null);
  type('claude');
  expect(startRows().map((r) => `${r.getAttribute('data-compose-start-machine')} ${r.getAttribute('data-compose-start-project')}`)).toEqual([`${HERE} harbor`, `${LAPTOP} ledger`]);
  expect(caps()).toEqual(['Running sessions', 'New session in harbor on Studio', 'New session in ledger on Laptop']);
  expect(startRows()[0]!.getAttribute('aria-label')).toBe('New Claude Code session in harbor, on Studio');
});

test.skipIf(!hasDom)('a new-session caption wraps rather than cut: the project and its computer are whole pieces of their own, and only a project that is cut shows whole in a tooltip', async () => {
  mount([studio, laptop], null);
  type('claude');
  const cap = [...host!.querySelectorAll<HTMLElement>('.ib-pnl-side .ib-pnl-cap')].find((c) => c.textContent === 'New session in ledger on Laptop')!;
  // The caption may take a second line (it was one line that cut "ledger" to "le…").
  expect(cap.classList.contains('ib-pnl-capwrap')).toBe(true);
  // "New session in" is never in the piece that can be cut; the project is that piece alone; "on Laptop" is never cut.
  const words = cap.querySelector<HTMLElement>('[data-compose-cap-words]')!;
  const project = cap.querySelector<HTMLElement>('[data-compose-cap-project]')!;
  const machine = cap.querySelector<HTMLElement>('[data-compose-cap-machine]')!;
  expect(words.textContent).toBe('New session in');
  expect(words.closest('.ib-pnl-cut')).toBeNull();
  expect(project.textContent).toBe('ledger');
  expect(machine.textContent?.trim()).toBe('on Laptop');
  expect(machine.closest('.ib-pnl-cut')).toBeNull();
  // The project and its computer travel together onto the second line.
  expect(project.parentElement).toBe(machine.parentElement);
  expect(project.parentElement!.classList.contains('ib-pnl-capend')).toBe(true);
  // A project that fits gets no tooltip; one cut to "…" shows its whole name.
  sized(project, 40, 120);
  expect(await tooltipOf(project)).toBeNull();
  unhover(project);
  await settle();
  sized(project, 400, 120);
  expect(await tooltipOf(project)).toBe('ledger');
});

test.skipIf(!hasDom)('type, then Enter: words highlight the first row that can be picked, and Enter picks it', () => {
  const claudeOnly: ToMachine = { ...studio, groups: composeGroups([{ project: { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor' }, sessions: [s('claude-code', 'ses_a', 'deploy-notes', '2026-12-01T09:00:00.000Z')] }] as never, null) };
  mount([claudeOnly], null);
  type('codex');
  expect(filled()).toEqual(['New Codex session in harbor']);
  key('Enter');
  expect(did).toEqual(['start:codex']);
  type('deploy');
  expect([...host!.querySelectorAll('.ib-pnl-row.ib-hl')].map((r) => r.getAttribute('data-compose-session'))).toEqual(['ses_a']);
  key('Enter');
  expect(did.at(-1)).toBe('pick:ses_a');
  // No words: back to To's own row (To empty: none).
  type('');
  expect(filled()).toEqual([]);
});

test.skipIf(!hasDom)('words that match nothing highlight nothing, and Enter starts nothing; the rows shown stay a click away', () => {
  mount([studio], null);
  type('biling');
  expect(startRows().length).toBeGreaterThan(0);
  expect(filled()).toEqual([]);
  key('Enter');
  expect(did).toEqual([]);
  act(() => startRows()[0]!.click());
  expect(did).toEqual(['start:claude-code']);
});

test.skipIf(!hasDom)('the highlighted session ends and no other running row matches: the highlight moves to the first new-session row', () => {
  mount([studio], null);
  type('claude');
  expect([...host!.querySelectorAll('.ib-pnl-row.ib-hl')].map((r) => r.getAttribute('data-compose-session'))).toEqual(['ses_a']);
  draw([{ ...studio, groups: composeGroups([{ project: { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor' }, sessions: [s('codex', 'ses_b', '', '2026-12-01T10:00:00.000Z')] }] as never, null) }], null);
  expect(filled()).toEqual(['New Claude Code session in harbor']);
  key('Enter');
  expect(did).toEqual(['start:claude-code']);
});

test.skipIf(!hasDom)("words typed: the rail computer's notice never shows under another computer's caption", () => {
  const off: ToMachine = { ...studio, launch: null, notice: 'Starting agents is off on Studio' };
  mount([off, laptop], null);
  expect(host!.querySelector('[data-compose-start-notice]')?.textContent).toBe('Starting agents is off on Studio');
  type('laptop');
  expect(caps()).toEqual(['Running sessions', 'New session in ledger on Laptop']);
  expect(host!.querySelector('[data-compose-start-notice]')).toBeNull();
});

test.skipIf(!hasDom)('⌘↵ or Ctrl+Enter in the panel is its Enter: it picks the highlighted row and never reaches Send', () => {
  mount([studio], null);
  key('ArrowDown');
  key('Enter', { ctrlKey: true });
  expect(did).toEqual(['pick:ses_b']);
  key('Enter', { metaKey: true });
  expect(did).toEqual(['pick:ses_b', 'pick:ses_b']);
  // Nothing highlighted: it picks nothing, and still never sends.
  act(() => root?.unmount());
  host?.remove();
  did = [];
  mount([studio], null);
  key('Enter', { metaKey: true });
  expect(did).toEqual([]);
  expect(sends).toBe(0);
});

test.skipIf(!hasDom)("running rows: a Rex session's place on its row, a cut title whole in a tooltip, two worktrees of one project told apart by folder", async () => {
  const rex = { ...s('claude-code', 'ses_rex', 'outline', '2026-12-01T08:00:00.000Z'), place: { kind: 'rex', line: 'Rex · quill-docs / outline' } } as unknown as InboxComposeSession;
  const wt = (session: string, root: string, at: string) => ({ ...s('claude-code', session, 'deploy-notes', at), root }) as unknown as InboxComposeSession;
  const m: ToMachine = {
    ...studio,
    groups: composeGroups(
      [
        { project: { id: 'prj_quill', name: 'quill-docs', root: '/Users/ada/quill-docs' }, sessions: [rex] },
        { project: { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor' }, sessions: [wt('ses_login', '/Users/ada/harbor-wt/login', '2026-12-01T09:00:00.000Z'), wt('ses_bill', '/Users/ada/harbor-wt/billing', '2026-12-01T07:00:00.000Z')] },
      ] as never,
      null,
    ),
  };
  mount([m], null);
  const row = (id: string) => host!.querySelector<HTMLElement>(`[data-compose-session="${id}"]`)!;
  // Rex: its logo on the second line, before the project; the place's own line is its tooltip.
  const place = row('ses_rex').querySelector<HTMLElement>('.ib-pnl-sub [data-compose-session-place="rex"]')!;
  expect(place.querySelector('svg, img')).not.toBeNull();
  expect(row('ses_rex').querySelector('.ib-pnl-sub')!.textContent).toBe('quill-docs · Working');
  expect(await tooltipOf(place)).toBe('Rex · quill-docs / outline');
  unhover(place);
  await settle();
  // Two worktrees of harbor: the same agent, name and project, so each names its folder.
  expect(row('ses_login').querySelector('.ib-pnl-sub')!.textContent).toBe('harbor · login · Working');
  expect(row('ses_bill').querySelector('.ib-pnl-sub')!.textContent).toBe('harbor · billing · Working');
  expect(row('ses_login').getAttribute('aria-label')).toContain('~/harbor-wt/login');
  // The Rex row reads apart from the others: no folder added to it.
  expect(row('ses_rex').querySelector('.ib-pnl-sub')!.textContent).not.toContain('·  ·');
  // A cut title shows whole in the app's tooltip; one that fits shows none.
  const fits = row('ses_bill').querySelector<HTMLElement>('.ib-pnl-title')!;
  sized(fits, 120, 120);
  expect(await tooltipOf(fits)).toBeNull();
  const title = row('ses_login').querySelector<HTMLElement>('.ib-pnl-title')!;
  sized(title, 400, 120);
  expect(await tooltipOf(title)).toBe('Claude Code · deploy-notes');
});

test.skipIf(!hasDom)('an ended To and nothing to start: the panel says "No live session matches."', () => {
  mount([{ ...studio, groups: [], launch: null }], 'ses_gone');
  expect(host!.querySelector('[data-compose-panel="who"] .ib-pnl-note')?.textContent).toBe('No live session matches.');
});

test('with another computer linked, the rail and the new-session column take only their content and a running title as long as "Claude Code · Reconcile the month-end…" shows whole', () => {
  // The panel cut it to "Claude Code · Reconcile t…" (fixed 150 and 196 px side columns in the 680 px dialog). Text
  // widths measured in Chromium in the Inbox's own font (Inter Variable), rounded up: the title at 14 px, 277 px; the
  // rail's "this computer" at 12.5 px, 81 px; "Claude Code" at 14 px, 87 px; a start time ("5:56 AM"), 51 px.
  const TITLE = 277;
  const RAIL_TEXT = 81;
  const AGENT = 87;
  const TIME = 51;
  const panel = readFileSync(join(import.meta.dir, 'composePanel.css'), 'utf8');
  const inbox = readFileSync(join(import.meta.dir, '..', 'inbox.css'), 'utf8');
  const ruleIn = (css: string, selector: string) => {
    const at = css.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    return css.slice(at, css.indexOf('}', at));
  };
  const px = (rule: string, prop: string) => {
    const m = new RegExp(`(?:^|[;{\\s])${prop}: ([^;]+)`).exec(rule);
    if (!m) throw new Error(`no ${prop} in ${rule.slice(0, 80)}`);
    return m[1]!.trim().split(/\s+/).map((v) => (v === '0' ? 0 : Number(/^(-?[\d.]+)px$/.exec(v)?.[1] ?? NaN)));
  };
  const dialog = Number(/width: min\((\d+)px/.exec(ruleIn(inbox, '.pn-inbox dialog.ib-cp, dialog.ib-cp'))![1]);
  const [, col] = px(ruleIn(panel, '.ib-pnl-col'), 'padding');
  const row = ruleIn(panel, '.ib-pnl-row');
  const [gap] = px(row, 'gap');
  const [, rowX] = px(row, 'padding');
  const [mark] = px(ruleIn(panel, '.ib-pnl-mark'), 'width');
  const [check] = px(ruleIn(panel, '.ib-pnl-row .ib-cp-check'), 'width');
  const [checkPull] = px(ruleIn(panel, '.ib-pnl-end + .ib-cp-check'), 'margin-left');
  const railRow = ruleIn(panel, '.ib-pnl-rail .ib-pnl-row');
  const [railGap] = px(railRow, 'gap');
  const [railRight] = px(railRow, 'padding-right');
  // Both side columns are sized by what they hold (never a fixed width that leaves the sessions short).
  expect(ruleIn(panel, '[data-compose-panel="who"] .ib-pnl-rail')).toContain('width: max-content');
  expect(ruleIn(panel, '[data-compose-panel="who"] .ib-pnl-side')).toContain('width: max-content');
  const rail = 2 * col! + rowX! + mark! + railGap! + RAIL_TEXT + railRight!;
  const side = 2 * col! + 2 * rowX! + mark! + gap! + AGENT + gap! + check!;
  const main = dialog - rail - side;
  const title = main - 2 * col! - 2 * rowX! - mark! - gap! - gap! - TIME - (gap! + checkPull!) - check!;
  expect(title).toBeGreaterThanOrEqual(TITLE);
});
