/**
 * New message's To across computers, in the real dialog. A computer's To list is the who panel (approval
 * "new-message-launcher-v3", agent menu round 5): with one computer no rail; with two, a "Computer" rail ("Atlas,
 * 2 running"), one computer's "Running sessions" and "New session in <project>" at a time; a running agent on another
 * computer picked from it is To as any agent is (with its computer named), and Send goes through that computer; an
 * asleep computer says since when, its agents unpicked, its starts waiting for it; every running session listed (no
 * "N more running"); five long names all in the rail. A phone keeps chips (approval "inbox-launcher-machine-switch").
 *
 * The failures this catches: a rail drawn for a person with one computer, another computer's agents shown under the
 * wrong rail row, a message to a linked computer's agent sent to this computer, an asleep computer's agent picked as
 * if it were awake, a session or a computer hidden when there are many.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch, InboxComposeProject } from '@plannotator/core/inbox-types';
import type { MachineView } from './api';
import type { ComposeSent } from './compose/ComposeDialog';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { setSelfMachine, resetMachineRoutes } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('./compose/useMachineLaunches') : {}) as typeof import('./compose/useMachineLaunches');

const SELF = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const ATLAS = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const ORBIT = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAX';
const QUILL = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAY';
const FERN = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAZ';

/** Today, so "asleep since" reads as a time alone whatever day the test runs. */
const TODAY = new Date(new Date().setHours(9, 10, 0, 0)).toISOString();
const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: false, state: 'online', since: TODAY, reason: null, version: '0.30.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over }) as MachineView;
const SELF_VIEW = view(SELF, 'Lumen', { self: true, launch: null });

const live = (session: string, host: string, label: string, busy: boolean) => ({ session, host, label, busy, started_at: '2026-11-12T16:00:00.000Z', last_seen_at: '2026-11-12T17:00:00.000Z', idle_since: null, last_thread: null });
const HERE_LAUNCH: InboxComposeLaunch = {
  agents: [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }],
  projects: [{ id: 'prj_lw', name: 'lantern-web', root: '/Users/me/lantern-web', exists: true }],
};
const HERE_LIVE: InboxComposeProject[] = [{ project: { id: 'prj_lw', name: 'lantern-web', root: '/Users/me/lantern-web' }, sessions: [live('ses_colour', 'claude-code', 'Colour tokens', true)] }];
const ATLAS_LAUNCH: InboxComposeLaunch = {
  agents: [{ agent: 'claude-code', name: 'Claude Code' }],
  projects: [
    { id: 'prj_kr', name: 'kiln-render', root: '/Users/atlas/kiln-render', exists: true },
    { id: 'prj_tp', name: 'tidepool', root: '/Users/atlas/tidepool', exists: true },
  ],
};
const ATLAS_LIVE: InboxComposeProject[] = [
  { project: { id: 'prj_kr', name: 'kiln-render', root: '/Users/atlas/kiln-render' }, sessions: [live('ses_certs', 'claude-code', 'Staging certs', true)] },
  { project: { id: 'prj_tp', name: 'tidepool', root: '/Users/atlas/tidepool' }, sessions: [live('ses_queue', 'claude-code', 'Render queue', false)] },
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let requests: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
let machines: MachineView[] = [SELF_VIEW];
let sent: ComposeSent[] = [];
const restore: (() => void)[] = [];

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine(SELF);
  requests = [];
  sent = [];
  machines = [SELF_VIEW];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    requests.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    if (method === 'POST') {
      if (path.endsWith('/messages')) return Response.json({ thread_id: 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT1' });
      return Response.json({});
    }
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: SELF, machines });
    const far = /^\/api\/inbox\/m\/(ibx_\w+)\/sessions/.exec(path);
    if (far) return Response.json({ serverSession: 't', home: '/Users/atlas', projects: far[1] === ATLAS ? ATLAS_LIVE : [], launch: ATLAS_LAUNCH });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: HERE_LIVE, launch: HERE_LAUNCH });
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
  while (restore.length) restore.pop()!();
});

const inDialog = (selector: string) => document.querySelector('dialog[data-compose]')?.querySelector<HTMLElement>(selector) ?? null;
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(`dialog[data-compose] ${selector}`)];
const caps = () => all('[data-compose-panel="who"] .ib-pnl-cap').map((c) => c.textContent);
const sessions = () => all('[data-compose-panel="who"] [data-compose-session]').map((r) => r.getAttribute('data-compose-session'));
const rail = (key: string) => inDialog(`[data-compose-panel="who"] [data-compose-rail="${key}"]`);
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

async function open(phone = false) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{}} phone={phone} current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={(s) => sent.push(s)} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}
const atlasRead = () => requests.some((r) => r.path.startsWith(`/api/inbox/m/${ATLAS}/sessions`));

function write(words: string) {
  const text = inDialog('textarea') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test.skipIf(!hasDom)('one computer: no rail; Running sessions, then New session in the project', async () => {
  await open();
  click(inDialog('button[data-compose-to]'));
  await until(() => inDialog('[data-compose-start]') !== null, 'the start rows');
  expect(inDialog('[data-compose-rail]')).toBeNull();
  expect(caps()).toEqual(['Running sessions', 'New session in lantern-web']);
  expect(all('[data-compose-start] .ib-pnl-title').map((r) => r.textContent)).toEqual(['Claude Code', 'Codex']);
  expect(inDialog('[data-compose-session="ses_colour"] .ib-pnl-sub')!.textContent).toBe('lantern-web · Working');
});

test.skipIf(!hasDom)("two computers: a Computer rail, each row with its running count; Atlas's row shows Atlas's agents and starts only", async () => {
  machines = [SELF_VIEW, view(ATLAS, 'Atlas')];
  await open();
  await until(atlasRead, "Atlas's read");
  click(inDialog('button[data-compose-to]'));
  await until(() => all('[data-compose-rail]').length === 2, 'the rail');
  expect(caps()[0]).toBe('Computer');
  expect(all('[data-compose-rail]').map((b) => b.getAttribute('aria-label'))).toEqual(['Lumen, this computer', 'Atlas, 2 running']);
  expect(rail('here')!.getAttribute('aria-selected')).toBe('true');
  expect(sessions()).toEqual(['ses_colour']);
  click(rail(ATLAS));
  expect(rail(ATLAS)!.getAttribute('aria-selected')).toBe('true');
  expect(sessions()).toEqual(['ses_certs', 'ses_queue']);
  // Codex is this computer's only and Atlas does not say it is missing: no row that would fail.
  expect(all('[data-compose-start]').map((r) => `${r.getAttribute('data-compose-start')} ${r.getAttribute('data-compose-start-machine')} ${r.getAttribute('data-compose-start-project')}`)).toEqual([`claude-code ${ATLAS} kiln-render`]);
  expect(inDialog('[data-compose-start-missing]')).toBeNull();
  // Typing looks across both computers, the rail aside.
  const filter = inDialog('input[role="combobox"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'claude');
    filter.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(inDialog('[data-compose-rail]')).toBeNull();
  expect(sessions()).toEqual(['ses_colour', 'ses_certs', 'ses_queue']);
});

test.skipIf(!hasDom)("picking Atlas's running agent: To reads as for any agent, naming Atlas, and Send goes through Atlas", async () => {
  machines = [SELF_VIEW, view(ATLAS, 'Atlas')];
  await open();
  await until(atlasRead, "Atlas's read");
  click(inDialog('button[data-compose-to]'));
  await until(() => rail(ATLAS) !== null, 'the rail');
  click(rail(ATLAS));
  click(inDialog('[data-compose-session="ses_certs"]'));
  const to = inDialog('button[data-compose-to]')!;
  expect(to.getAttribute('data-compose-to')).toBe('ses_certs');
  expect(to.textContent).toBe('Claude Code· Staging certs · kiln-render · Atlas');
  expect(to.getAttribute('aria-label')).toBe('To: Claude Code, Staging certs, in kiln-render, on Atlas. Change');
  write('Rotate the staging certs.');
  click(inDialog('[data-compose-send]'));
  await until(() => sent.length === 1, 'the send');
  const posts = requests.filter((r) => r.method === 'POST');
  expect(posts.map((r) => r.path)).toEqual([`/api/inbox/m/${ATLAS}/messages`]);
  expect(posts[0]!.body!.to).toEqual({ host: 'claude-code', session: 'ses_certs' });
  expect(sent[0]).toMatchObject({ machine: ATLAS, projectName: 'kiln-render · Atlas' });
});

test.skipIf(!hasDom)("picking Atlas's new-session row: To is a new session in Atlas's project, as the where panel would make it", async () => {
  machines = [SELF_VIEW, view(ATLAS, 'Atlas')];
  await open();
  await until(atlasRead, "Atlas's read");
  click(inDialog('button[data-compose-to]'));
  await until(() => rail(ATLAS) !== null, 'the rail');
  click(rail(ATLAS));
  click(inDialog('[data-compose-start="claude-code"]'));
  expect(inDialog('[data-compose-panel]')).toBeNull();
  expect(inDialog('[data-compose-start-name]')!.getAttribute('placeholder')).toBe('New Claude Code session');
  expect(inDialog('[data-compose-folder]')!.getAttribute('data-compose-folder')).toBe('prj_kr');
  expect(inDialog('[data-compose-folder]')!.getAttribute('data-compose-folder-machine')).toBe(ATLAS);
  // Open again: on Atlas, its row the one current (filled and checked).
  click(inDialog('button[data-compose-to]'));
  expect(rail(ATLAS)!.getAttribute('aria-selected')).toBe('true');
  expect(inDialog('[data-compose-start="claude-code"] .ib-cp-check svg')).not.toBeNull();
  expect(all('[data-compose-panel="who"] [data-current]')).toHaveLength(1);
});

test.skipIf(!hasDom)('an asleep computer: since when and no count, its agents shown but not picked, its starts wait for it', async () => {
  machines = [SELF_VIEW, view(ATLAS, 'Atlas')];
  await open();
  await until(atlasRead, "Atlas's read");
  machines = [SELF_VIEW, view(ATLAS, 'Atlas', { state: 'offline' })];
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 30));
  });
  click(inDialog('button[data-compose-to]'));
  await until(() => /asleep/.test(rail(ATLAS)?.getAttribute('aria-label') ?? ''), 'the asleep rail row');
  expect(rail(ATLAS)!.getAttribute('aria-label')).toMatch(/^Atlas, asleep since \d{1,2}:\d{2} [AP]M$/);
  click(rail(ATLAS));
  const agent = inDialog('[data-compose-session="ses_certs"]')!;
  expect(agent.getAttribute('aria-disabled')).toBe('true');
  expect(agent.querySelector('.ib-pnl-sub')!.textContent).toBe('kiln-render · asleep');
  click(agent);
  expect(inDialog('button[data-compose-to]')!.getAttribute('data-compose-to')).toBe('choose');
  expect(inDialog('[data-compose-start="claude-code"]')!.textContent).toContain("starts when it's back");
});

test.skipIf(!hasDom)('many running: every one listed, newest first, with no "N more running"', async () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ ...live(`ses_m${i}`, 'claude-code', `Task ${i + 1}`, false), started_at: `2026-11-12T1${i}:30:00.000Z` }));
  ATLAS_LIVE.push({ project: { id: 'prj_tp', name: 'tidepool', root: '/Users/atlas/tidepool' }, sessions: many });
  restore.push(() => void ATLAS_LIVE.pop());
  machines = [SELF_VIEW, view(ATLAS, 'Atlas')];
  await open();
  await until(atlasRead, "Atlas's read");
  click(inDialog('button[data-compose-to]'));
  await until(() => rail(ATLAS) !== null, 'the rail');
  expect(rail(ATLAS)!.getAttribute('aria-label')).toBe('Atlas, 8 running');
  click(rail(ATLAS));
  // ses_certs and ses_queue started at 16:00, the six at 10:30 to 15:30.
  expect(sessions()).toEqual(['ses_certs', 'ses_queue', 'ses_m5', 'ses_m4', 'ses_m3', 'ses_m2', 'ses_m1', 'ses_m0']);
  expect(inDialog('[data-compose-more-running]')).toBeNull();
  expect(caps()).toEqual(['Computer', 'Running sessions', 'New session in kiln-render']);
});

test.skipIf(!hasDom)('five computers with long names: the rail lists every one, whole, and a pick there shows its column', async () => {
  machines = [view(SELF, 'Studio (work)', { self: true, launch: null }), view(ATLAS, 'Laptop in the upstairs office'), view(ORBIT, 'render-box-basement'), view(QUILL, 'ci-runner-west-2-large'), view(FERN, 'Old laptop in the hall')];
  await open();
  await until(() => requests.some((r) => r.path.startsWith(`/api/inbox/m/${FERN}/sessions`)), "Fern's read");
  click(inDialog('button[data-compose-to]'));
  await until(() => all('[data-compose-rail]').length === 5, 'the rail');
  expect(all('[data-compose-rail] .ib-pnl-title').map((b) => b.textContent)).toEqual(['Studio (work)', 'Laptop in the upstairs office', 'render-box-basement', 'ci-runner-west-2-large', 'Old laptop in the hall']);
  click(rail(FERN));
  expect(rail(FERN)!.getAttribute('aria-selected')).toBe('true');
  expect(rail(FERN)!.getAttribute('aria-label')).toBe('Old laptop in the hall, Nothing running');
  // Nothing running there: one column of its new-session rows.
  expect(caps()).toEqual(['Computer', 'Nothing running']);
  expect(all('[data-compose-start]').map((r) => `${r.getAttribute('data-compose-start-machine')} ${r.querySelector('.ib-pnl-title')!.textContent}`)).toEqual([`${FERN} New Claude Code session`]);
});

test.skipIf(!hasDom)('a phone: the machines are chips over the list, a tap shows that machine; one machine has none', async () => {
  machines = [SELF_VIEW, view(ATLAS, 'Atlas')];
  await open(true);
  await until(atlasRead, "Atlas's read");
  click(inDialog('[data-compose-to]'));
  await until(() => document.querySelector('[data-compose-to-sheet] .ib-cp-mchips') !== null, 'the chips');
  const chips = [...document.querySelectorAll<HTMLElement>('[data-compose-to-sheet] [data-compose-switch]')];
  expect(chips.map((c) => c.textContent)).toEqual(['Lumen1', 'Atlas2']);
  click(chips[1]!);
  expect([...document.querySelectorAll('[data-compose-to-sheet] [data-compose-session]')].map((r) => r.getAttribute('data-compose-session'))).toEqual(['ses_certs', 'ses_queue']);
  // The foot's agents are Atlas's, in Atlas's project.
  expect(document.querySelector('[data-compose-to-foot] .ib-sheet-cap')!.textContent).toBe('New session in kiln-render');
  expect([...document.querySelectorAll('[data-compose-to-foot] [data-compose-start]')].map((b) => `${b.getAttribute('data-compose-start')} ${b.getAttribute('data-compose-start-machine')}`)).toEqual([`claude-code ${ATLAS}`]);
  act(() => root?.unmount());
  host?.remove();
  machines = [SELF_VIEW];
  resetMachineLaunchesForTests();
  await open(true);
  click(inDialog('[data-compose-to]'));
  await until(() => document.querySelector('[data-compose-to-sheet] [data-compose-start]') !== null, 'the start rows');
  expect(document.querySelector('[data-compose-to-sheet] .ib-cp-mchips')).toBeNull();
});
