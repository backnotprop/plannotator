/**
 * A phone's New message To list while the Swarm setting is on (swarm/useSwarmPicks.tsx, the real ComposeDialog over a
 * mocked fetch). What this catches:
 * - a tap on another agent that adds it instead of changing To, with one agent in To and Swarm off: a phone could then
 *   never send to one running agent alone once To held a new session, and changing the agent took four taps;
 * - a swap that plays the Swarm badge's Gather (or claims its first-time note) as if a second agent had joined;
 * - the `+` at a row's end not adding beside To, or a tap closing the list while several agents are being chosen, or
 *   every row's `+` named alike;
 * - "Start new" rows on the most recent project instead of the one the person is in, and To's own start not checked;
 * - a spoken name for several agents that cannot tell two sessions of one agent apart;
 * - and, with the setting off, any of it reaching the phone at all.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');
const { adoptSwarmOn } = (hasDom ? await import('./swarmOn') : {}) as typeof import('./swarmOn');
const { resetSwarmTipForTests } = (hasDom ? await import('./useSwarmTip') : {}) as typeof import('./useSwarmTip');

// The most recent project (launch's first) is harbor; the person is in fern-api.
const HARBOR = { id: 'prj_harbor', name: 'harbor', root: '/work/harbor' };
const FERN = { id: 'prj_fern', name: 'fern-api', root: '/work/fern-api' };
const LAUNCH: InboxComposeLaunch = {
  agents: [{ agent: 'claude-code', name: 'Claude Code' }],
  projects: [
    { ...HARBOR, exists: true },
    { ...FERN, exists: true },
  ],
};
const live = (session: string, host: string) => ({ session, host, started_at: '2026-11-24T14:00:00.000Z', last_seen_at: '2026-11-24T15:00:00.000Z', busy: false, idle_since: null, last_thread: null });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  resetSwarmTipForTests();
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      posts.push({ path, body });
      if (path === '/api/inbox/messages') return Response.json({ thread_id: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMZ' });
      if (path.includes('/reveal')) return Response.json({ show: body.id === 'swarm_tip', reveal: { next: null }, board: { on: false }, steps: { on: false } });
      return Response.json({});
    }
    if (path.startsWith('/api/inbox/sessions')) {
      return Response.json({
        serverSession: 's',
        home: '/home/charlie',
        projects: [
          { project: FERN, sessions: [live('ses_claude', 'claude-code'), live('ses_codex', 'codex'), live('ses_pi', 'pi')] },
          { project: HARBOR, sessions: [live('ses_claude2', 'claude-code')] },
        ],
        launch: LAUNCH,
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
const foot = () => inDialog('.ib-cp-foot')!;
const toButton = () => foot().querySelector<HTMLElement>('[data-compose-to]')!;
const sheet = () => document.querySelector<HTMLElement>('[data-compose-to-sheet]');
const shown = () => sheet()?.hasAttribute('data-shown') ?? false;
const row = (session: string) => sheet()?.querySelector<HTMLElement>(`[data-compose-session="${session}"]`) ?? null;
const startRow = () => sheet()?.querySelector<HTMLElement>('[data-compose-start="claude-code"]') ?? null;
const plus = (session: string) => row(session)?.querySelector<HTMLElement>('[data-compose-add-agent]') ?? null;
const badge = () => sheet()?.querySelector<HTMLElement>('[data-swarm-badge]') ?? null;
const starts = () => posts.filter((p) => p.path === '/api/inbox/messages');
const tipClaims = () => posts.filter((p) => p.path.includes('/reveal') && p.body.id === 'swarm_tip');

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}
/** Reduced motion: the first-time note's timer, when one is set, is 0 ms (swarmBadgeMotion.ts `swarmTipAfterMs`). */
function reduceMotion(): () => void {
  const saved = window.matchMedia;
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
  return () => {
    window.matchMedia = saved;
  };
}
/** One turn of the timers: a 0 ms timer set before it has run, and what it sent. */
const timersRun = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

/** A tap, counted: the tests say how many a person needs. */
let taps = 0;
const tap = (el: Element | null) => {
  if (!el) throw new Error('nothing to press');
  taps += 1;
  act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
};
async function openTo() {
  tap(toButton());
  await until(() => shown(), 'the To list');
}

async function open(session: string | null = 'ses_claude') {
  taps = 0;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={session ? { session } : {}} phone current={{ ...FERN }} lastSent={null} home="/home/charlie" onSent={() => {}} onJoined={() => {}} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}
async function send() {
  const words = inDialog<HTMLTextAreaElement>('[data-compose-text] textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(words, 'Look at the refunds.');
    words.dispatchEvent(new Event('input', { bubbles: true }));
  });
  tap(inDialog('[data-compose-send]'));
  await until(() => starts().length === 1, 'the send');
  return starts()[0]!.body;
}

test.skipIf(!hasDom)('one agent, Swarm off: a tap on another agent changes To in two taps and closes the list, with no Gather and no Swarm note', async () => {
  adoptSwarmOn(true);
  const restore = reduceMotion();
  try {
    await open();
    await openTo();
    tap(row('ses_codex'));
    await until(() => !shown(), 'the list closed');
    expect(taps).toBe(2);
    expect(toButton().getAttribute('data-compose-to')).toBe('ses_codex');
    expect(foot().querySelector('[data-swarm-to]')).toBeNull();
    // Opened again: the badge rests (no Gather was owed) and its first-time note is never claimed (its timer, had one
    // been set, is 0 ms here and runs before this turn's).
    await openTo();
    expect(badge()?.closest('[data-state]')?.getAttribute('data-state')).toBe('off');
    await timersRun();
    expect(tipClaims()).toEqual([]);
    expect(document.querySelector('[data-swarm-tip]')).toBeNull();
    const body = await send();
    expect(body.to).toMatchObject({ session: 'ses_codex' });
    expect('tags' in body).toBe(false);
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('To set to a new session: a tap on a running agent makes it To alone, and Send goes to it with no new session', async () => {
  adoptSwarmOn(true);
  await open();
  await openTo();
  tap(startRow());
  await until(() => toButton().getAttribute('data-compose-to') === 'start', 'a new session in To');
  await until(() => !shown(), 'the list closed');
  await openTo();
  tap(row('ses_codex'));
  await until(() => !shown(), 'the list closed');
  expect(toButton().getAttribute('data-compose-to')).toBe('ses_codex');
  expect(foot().querySelector('[data-swarm-to]')).toBeNull();
  const body = await send();
  expect(body.to).toMatchObject({ session: 'ses_codex' });
  expect('tags' in body).toBe(false);
  expect('launch' in body).toBe(false);
});

test.skipIf(!hasDom)('one agent: the + at a row\'s end adds it beside To and keeps the list open; then a tap adds or takes out, down to To alone', async () => {
  adoptSwarmOn(true);
  await open();
  await openTo();
  // To's own row has no +; every other running agent has one.
  expect(plus('ses_claude')).toBeNull();
  expect(plus('ses_pi')).not.toBeNull();
  // Each + is named "Add an agent" and then by its row, which says the agent: no two read the same.
  const named = (session: string) => plus(session)!.getAttribute('aria-labelledby')!.split(' ').map((id) => document.getElementById(id)?.getAttribute('aria-label'));
  expect(named('ses_pi')).toEqual(['Add an agent', row('ses_pi')!.getAttribute('aria-label')]);
  expect(named('ses_pi')[1]).toStartWith('Pi');
  expect(named('ses_codex')[1]).toStartWith('Codex');
  tap(plus('ses_codex'));
  await until(() => foot().querySelector('[data-swarm-to-count]')?.textContent === '2 agents', 'two agents');
  expect(shown()).toBe(true);
  expect(row('ses_codex')?.getAttribute('aria-selected')).toBe('true');
  // Two chosen: no + any more; a tap adds and the list stays.
  expect(plus('ses_pi')).toBeNull();
  tap(row('ses_pi'));
  await until(() => foot().querySelector('[data-swarm-to-count]')?.textContent === '3 agents', 'three agents');
  expect(shown()).toBe(true);
  tap(row('ses_pi'));
  tap(row('ses_codex'));
  await until(() => foot().querySelector('[data-swarm-to]') === null, 'To alone');
  expect(shown()).toBe(true);
  expect(toButton().getAttribute('data-compose-to')).toBe('ses_claude');
  expect(foot().querySelector('[data-swarm-to]')).toBeNull();
  // Closed by the sheet's own scrim.
  tap(document.querySelector('[data-sheet-scrim]'));
  await until(() => !shown(), 'the list closed');
  const body = await send();
  expect(body.to).toMatchObject({ session: 'ses_claude' });
  expect('tags' in body).toBe(false);
});

test.skipIf(!hasDom)('Swarm turned on in the list with one agent: a tap on another adds it and the list stays open', async () => {
  adoptSwarmOn(true);
  await open();
  await openTo();
  tap(badge());
  expect(badge()?.getAttribute('aria-pressed')).toBe('true');
  tap(row('ses_codex'));
  await until(() => foot().querySelector('[data-swarm-to-count]')?.textContent === '2 agents', 'two agents');
  expect(shown()).toBe(true);
  expect(toButton().getAttribute('data-compose-to')).not.toBe('ses_codex');
  expect(row('ses_codex')?.getAttribute('aria-selected')).toBe('true');
  expect(taps).toBe(3);
});

test.skipIf(!hasDom)('the list\'s Start new rows start in the project the person is in, as To\'s own list does, and To\'s start is checked', async () => {
  adoptSwarmOn(true);
  await open();
  await openTo();
  expect(startRow()?.getAttribute('data-compose-start-project')).toBe('fern-api');
  tap(startRow());
  await until(() => toButton().getAttribute('data-compose-to') === 'start', 'a new session in To');
  await until(() => !shown(), 'the list closed');
  expect(inDialog('[data-compose-start-line]')?.textContent).toContain('fern-api');
  await openTo();
  expect(startRow()?.getAttribute('data-compose-start-project')).toBe('fern-api');
  expect(startRow()?.getAttribute('aria-selected')).toBe('true');
});

test.skipIf(!hasDom)('several agents: the button says each as To says one, so two Claude Code sessions are told apart', async () => {
  adoptSwarmOn(true);
  await open();
  await openTo();
  tap(badge());
  tap(row('ses_claude2'));
  await until(() => foot().querySelector('[data-swarm-to]') !== null, 'the several agents button');
  expect(toButton().getAttribute('aria-label')).toBe('To: Claude Code in fern-api and Claude Code in harbor. Change');
});

test.skipIf(!hasDom)('a new session and a running agent: the button says the new session as To does', async () => {
  adoptSwarmOn(true);
  await open();
  await openTo();
  tap(startRow());
  await until(() => !shown(), 'the list closed');
  await openTo();
  tap(badge());
  tap(row('ses_codex'));
  await until(() => foot().querySelector('[data-swarm-to]') !== null, 'the several agents button');
  expect(toButton().getAttribute('aria-label')).toBe('To: a new Claude Code session and Codex in fern-api. Change');
});

test.skipIf(!hasDom)('the Swarm setting off: a phone\'s To is To alone, its list has no Swarm, no + and no several agents, and a tap changes To', async () => {
  await open();
  const swarmBits = '[data-swarm], [data-swarm-to], [data-swarm-badge], [data-sheet-aside], [data-compose-add-agent], [data-compose-to-several], .ib-swto, .ib-swarm-end';
  expect(document.querySelector(swarmBits)).toBeNull();
  expect(toButton().getAttribute('aria-label')).toBe('To: Claude Code in fern-api. Change');
  await openTo();
  // One To list, To's own (with its Start new rows on the project the person is in).
  expect(document.querySelectorAll('[data-compose-to-sheet]').length).toBe(1);
  expect(document.querySelector(swarmBits)).toBeNull();
  expect(startRow()?.getAttribute('data-compose-start-project')).toBe('fern-api');
  expect([...sheet()!.querySelectorAll('[aria-selected="true"]')].map((el) => el.getAttribute('data-compose-session'))).toEqual(['ses_claude']);
  tap(row('ses_codex'));
  await until(() => !shown(), 'the list closed');
  expect(toButton().getAttribute('data-compose-to')).toBe('ses_codex');
  expect(document.querySelector(swarmBits)).toBeNull();
  const body = await send();
  expect(body.to).toMatchObject({ session: 'ses_codex' });
  expect('tags' in body).toBe(false);
});
