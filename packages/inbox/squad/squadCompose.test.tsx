/**
 * New message to several agents (squad/useSquadPicks.tsx, wired into the real ComposeDialog over a mocked fetch).
 * What this catches: Add an agent or the Squad badge missing once To has an agent while Squad is on, or drawn while it
 * is off; a second agent that replaces the first instead of joining it; a picked agent that is not checked in the
 * picker (so it cannot be taken out); the badge not putting `/squad` in the words; and a Send that drops the other
 * agents (no `tags`), or sends `tags` while Squad is off (the server refuses them then).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxProject } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');
const { adoptSquadOn } = (hasDom ? await import('./squadOn') : {}) as typeof import('./squadOn');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-24T10:00:00.000Z' };
const live = (session: string, host: string) => ({ session, host, started_at: '2026-11-24T14:00:00.000Z', last_seen_at: '2026-11-24T15:00:00.000Z', busy: false, idle_since: null, last_thread: null });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, unknown> }[] = [];
/** The Inbox's answer to the Squad tip's claim: shown (one test), else not. */
let revealShows = false;

beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  revealShows = false;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      posts.push({ path, body });
      if (path === '/api/inbox/messages') return Response.json({ thread_id: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMZ' });
      if (path.includes('/reveal')) return Response.json({ show: revealShows && body.id === 'squad_tip', reveal: { next: null }, board: { on: false }, steps: { on: false } });
      return Response.json({});
    }
    if (path.startsWith('/api/inbox/sessions')) {
      return Response.json({
        serverSession: 's',
        home: '/home/charlie',
        projects: [{ project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, sessions: [live('ses_claude', 'claude-code'), live('ses_codex', 'codex'), live('ses_pi', 'pi')] }],
      });
    }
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
  adoptSquadOn(false);
});

const inDialog = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector('dialog[data-compose]')?.querySelector<T>(selector) ?? null;
const words = () => inDialog<HTMLTextAreaElement>('[data-compose-text] textarea')!;
const starts = () => posts.filter((p) => p.path === '/api/inbox/messages');

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

function type(input: HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const click = (el: Element | null) => {
  if (!el) throw new Error('nothing to press');
  act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
};

async function open(options: { phone?: boolean; onClose?: () => void; session?: string | null } = {}) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const request = options.session === null ? {} : { session: options.session ?? 'ses_claude' };
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={request} phone={options.phone ?? false} current={null} lastSent={null} home="/home/charlie" onSent={() => {}} onJoined={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={options.onClose ?? (() => {})} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}

test.skipIf(!hasDom)('the Squad tip up, one Escape still closes New message', async () => {
  const { resetSquadTipForTests } = await import('./useSquadTip');
  resetSquadTipForTests();
  revealShows = true;
  adoptSquadOn(true);
  let closed = 0;
  await open({ onClose: () => (closed += 1) });
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  for (let i = 0; i < 300 && !document.querySelector('[data-squad-tip]'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  expect(document.querySelector('[data-squad-tip]')).not.toBeNull();
  act(() => words().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await until(() => closed > 0, 'New message closed');
  expect(closed).toBe(1);
});

test.skipIf(!hasDom)('the Squad tip says only what is true today (no task list yet), and goes for good once Squad is turned on', async () => {
  const { resetSquadTipForTests } = await import('./useSquadTip');
  resetSquadTipForTests();
  revealShows = true;
  adoptSquadOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  // It shows once the badge has settled (about two seconds).
  for (let i = 0; i < 300 && !document.querySelector('[data-squad-tip]'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  const tip = document.querySelector('[data-squad-tip]')!;
  expect([...tip.querySelectorAll<HTMLElement>('[data-squad-tip-line]')].map((l) => [l.dataset.squadTipLine, l.textContent])).toEqual([
    ['together', 'Agents work together'],
    ['ghost', 'Ghost thread'],
  ]);
  // Typing `/squad` turns it on as the badge does: the tip goes.
  type(words(), 'Refunds are off by a cent. /squad ');
  await until(() => document.querySelector('[data-squad-tip]') === null, 'the tip gone');
  expect(inDialog('[data-squad-badge]')?.getAttribute('aria-pressed')).toBe('true');
});

// A phone (layout B, the owner's pick 2026-11-28): one button in the foot's row says who gets the words; its list
// holds adding, taking out and Squad's switch. These catch a second control creeping back into the row (a +, a badge,
// a mark per agent), the button not naming who it goes to, Squad's state missing from it, and the list without Squad.
const foot = () => inDialog('.ib-cp-foot')!;
const toButton = () => foot().querySelector<HTMLElement>('[data-compose-to]')!;
const sheet = () => document.querySelector<HTMLElement>('[data-compose-to-sheet]');
const sheetRow = (session: string) => sheet()?.querySelector<HTMLElement>(`[data-compose-session="${session}"]`) ?? null;
async function tapTo() {
  click(toButton());
  await until(() => sheet() !== null, 'the To list');
}
async function closeList() {
  click(document.querySelector('[data-sheet-scrim]'));
  await until(() => sheet() === null || !sheet()!.hasAttribute('data-shown'), 'the To list closed');
}

test.skipIf(!hasDom)('a phone, nobody in To yet: the row asks for an agent as it always has, with no Squad in it', async () => {
  adoptSquadOn(true);
  await open({ phone: true, session: null });
  expect(toButton().getAttribute('data-compose-to')).toBe('choose');
  expect(toButton().textContent).toContain('Choose an agent');
  expect(foot().querySelector('[data-squad-badge], [data-compose-add-agent], [data-squad-to]')).toBeNull();
});

test.skipIf(!hasDom)('a phone, one agent: one button in the row names that agent; no +, no badge, no other marks beside it', async () => {
  adoptSquadOn(true);
  await open({ phone: true });
  expect(foot().querySelectorAll('[data-compose-to]').length).toBe(1);
  expect(toButton().textContent).toContain('Claude Code');
  expect(toButton().getAttribute('data-squad')).toBe('off');
  expect(foot().querySelector('[data-squad-badge], [data-compose-add-agent], [data-compose-also], [data-compose-squad-line]')).toBeNull();
  // Squad on (typed): the same button wears its look.
  type(words(), 'Find the rounding bug. /squad ');
  expect(toButton().getAttribute('data-squad')).toBe('on');
  expect(toButton().textContent).toContain('Claude Code');
});

test.skipIf(!hasDom)('a phone, two agents: the button shows both marks and "2 agents", its list checks both and holds Squad\'s switch, and on it takes Squad\'s look', async () => {
  adoptSquadOn(true);
  await open({ phone: true });
  await tapTo();
  // Squad's on and off lives in the list, at its head.
  const badge = () => sheet()!.querySelector<HTMLElement>('[data-squad-badge]');
  expect(badge()?.getAttribute('aria-pressed')).toBe('false');
  expect(sheetRow('ses_claude')?.getAttribute('aria-selected')).toBe('true');
  // A second agent comes in by its row's + (a tap on the row would change To).
  click(sheetRow('ses_codex')!.querySelector('[data-compose-add-agent]'));
  await closeList();

  const button = toButton();
  expect(button.hasAttribute('data-squad-to')).toBe(true);
  expect(button.querySelectorAll('.ib-atile').length).toBe(2);
  expect(button.querySelector('[data-squad-to-count]')?.textContent).toBe('2 agents');
  expect(button.getAttribute('aria-label')).toBe('To: Claude Code in ledger and Codex in ledger. Change');
  expect(button.getAttribute('data-squad')).toBe('off');
  expect(foot().querySelector('[data-squad-badge], [data-compose-add-agent], [data-compose-also]')).toBeNull();

  // Opened again: both checked; the switch turns Squad on, and the button takes its look.
  await tapTo();
  expect(sheetRow('ses_claude')?.getAttribute('aria-selected')).toBe('true');
  expect(sheetRow('ses_codex')?.getAttribute('aria-selected')).toBe('true');
  click(badge());
  expect(badge()?.getAttribute('aria-pressed')).toBe('true');
  expect(words().value).toContain('/squad');
  expect(toButton().getAttribute('data-squad')).toBe('on');

  // A third, then the first taken out: the next one is To now.
  click(sheetRow('ses_pi'));
  expect(toButton().querySelector('[data-squad-to-count]')?.textContent).toBe('3 agents');
  click(sheetRow('ses_claude'));
  await closeList();
  expect(toButton().getAttribute('aria-label')).toBe('To: Codex in ledger and Pi in ledger. Change');

  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect(starts()[0]!.body.to).toMatchObject({ session: 'ses_codex' });
  expect(starts()[0]!.body.tags).toEqual([{ host: 'pi', session: 'ses_pi' }]);
});

test.skipIf(!hasDom)('a computer is unchanged: To, then the other agents, Add an agent and the badge in To\'s row; no phone button', async () => {
  adoptSquadOn(true);
  await open();
  const row = inDialog('.ib-cp-to')!;
  expect(row.querySelector('[data-compose-add-agent]')).not.toBeNull();
  expect(row.querySelector('[data-squad-badge]')).not.toBeNull();
  expect(inDialog('[data-squad-to]')).toBeNull();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  expect(row.querySelector('[data-compose-also="ses_codex"]')).not.toBeNull();
  expect(inDialog('[data-squad-to]')).toBeNull();
});

test.skipIf(!hasDom)('Squad on: two more agents join To beside the first, each checked in the picker, the badge puts /squad in the words, and Send carries them as tags', async () => {
  adoptSquadOn(true);
  await open();
  expect(inDialog('[data-squad-badge]')?.getAttribute('aria-pressed')).toBe('false');
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_pi"]'));
  // The first stays in To; the others sit beside it.
  expect(inDialog('[data-compose-to]')?.textContent).toContain('Claude Code');
  expect([...document.querySelectorAll('[data-compose-also]')].map((el) => el.getAttribute('data-compose-also'))).toEqual(['ses_codex', 'ses_pi']);
  // Both are checked when the picker opens again, so a second press takes one out.
  click(inDialog('[data-compose-add-agent]'));
  expect(document.querySelector('[data-compose-session="ses_codex"] .ib-cp-check svg')).not.toBeNull();
  expect(document.querySelector('[data-compose-session="ses_pi"] .ib-cp-check svg')).not.toBeNull();
  click(document.querySelector('[data-compose-session="ses_pi"]'));
  expect(document.querySelector('[data-compose-also="ses_pi"]')).toBeNull();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_pi"]'));

  type(words(), 'Split the refunds work between you.');
  click(inDialog('[data-squad-badge]'));
  expect(inDialog('[data-squad-badge]')?.getAttribute('aria-pressed')).toBe('true');
  expect(words().value).toContain('/squad');

  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  const body = starts()[0]!.body;
  expect(body.to).toMatchObject({ session: 'ses_claude' });
  expect(body.tags).toEqual([
    { host: 'codex', session: 'ses_codex' },
    { host: 'pi', session: 'ses_pi' },
  ]);
});

test.skipIf(!hasDom)('an agent picked on another computer than the thread\'s is tagged with its computer; one on the thread\'s computer is not', async () => {
  const { squadPickTags } = await import('./useSquadPicks');
  const target = (session: string, host: string) => ({ ...live(session, host), root: PROJECT.root, project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root } });
  const machines = [
    { key: 'here', machine: null },
    { key: 'ibx_studio', machine: 'ibx_studio' },
  ] as unknown as Parameters<typeof squadPickTags>[1];
  const picks = [
    { target: target('ses_codex', 'codex'), machineKey: 'here' },
    { target: target('ses_far', 'pi'), machineKey: 'ibx_studio' },
  ];
  // A thread made on this computer: the far agent carries its computer.
  expect(squadPickTags(picks, machines, null, 'ibx_self')).toEqual([
    { host: 'codex', session: 'ses_codex' },
    { host: 'pi', session: 'ses_far', machine: 'ibx_studio' },
  ]);
  // A thread made on the studio computer: this computer's agent is named by this computer's id, the studio's by none.
  expect(squadPickTags(picks, machines, 'ibx_studio', 'ibx_self')).toEqual([
    { host: 'codex', session: 'ses_codex', machine: 'ibx_self' },
    { host: 'pi', session: 'ses_far' },
  ]);
});

test.skipIf(!hasDom)('Squad off: New message has no Add an agent and no badge, and Send carries no tags', async () => {
  await open();
  expect(inDialog('[data-compose-add-agent]')).toBeNull();
  expect(inDialog('[data-squad-badge]')).toBeNull();
  type(words(), 'Look at the refunds.');
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect('tags' in starts()[0]!.body).toBe(false);
});
