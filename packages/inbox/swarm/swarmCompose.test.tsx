/**
 * New message to several agents (swarm/useSwarmPicks.tsx, wired into the real ComposeDialog over a mocked fetch).
 * What this catches: Add an agent or the Swarm badge missing once To has an agent while Swarm is on, or drawn while it
 * is off; a second agent that replaces the first instead of joining it; a picked agent that is not checked in the
 * picker (so it cannot be taken out); the badge not putting `/swarm` in the words; and a Send that drops the other
 * agents (no `tags`), or sends `tags` while Swarm is off (the server refuses them then).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxProject } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');
const { adoptSwarmOn } = (hasDom ? await import('./swarmOn') : {}) as typeof import('./swarmOn');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-24T10:00:00.000Z' };
const OPEN_THREAD = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMT';
const live = (session: string, host: string) => ({ session, host, started_at: '2026-11-24T14:00:00.000Z', last_seen_at: '2026-11-24T15:00:00.000Z', busy: false, idle_since: null, last_thread: null });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, unknown> }[] = [];
/** The Inbox's answer to the Swarm tip's claim: shown (one test), else not. */
let revealShows = false;
/** The sessions running now (a test ends one), and whether To can start a new Claude Code session. */
let running = ['ses_claude', 'ses_codex', 'ses_pi'];
let canStart = false;
/** Pi in another project, its id (null: a folder that is no project of the Inbox's); undefined: none. */
let elsewhere: string | null | undefined;
/** The Send is refused: an open thread has the typed name. */
let nameTaken = false;

beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  revealShows = false;
  running = ['ses_claude', 'ses_codex', 'ses_pi'];
  canStart = false;
  elsewhere = undefined;
  nameTaken = false;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      posts.push({ path, body });
      if (path === '/api/inbox/messages' && nameTaken) return Response.json({ code: 'thread_name_taken', error: 'Taken.', field: 'thread_name', thread_id: OPEN_THREAD }, { status: 409 });
      if (path === '/api/inbox/messages') return Response.json({ thread_id: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMZ' });
      if (path.includes('/reveal')) return Response.json({ show: revealShows && body.id === 'swarm_tip', reveal: { next: null }, board: { on: false }, steps: { on: false } });
      return Response.json({});
    }
    if (path.startsWith(`/api/inbox/threads/${OPEN_THREAD}`)) {
      const message = { id: OPEN_THREAD, project_id: PROJECT.id, thread_id: OPEN_THREAD, reply_to: null, author: { kind: 'agent', host: 'codex', session: 'ses_codex', name: null }, subject: 'Export', subject_question: null, body: 'Done.', created_at: '2026-11-24T15:04:00.000Z', resolved_at: null, idempotency_key: 'k' };
      return Response.json({ thread: { thread_id: OPEN_THREAD, project: PROJECT, subject: 'Export', thread_name: 'Export', resolved_at: null, messages: [message] }, row: null });
    }
    if (path.startsWith('/api/inbox/sessions')) {
      return Response.json({
        serverSession: 's',
        home: '/home/charlie',
        projects: [{ project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, sessions: [live('ses_claude', 'claude-code'), live('ses_codex', 'codex'), live('ses_pi', 'pi')].filter((s) => running.includes(s.session)) }, ...(elsewhere === undefined ? [] : [{ project: { id: elsewhere, name: 'billing', root: '/work/billing' }, sessions: [live('ses_far', 'pi')] }])],
        ...(canStart ? { launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [{ id: PROJECT.id, name: PROJECT.name, root: PROJECT.root, exists: true }, { id: 'prj_2', name: 'billing', root: '/work/billing', exists: true }] } } : {}),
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
  adoptSwarmOn(false);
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

async function open(options: { phone?: boolean; onClose?: () => void; session?: string | null; coordinator?: boolean } = {}) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const request = { ...(options.session === null ? {} : { session: options.session ?? 'ses_claude' }), ...(options.coordinator ? { coordinator: true } : {}) };
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={request} phone={options.phone ?? false} current={null} lastSent={null} home="/home/charlie" onSent={() => {}} onJoined={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={options.onClose ?? (() => {})} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}

test.skipIf(!hasDom)('the Swarm tip up, one Escape still closes New message', async () => {
  const { resetSwarmTipForTests } = await import('./useSwarmTip');
  resetSwarmTipForTests();
  revealShows = true;
  adoptSwarmOn(true);
  let closed = 0;
  await open({ onClose: () => (closed += 1) });
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  for (let i = 0; i < 300 && !document.querySelector('[data-swarm-tip]'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  expect(document.querySelector('[data-swarm-tip]')).not.toBeNull();
  act(() => words().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await until(() => closed > 0, 'New message closed');
  expect(closed).toBe(1);
});

test.skipIf(!hasDom)('the Swarm tip says only what is true today (no task list yet), and goes for good once Swarm is turned on', async () => {
  const { resetSwarmTipForTests } = await import('./useSwarmTip');
  resetSwarmTipForTests();
  revealShows = true;
  adoptSwarmOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  // It shows once the badge has settled (about two seconds).
  for (let i = 0; i < 300 && !document.querySelector('[data-swarm-tip]'); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  const tip = document.querySelector('[data-swarm-tip]')!;
  expect([...tip.querySelectorAll<HTMLElement>('[data-swarm-tip-line]')].map((l) => [l.dataset.swarmTipLine, l.textContent])).toEqual([
    ['together', 'Agents work together'],
    ['ghost', 'Ghost thread'],
  ]);
  // Typing `/swarm` turns it on as the badge does: the tip goes.
  type(words(), 'Refunds are off by a cent. /swarm ');
  await until(() => document.querySelector('[data-swarm-tip]') === null, 'the tip gone');
  expect(inDialog('[data-swarm-badge]')?.getAttribute('aria-pressed')).toBe('true');
});

// A phone (layout B, the owner's pick 2026-11-28): one button in the foot's row says who gets the words; its list
// holds adding, taking out and Swarm's switch. These catch a second control creeping back into the row (a +, a badge,
// a mark per agent), the button not naming who it goes to, Swarm's state missing from it, and the list without Swarm.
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

test.skipIf(!hasDom)('a phone, nobody in To yet: the row asks for an agent as it always has, with no Swarm in it', async () => {
  adoptSwarmOn(true);
  await open({ phone: true, session: null });
  expect(toButton().getAttribute('data-compose-to')).toBe('choose');
  expect(toButton().textContent).toContain('Choose an agent');
  expect(foot().querySelector('[data-swarm-badge], [data-compose-add-agent], [data-swarm-to]')).toBeNull();
});

test.skipIf(!hasDom)('a phone, one agent: one button in the row names that agent; no +, no badge, no other marks beside it', async () => {
  adoptSwarmOn(true);
  await open({ phone: true });
  expect(foot().querySelectorAll('[data-compose-to]').length).toBe(1);
  expect(toButton().textContent).toContain('Claude Code');
  expect(toButton().getAttribute('data-swarm')).toBe('off');
  expect(foot().querySelector('[data-swarm-badge], [data-compose-add-agent], [data-swarm-to]')).toBeNull();
  // Swarm on (typed): the same button wears its look.
  type(words(), 'Find the rounding bug. /swarm ');
  expect(toButton().getAttribute('data-swarm')).toBe('on');
  expect(toButton().textContent).toContain('Claude Code');
});

test.skipIf(!hasDom)('a phone, two agents: the button shows both marks and "2 agents", its list checks both and holds Swarm\'s switch, and on it takes Swarm\'s look', async () => {
  adoptSwarmOn(true);
  await open({ phone: true });
  await tapTo();
  // Swarm's on and off lives in the list, at its head.
  const badge = () => sheet()!.querySelector<HTMLElement>('[data-swarm-badge]');
  expect(badge()?.getAttribute('aria-pressed')).toBe('false');
  expect(sheetRow('ses_claude')?.getAttribute('aria-selected')).toBe('true');
  // A second agent comes in by its row's + (a tap on the row would change To).
  click(sheetRow('ses_codex')!.querySelector('[data-compose-add-agent]'));
  await closeList();

  const button = toButton();
  expect(button.hasAttribute('data-swarm-to')).toBe(true);
  expect(button.querySelectorAll('.ib-atile').length).toBe(2);
  expect(button.querySelector('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  expect(button.getAttribute('aria-label')).toBe('To: Claude Code in ledger and Codex in ledger. Change');
  expect(button.getAttribute('data-swarm')).toBe('off');
  expect(foot().querySelector('[data-swarm-badge], [data-compose-add-agent]')).toBeNull();
  // No mark of an agent beside the button: the row's only marks are its two.
  expect(foot().querySelectorAll('.ib-atile').length).toBe(2);

  // Opened again: both checked; the switch turns Swarm on, and the button takes its look.
  await tapTo();
  expect(sheetRow('ses_claude')?.getAttribute('aria-selected')).toBe('true');
  expect(sheetRow('ses_codex')?.getAttribute('aria-selected')).toBe('true');
  click(badge());
  expect(badge()?.getAttribute('aria-pressed')).toBe('true');
  expect(words().value).toContain('/swarm');
  expect(toButton().getAttribute('data-swarm')).toBe('on');

  // A third, then the first taken out: the next one is To now.
  click(sheetRow('ses_pi'));
  expect(toButton().querySelector('[data-swarm-to-count]')?.textContent).toBe('3 agents');
  click(sheetRow('ses_claude'));
  await closeList();
  expect(toButton().getAttribute('aria-label')).toBe('To: Codex in ledger and Pi in ledger. Change');

  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect(starts()[0]!.body.to).toMatchObject({ session: 'ses_codex' });
  expect(starts()[0]!.body.tags).toEqual([{ host: 'pi', session: 'ses_pi' }]);
});

test.skipIf(!hasDom)("a computer: one agent keeps To's button, Add an agent and the badge; a second makes To one button, its marks stacked and \"2 agents\", with no chips, and the + stays", async () => {
  adoptSwarmOn(true);
  await open();
  const row = inDialog('.ib-cp-to')!;
  expect(row.querySelector('[data-compose-add-agent]')).not.toBeNull();
  expect(row.querySelector('[data-swarm-badge]')).not.toBeNull();
  expect(inDialog('[data-swarm-to]')).toBeNull();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  const stack = row.querySelector('[data-compose-to-several]')!;
  expect(stack).not.toBeNull();
  // To's one button: the row has no other To and no chip; the badge stays.
  expect(row.querySelectorAll('[data-compose-to]').length).toBe(1);
  expect(stack.querySelectorAll('.ib-atile').length).toBe(2);
  expect(stack.querySelector('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  // No chip per agent: the row's only marks are the stack's.
  expect(row.querySelectorAll('.ib-mk').length).toBe(stack.querySelectorAll('.ib-mk').length);
  expect(row.querySelector('[data-swarm-badge]')).not.toBeNull();
  // It opens To's list, and says so as To's own button does.
  expect(stack.getAttribute('aria-haspopup')).toBe('listbox');
  // The + stays (the owner, 2026-12-08: "Especially when I start swarming, the plus button goes away"), and adds a third.
  const add = () => row.querySelector<HTMLButtonElement>('[data-compose-add-agent]');
  expect(add()?.getAttribute('aria-disabled')).toBeNull();
  click(add());
  expect(document.querySelector('[data-compose-session="ses_codex"] .ib-cp-check svg')).not.toBeNull();
  click(document.querySelector('[data-compose-session="ses_pi"]'));
  expect(stack.querySelector('[data-swarm-to-count]')?.textContent).toBe('3 agents');
  // Every agent running is in To now: the + stays, disabled, and says why.
  expect(add()?.getAttribute('aria-disabled')).toBe('true');
  expect(add()?.getAttribute('aria-label')).toBe('Add an agent. No other agent is running.');
});

test.skipIf(!hasDom)('a computer, no other agent to add: the + stays focusable and says why, and a click, Enter or Space opens nothing', async () => {
  running = ['ses_claude'];
  adoptSwarmOn(true);
  await open();
  const add = inDialog<HTMLButtonElement>('[data-compose-add-agent]')!;
  // Not native `disabled`: a keyboard and a screen reader still reach it and hear why.
  expect(add.disabled).toBe(false);
  expect(add.getAttribute('aria-disabled')).toBe('true');
  expect(add.getAttribute('aria-label')).toBe('Add an agent. No other agent is running.');
  act(() => add.focus());
  expectFocusOn(add, 'the +');
  click(add);
  for (const key of ['Enter', ' ']) act(() => add.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  // A button's Enter and Space press it: the press is the click above, which opened nothing.
  expect(document.querySelector('[data-compose-picker]')).toBeNull();
  expect(add.getAttribute('aria-expanded')).toBe('false');
});

test.skipIf(!hasDom)('a computer, one agent: Escape from the list the + opened puts focus back on the +', async () => {
  adoptSwarmOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  const filter = document.querySelector<HTMLElement>('[data-compose-picker] input')!;
  act(() => filter.focus());
  act(() => filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(document.querySelector('[data-compose-picker]')).toBeNull();
  expectFocusOn(inDialog('[data-compose-add-agent]'), 'the +');
});

test.skipIf(!hasDom)('a computer, two agents: Escape from the list the + opened puts focus back on the +, not the stack', async () => {
  adoptSwarmOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  click(inDialog('[data-compose-add-agent]'));
  const filter = document.querySelector<HTMLElement>('[data-compose-picker] input')!;
  act(() => filter.focus());
  act(() => filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(document.querySelector('[data-compose-picker]')).toBeNull();
  expectFocusOn(inDialog('[data-compose-add-agent]'), 'the +');
});

test.skipIf(!hasDom)('a computer: Swarm turned on by typing /swarm keeps Add an agent in To\'s row, and it still adds', async () => {
  adoptSwarmOn(true);
  await open();
  type(words(), 'Find the rounding bug together. /swarm ');
  const row = inDialog('.ib-cp-to')!;
  expect(row.querySelector('[data-swarm-badge]')?.getAttribute('aria-pressed')).toBe('true');
  const add = row.querySelector<HTMLButtonElement>('[data-compose-add-agent]');
  expect(add?.getAttribute('aria-disabled')).toBeNull();
  click(add);
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  expect(row.querySelector('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  expect(row.querySelector<HTMLButtonElement>('[data-compose-add-agent]')?.getAttribute('aria-disabled')).toBeNull();
});

test.skipIf(!hasDom)("a computer: Escape from the stack's list puts focus back on the stack", async () => {
  adoptSwarmOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  const stack = inDialog('[data-compose-to-several]')!;
  click(stack);
  const filter = document.querySelector<HTMLElement>('[data-compose-picker] input')!;
  act(() => filter.focus());
  act(() => filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(document.querySelector('[data-compose-picker]')).toBeNull();
  expectFocusOn(inDialog('[data-compose-to-several]'), 'the stack');
});

test.skipIf(!hasDom)("a computer, a new session in To and other agents: the name field stays, the stack after it on To's line", async () => {
  adoptSwarmOn(true);
  canStart = true;
  await open({ session: null });
  click(inDialog('[data-compose-to]'));
  await until(() => document.querySelector('[data-compose-start="claude-code"]') !== null, 'the start row');
  const startRow = document.querySelector<HTMLElement>('[data-compose-start="claude-code"]');
  if (!startRow) throw new Error('no start row in To');
  click(startRow);
  await until(() => inDialog('[data-compose-add-agent]') !== null, 'Add an agent');
  const field = () => inDialog('.ib-cp-to input');
  expect(field()).not.toBeNull();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  const row = inDialog('.ib-cp-to')!;
  const stack = row.querySelector('[data-compose-to-several]');
  expect(stack).not.toBeNull();
  // The field to name the new session is still there, before the stack, on the same row.
  expect(field()).not.toBeNull();
  expect(field()!.compareDocumentPosition(stack!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(stack!.querySelector('[data-swarm-to-count]')?.textContent).toBe('2 agents');
});

test.skipIf(!hasDom)('a name an open thread has: "Send to that thread" is offered to one agent in To, never while To holds more, as it would leave them out', async () => {
  adoptSwarmOn(true);
  canStart = true;
  nameTaken = true;
  await open();
  type(words(), 'Find the rounding bug.');
  click(inDialog('[data-compose-send]'));
  await until(() => inDialog('[data-compose-thread-name-join]') !== null, 'the offer');
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-start="claude-code"]'));
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  expect(inDialog('[data-compose-thread-name-join]')).toBeNull();
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 2, 'the second Send');
  await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
  expect(inDialog('[data-compose-thread-name-join]')).toBeNull();
  expect(document.body.textContent).toContain('Another open thread in this project has this name.');
});

/** A new Claude Code in To and a second beside it, then To changed to the Pi in billing. */
async function newOnesThenElsewhere() {
  adoptSwarmOn(true);
  canStart = true;
  await open({ session: null });
  click(inDialog('[data-compose-to]'));
  await until(() => document.querySelector('[data-compose-start="claude-code"]') !== null, 'the start row');
  click(document.querySelector('[data-compose-start="claude-code"]'));
  await until(() => inDialog('[data-compose-add-agent]') !== null, 'Add an agent');
  click(inDialog('[data-compose-add-agent]'));
  click([...document.querySelectorAll('[data-compose-start="claude-code"]')].at(-1)!);
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  click(inDialog('.ib-cp-tobtn'));
  await until(() => document.querySelector('[data-compose-session="ses_far"]') !== null, 'the Pi in billing');
  click(document.querySelector('[data-compose-session="ses_far"]'));
  await until(() => inDialog('[data-compose-to="ses_far"]') !== null, 'To changed');
}

test.skipIf(!hasDom)('To changed to another project: a new agent picked before stays, and starts there', async () => {
  elsewhere = 'prj_2';
  await newOnesThenElsewhere();
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  type(words(), 'Split the refunds work between you.');
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect(starts()[0]!.body).toMatchObject({ to: { session: 'ses_far' }, starts: [{ label: 'New Claude Code', launch: { agent: 'claude-code', project_id: 'prj_2' } }] });
});

test.skipIf(!hasDom)('To changed to where nothing can start: the new agent picked before leaves To, and the window says so', async () => {
  elsewhere = null;
  await newOnesThenElsewhere();
  await until(() => inDialog('[role="alert"]') !== null, 'the line');
  expect(inDialog('[role="alert"]')?.textContent).toBe("New Claude Code 2 can't start there, so it was taken out of To.");
  expect(inDialog('[data-swarm-to-count]')).toBeNull();
});

test.skipIf(!hasDom)("To's first taken out beside a new agent: the new one is To, and Send starts it once", async () => {
  adoptSwarmOn(true);
  canStart = true;
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-start="claude-code"]'));
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  click(inDialog('[data-compose-to-several]'));
  click(document.querySelector('[data-compose-session="ses_claude"]'));
  await until(() => inDialog('[data-swarm-to-count]') === null, 'one agent in To');
  type(words(), 'Find the rounding bug.');
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect(starts()[0]!.body.to).toMatchObject({ launch: { agent: 'claude-code', project_id: PROJECT.id } });
  expect(starts()[0]!.body.starts).toBeUndefined();
});

test.skipIf(!hasDom)("a computer's one button for several opens their list checked; taking out To's first makes the next one To, and one left is To's own button again", async () => {
  adoptSwarmOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  click(inDialog('[data-compose-to-several]'));
  expect(document.querySelector('[data-compose-session="ses_claude"] .ib-cp-check svg')).not.toBeNull();
  expect(document.querySelector('[data-compose-session="ses_codex"] .ib-cp-check svg')).not.toBeNull();
  click(document.querySelector('[data-compose-session="ses_claude"]'));
  // Codex alone now: To's own button names it, and Add an agent is back.
  await until(() => inDialog('[data-compose-to-several]') === null, 'one agent in To');
  expect(inDialog('[data-compose-to]')?.getAttribute('data-compose-to')).toBe('ses_codex');
  expect(inDialog('[data-compose-add-agent]')).not.toBeNull();
});

test.skipIf(!hasDom)("a computer, three agents, To's first taken out: the next is To, the third stays, and Send says so", async () => {
  adoptSwarmOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  click(inDialog('[data-compose-to-several]'));
  click(document.querySelector('[data-compose-session="ses_pi"]'));
  click(inDialog('[data-compose-to-several]'));
  click(document.querySelector('[data-compose-session="ses_claude"]'));
  await until(() => inDialog('[data-compose-to]')?.getAttribute('data-compose-to') === 'ses_codex', 'Codex in To');
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  type(words(), 'Split the refunds work between you.');
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect(starts()[0]!.body.to).toMatchObject({ session: 'ses_codex' });
  expect(starts()[0]!.body.tags).toEqual([{ host: 'pi', session: 'ses_pi' }]);
});

test.skipIf(!hasDom)("a computer: an agent picked that has since ended is never made To; the next one still running is, and the ended one leaves", async () => {
  adoptSwarmOn(true);
  await open();
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  click(inDialog('[data-compose-to-several]'));
  click(document.querySelector('[data-compose-session="ses_pi"]'));
  // Codex ends; the sessions are read again.
  running = ['ses_claude', 'ses_pi'];
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  click(inDialog('[data-compose-to-several]'));
  await until(() => document.querySelector('[data-compose-session="ses_codex"]') === null, 'Codex gone from the list');
  click(document.querySelector('[data-compose-session="ses_claude"]'));
  await until(() => inDialog('[data-compose-to]')?.getAttribute('data-compose-to') === 'ses_pi', 'Pi in To');
  // Pi alone: To's own button, not an emptied To.
  expect(inDialog('[data-compose-to-several]')).toBeNull();
  type(words(), 'Find the rounding bug.');
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect(starts()[0]!.body.to).toMatchObject({ session: 'ses_pi' });
  expect(starts()[0]!.body.tags).toBeUndefined();
});

test.skipIf(!hasDom)('Swarm on: two more agents join To with the first, each checked in the picker, the badge puts /swarm in the words, and Send carries them as tags', async () => {
  adoptSwarmOn(true);
  await open();
  expect(inDialog('[data-swarm-badge]')?.getAttribute('aria-pressed')).toBe('false');
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  click(inDialog('[data-compose-to-several]'));
  click(document.querySelector('[data-compose-session="ses_pi"]'));
  // The first stays To's first; the one button says all three.
  expect(inDialog('[data-compose-to]')?.getAttribute('aria-label')).toBe('To: Claude Code in ledger, Codex in ledger and Pi in ledger. Change');
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('3 agents');
  // Both are checked when the picker opens again, so a second press takes one out.
  click(inDialog('[data-compose-to-several]'));
  expect(document.querySelector('[data-compose-session="ses_codex"] .ib-cp-check svg')).not.toBeNull();
  expect(document.querySelector('[data-compose-session="ses_pi"] .ib-cp-check svg')).not.toBeNull();
  click(document.querySelector('[data-compose-session="ses_pi"]'));
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  click(inDialog('[data-compose-to-several]'));
  click(document.querySelector('[data-compose-session="ses_pi"]'));

  type(words(), 'Split the refunds work between you.');
  click(inDialog('[data-swarm-badge]'));
  expect(inDialog('[data-swarm-badge]')?.getAttribute('aria-pressed')).toBe('true');
  expect(words().value).toContain('/swarm');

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
  const { swarmPickTags } = await import('./useSwarmPicks');
  const target = (session: string, host: string) => ({ ...live(session, host), root: PROJECT.root, project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root } });
  const machines = [
    { key: 'here', machine: null },
    { key: 'ibx_studio', machine: 'ibx_studio' },
  ] as unknown as Parameters<typeof swarmPickTags>[1];
  const picks = [
    { target: target('ses_codex', 'codex'), machineKey: 'here' },
    { target: target('ses_far', 'pi'), machineKey: 'ibx_studio' },
  ];
  // A thread made on this computer: the far agent carries its computer.
  expect(swarmPickTags(picks, machines, null, 'ibx_self')).toEqual([
    { host: 'codex', session: 'ses_codex' },
    { host: 'pi', session: 'ses_far', machine: 'ibx_studio' },
  ]);
  // A thread made on the studio computer: this computer's agent is named by this computer's id, the studio's by none.
  expect(swarmPickTags(picks, machines, 'ibx_studio', 'ibx_self')).toEqual([
    { host: 'codex', session: 'ses_codex', machine: 'ibx_self' },
    { host: 'pi', session: 'ses_far' },
  ]);
});

test.skipIf(!hasDom)('Swarm on, Coordinator ticked: no Add an agent, no badge, no tags; unticked, they and the agents added before come back', async () => {
  adoptSwarmOn(true);
  await open({ coordinator: true });
  const coordinator = () => inDialog('[data-compose-coordinator]');
  expect(coordinator()?.getAttribute('aria-pressed')).toBe('true');
  expect(inDialog('[data-compose-add-agent]')).toBeNull();
  expect(inDialog('[data-swarm-badge]')).toBeNull();
  // Unticked: Swarm is New message's again; an agent added.
  click(coordinator());
  click(inDialog('[data-compose-add-agent]'));
  click(document.querySelector('[data-compose-session="ses_codex"]'));
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  // Ticked again: To is its first alone, nothing of Swarm's drawn.
  click(coordinator());
  expect(inDialog('[data-compose-add-agent]')).toBeNull();
  expect(inDialog('[data-swarm-badge]')).toBeNull();
  expect(inDialog('[data-compose-to-several]')).toBeNull();
  expect(inDialog('[data-compose-to]')?.getAttribute('data-compose-to')).toBe('ses_claude');
  // Unticked: the agent added before is back.
  click(coordinator());
  expect(inDialog('[data-swarm-to-count]')?.textContent).toBe('2 agents');
  expect(inDialog('[data-swarm-badge]')).not.toBeNull();
  // Ticked, Send goes to To alone.
  click(coordinator());
  type(words(), 'Run the refunds work.');
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect(starts()[0]!.body.to).toMatchObject({ session: 'ses_claude' });
  expect('tags' in starts()[0]!.body).toBe(false);
});

test.skipIf(!hasDom)("a phone, Swarm on, Coordinator ticked: To's list has no badge and no + on its rows", async () => {
  adoptSwarmOn(true);
  await open({ phone: true, coordinator: true });
  click(inDialog('[data-compose-to]'));
  await until(() => document.querySelector('[data-compose-to-sheet] [data-compose-session="ses_codex"]') !== null, 'the To list');
  expect(document.querySelector('[data-compose-to-sheet] [data-swarm-badge]')).toBeNull();
  expect(document.querySelector('[data-compose-to-sheet] [data-compose-add-agent]')).toBeNull();
});

test.skipIf(!hasDom)('Swarm off: New message has no Add an agent and no badge, and Send carries no tags', async () => {
  await open();
  expect(inDialog('[data-compose-add-agent]')).toBeNull();
  expect(inDialog('[data-swarm-badge]')).toBeNull();
  type(words(), 'Look at the refunds.');
  click(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  expect('tags' in starts()[0]!.body).toBe(false);
});
