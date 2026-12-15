/**
 * New coordinator (coordinator/CoordinatorNav.tsx, coordinatorCompose.tsx, makeSentCoordinator.ts): the visible way to
 * start a coordinator while the `coordinator` switch is on. The real Sidebar and the real ComposeDialog over a
 * transport stand-in, and the coordinators route behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: anything of it showing while the switch is off; no way in with the switch on and no coordinator;
 * the entry opening an ordinary New message (no chip, a draft kept, To empty); a Send that never makes the thread a
 * coordinator, or makes it through another call than the "…" menu's (`POST /api/inbox/coordinators`); a To whose
 * thread cannot be a coordinator sent anyway; a make refused or failed after the Send leaving the person in the dark;
 * the chip turned off still making one, or not giving back a plain New message (its Board chip, its title); typed
 * words lost on Escape, the chip on or off; "Send to that thread" offered with the chip on (it would reply into an old
 * thread and make nothing); To defaulting to a linked machine's project, which a coordinator cannot start in; the
 * "Coordinators" heading taking the sticky section heading's row; no way to start a second coordinator.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ComposeRequest } from '../compose/ComposeDialog';
import type { ComposerPrefill } from '../compose/openComposer';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');
const { OPEN_COMPOSER_EVENT, composeRequestOf } = await import('../compose/openComposer');
const { readRoute } = await import('../app/route');
const { setCoordinatorsForTest, resetCoordinatorsForTest, useCoordinators } = await import('./coordinatorStore');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { resetMachineRoutes, setSelfMachine } = await import('../inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('../compose/useMachineLaunches') : {}) as typeof import('../compose/useMachineLaunches');

const PROJECT = { id: 'prj_harbor', name: 'harbor', root: '/Users/me/work/harbor', exists: true };
const NOT_A_CHAT = 'Only a thread with an agent in it can be one.';
const coordinator = (n: number, thread = `msg_chat${n}`): InboxCoordinator => ({ id: `coo_01KBZ0000000000000000000A${n}`, thread_id: thread, name: `Charlie Dunn ${n}`, created_at: new Date().toISOString(), managed: [] });

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
/** What reached the coordinators route, and how it answers a make. */
let makes: Record<string, unknown>[] = [];
let makeAnswer: () => Response;
let starts: unknown[] = [];
/** The drafts compose kept (`POST /api/inbox/drafts/:id`), the newest body by id. */
let kept = new Map<string, string>();
/** The whole save each kept draft was sent with, by id. */
let keptAs = new Map<string, Record<string, unknown>>();
/** More of the Inbox's routes, for compose over the real api (no transport): answered first, null to fall through. */
let routes: (url: URL, init?: RequestInit) => Response | null = () => null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  makes = [];
  starts = [];
  kept = new Map();
  keptAs = new Map();
  routes = () => null;
  window.location.hash = '';
  window.localStorage.clear();
  makeAnswer = () => json({ ok: true, coordinator: coordinator(9, 'thr_1') });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (url.pathname === '/api/inbox/coordinators' && init?.method === 'POST') {
      makes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return makeAnswer();
    }
    const draft = /^\/api\/inbox\/drafts\/([^/]+)$/.exec(url.pathname);
    if (draft && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { body: string };
      kept.set(draft[1]!, body.body);
      keptAs.set(draft[1]!, body);
      const at = new Date().toISOString();
      return json({ draft: { v: 1, id: draft[1], created_at: at, updated_at: at, body: body.body, to: null, project: null, files: [], status: 'none' } });
    }
    return routes(url, init) ?? json({ error: 'not here' }, 404);
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  window.location.hash = '';
  globalThis.fetch = realFetch;
  resetCoordinatorsForTest();
  resetMachineRoutes();
  resetMachineLaunchesForTests();
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

function mount(node: React.ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(node);
  });
}

async function sidebar() {
  const noop = () => {};
  mount(
    <QueryClientProvider client={new QueryClient()}>
      <SidebarProvider>
        <Sidebar page="inbox" projectId={null} openThreadId={null} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
      </SidebarProvider>
    </QueryClientProvider>,
  );
  // The coordinator's entries come from its lazy chunk: let it arrive.
  await act(() => new Promise((r) => setTimeout(r, 60)));
  return host!;
}

/** Keeps the store subscribed while a compose test runs (the window's sidebar does), so a make's answer is published. */
function StoreProbe() {
  const { live } = useCoordinators();
  return <i data-probe-live={live.map((c) => c.thread_id).join(',')} />;
}

const inDialog = <T extends Element = HTMLElement>(selector: string) => document.querySelector('dialog[data-compose]')!.querySelector<T>(selector);

/**
 * Compose as App draws it. `drafts`: kept as the window keeps them (`POST /api/inbox/drafts/:id`); `api`: over the
 * real api (no transport: what the window's own compose does, "Send to that thread" and linked machines included).
 */
async function compose(request: ComposeRequest, options: { drafts?: boolean; api?: boolean; current?: { id: string; root: string; name: string }; onClose?: () => void } = {}) {
  const current = options.current ?? { id: PROJECT.id, root: PROJECT.root, name: PROJECT.name };
  mount(
    <>
      <StoreProbe />
      <ComposeDialog
        request={request}
        phone={false}
        current={current}
        lastSent={null}
        home="/Users/me"
        board
        onSent={() => {}}
        {...(options.api ? { onJoined: () => {} } : {})}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={options.onClose ?? (() => {})}
        transport={options.api ? undefined : {
          sessions: async () => ({
            serverSession: 's',
            home: '/Users/me',
            projects: [{ project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, sessions: [{ session: 'ses_live', host: 'claude-code', started_at: '2026-12-05T14:00:00.000Z', last_seen_at: new Date().toISOString(), busy: false, idle_since: null, last_thread: null }] }],
            launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }], projects: [PROJECT], scratch: { root: '/Users/me/scratch' } },
          }),
          startThread: async (input) => {
            starts.push(input.to);
            welcomeInputs.push(input.coordinator?.welcome);
            return { thread_id: 'thr_1', launch: { id: 'lch_1', state: 'starting' } } as unknown as { thread_id: string };
          },
          drafts: options.drafts ?? false,
          uploads: false,
        }}
      />
    </>,
  );
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}

const welcomeInputs: unknown[] = [];

function typeWords() {
  const area = inDialog<HTMLTextAreaElement>('[data-compose-text] textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Look after the harbor release.');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** What the sidebar's New coordinator asks for, as App would open it (`useComposerOpener`). */
const NEW_COORDINATOR_PREFILL: ComposerPrefill = { body: '', to: 'new', coordinator: true };

test.skipIf(!hasDom)('switch off: no New coordinator anywhere in the sidebar', async () => {
  setCoordinatorsForTest(false, []);
  const side = await sidebar();
  expect(side.querySelector('[data-coordinator-new]')).toBeNull();
  expect(side.textContent).not.toContain('New coordinator');
});

test.skipIf(!hasDom)('switch on, no coordinator: New coordinator in its section opens New message set up to start one', async () => {
  setCoordinatorsForTest(true, []);
  const side = await sidebar();
  const entry = side.querySelector<HTMLButtonElement>('[data-coordinator-new]');
  expect(entry?.textContent).toBe('New coordinator');
  expect(entry?.closest('[data-coordinator-group]')).not.toBeNull();
  expect(side.querySelectorAll('[data-coordinator-new]')).toHaveLength(1);
  const asked: ComposerPrefill[] = [];
  const listen = (event: Event) => void asked.push((event as CustomEvent<ComposerPrefill>).detail);
  window.addEventListener(OPEN_COMPOSER_EVENT, listen);
  act(() => entry!.click());
  window.removeEventListener(OPEN_COMPOSER_EVENT, listen);
  expect(asked).toEqual([NEW_COORDINATOR_PREFILL]);
  // App opens it as a new session of the agent started last, marked as a coordinator.
  const request = composeRequestOf(asked[0]!, 'claude-code');
  expect(request.launch).toEqual({ agent: 'claude-code' });
  expect(request.coordinator).toBe(true);
});

/** The sidebar's "+" opens what the sidebar's New coordinator opens. */
function opensNewCoordinator(plus: HTMLButtonElement) {
  const asked: ComposerPrefill[] = [];
  const listen = (event: Event) => void asked.push((event as CustomEvent<ComposerPrefill>).detail);
  window.addEventListener(OPEN_COMPOSER_EVENT, listen);
  act(() => plus.click());
  window.removeEventListener(OPEN_COMPOSER_EVENT, listen);
  expect(asked).toEqual([NEW_COORDINATOR_PREFILL]);
}

test.skipIf(!hasDom)('one or more coordinators: the same heading starts another even when folded', async () => {
  setCoordinatorsForTest(true, [coordinator(1)]);
  const side = await sidebar();
  await until(() => side.querySelector('[data-coordinator-nav]') !== null, 'its entry');
  const heading = side.querySelector<HTMLButtonElement>('[data-sidebar-section="coordinators"]')!;
  const plus = side.querySelector<HTMLButtonElement>('[data-coordinator-new="group"]')!;
  expect(plus.getAttribute('aria-label')).toBe('New coordinator');
  opensNewCoordinator(plus);
  act(() => heading.click());
  expect(heading.getAttribute('aria-expanded')).toBe('false');
  expect(side.querySelector('[data-coordinator-nav]')).toBeNull();
  opensNewCoordinator(plus);
  act(() => setCoordinatorsForTest(true, [coordinator(1), coordinator(2)]));
  act(() => heading.click());
  await until(() => side.querySelectorAll('[data-coordinator-nav]').length === 2, 'both entries');
  expect(heading.getAttribute('aria-expanded')).toBe('true');
  expect(side.querySelectorAll('[data-coordinator-new]')).toHaveLength(1);
  expect(side.querySelector('[data-coordinator-new]')).toBe(plus);
});

test.skipIf(!hasDom)('the composer in coordinator mode: the Coordinator chip pressed in the Board chip\'s place, To a new session', async () => {
  setCoordinatorsForTest(true, []);
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'));
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  expect(inDialog('[data-compose-coordinator]')?.getAttribute('aria-pressed')).toBe('true');
  expect(inDialog('[data-compose-board]')).toBeNull();
  expect(inDialog('h2')?.textContent).toBe('New coordinator');
});

test.skipIf(!hasDom)("Send: the thread starts, is made a coordinator through the menu's own call, and its chat opens", async () => {
  setCoordinatorsForTest(true, []);
  const toasts: string[] = [];
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code', (t) => toasts.push(t.lead)));
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => makes.length === 1, 'the make');
  expect(starts).toEqual([{ launch: { agent: 'claude-code', project_id: PROJECT.id } }]);
  expect(welcomeInputs.at(-1)).toEqual({});
  expect(makes[0]).toMatchObject({ thread_id: 'thr_1' });
  await until(() => readRoute().thread === 'thr_1', 'its chat open');
  await until(() => document.querySelector('[data-probe-live]')?.getAttribute('data-probe-live') === 'thr_1', 'the coordinator in the store');
  expect(toasts).toEqual([]);
});

test.skipIf(!hasDom)('the project menu ticks several and stays open; the Send carries the others and the make says which it looks after', async () => {
  setCoordinatorsForTest(true, []);
  const ledger = { ...PROJECT, id: 'prj_ledger', name: 'ledger', root: '/Users/me/code/ledger' };
  routes = (url) => {
    if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/me', projects: [], launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [PROJECT, ledger] } });
    return null;
  };
  let sentTo: unknown = null;
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input), 'http://127.0.0.1:4000').pathname === '/api/inbox/messages') {
      sentTo = (JSON.parse(String(init!.body)) as { to: unknown }).to;
      return json({ thread_id: 'thr_1', launch: { id: 'lch_1', state: 'starting' } });
    }
    return answer(input, init);
  }) as typeof fetch;
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { api: true });
  await until(() => inDialog('[data-compose-folder]') !== null, 'where it starts');
  act(() => inDialog('[data-compose-folder]')!.click());
  const row = (id: string) => inDialog(`[data-compose-folder-option="${id}"]`)!;
  const all = () => inDialog('[data-compose-folder-all]')!;
  expect(all().getAttribute('aria-selected')).toBe('true');
  expect(row(PROJECT.id).textContent).toContain('Sits here');
  expect(row('prj_ledger').getAttribute('aria-selected')).toBe('false');
  act(() => row('prj_ledger').click());
  expect(row('prj_ledger').getAttribute('aria-selected')).toBe('true');
  expect(inDialog('[data-compose-folder]')!.textContent).toBe(`${PROJECT.name}, ledger`);
  act(() => all().click());
  expect(all().getAttribute('aria-selected')).toBe('false');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => makes.length === 1, 'the make');
  expect(sentTo).toEqual({ launch: { agent: 'claude-code', project_id: PROJECT.id, also: [{ project_id: 'prj_ledger' }] } });
  expect(makes[0]).toMatchObject({ thread_id: 'thr_1', looks_after: 'ticked' });
});

test.skipIf(!hasDom)('a session already running in To: the thread goes to it and is made a coordinator, its chat opens', async () => {
  setCoordinatorsForTest(true, []);
  await compose({ ...composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), launch: null, session: 'ses_live' });
  await until(() => inDialog('[data-compose-to]')?.textContent?.includes('Claude Code') === true, 'the running session in To');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => makes.length === 1, 'the make');
  expect(starts).toEqual([{ host: 'claude-code', session: 'ses_live' }]);
  expect(makes[0]).toMatchObject({ thread_id: 'thr_1' });
  expect(document.querySelector('dialog[data-compose] [role="alert"]')).toBeNull();
  await until(() => readRoute().thread === 'thr_1', 'its chat open');
});

test.skipIf(!hasDom)("a session already running in To that is a live coordinator's agent: nothing is sent or made, in the rules' words", async () => {
  setCoordinatorsForTest(true, [{ ...coordinator(1), chat_agent: { session: 'ses_live', host: 'claude-code' } }]);
  await compose({ ...composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), launch: null, session: 'ses_live' });
  await until(() => inDialog('[data-compose-to]')?.textContent?.includes('Claude Code') === true, 'the running session in To');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => document.querySelector('dialog[data-compose] [role="alert"]') !== null, 'the refusal');
  expect(document.querySelector('dialog[data-compose] [role="alert"]')?.textContent).toContain('Another coordinator holds that thread.');
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
  expect(starts).toEqual([]);
  expect(makes).toEqual([]);
});

test.skipIf(!hasDom)('a make refused after the Send: the thread stays and opens, and the toast says why', async () => {
  setCoordinatorsForTest(true, []);
  makeAnswer = () => json({ ok: false, code: 'not_a_chat', error: NOT_A_CHAT }, 409);
  const toasts: string[] = [];
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code', (t) => toasts.push(t.lead)));
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => toasts.length === 1, 'the toast');
  expect(toasts).toEqual([NOT_A_CHAT]);
  expect(starts.length).toBe(1);
  expect(readRoute().thread).toBe('thr_1');
  expect(document.querySelector('[data-probe-live]')?.getAttribute('data-probe-live')).toBe('');
});

test.skipIf(!hasDom)('a make that never reached the Inbox, or a garbled answer: the thread opens and the toast has plain words', async () => {
  setCoordinatorsForTest(true, []);
  const toasts: string[] = [];
  const sendOnce = async () => {
    await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code', (t) => toasts.push(t.lead)));
    await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
    typeWords();
    act(() => inDialog('[data-compose-send]')!.click());
    await until(() => toasts.length > 0, 'the toast');
    await until(() => readRoute().thread === 'thr_1', 'the thread open');
  };
  const warned = console.warn;
  console.warn = () => {};
  try {
    makeAnswer = () => {
      throw new TypeError('Failed to fetch');
    };
    await sendOnce();
    expect(toasts).toEqual(['The Inbox did not answer. Try again in a moment.']);
    act(() => root?.unmount());
    host?.remove();
    window.location.hash = '';
    toasts.length = 0;
    makeAnswer = () => new Response('{"ok": tru', { status: 200, headers: { 'content-type': 'application/json' } });
    await sendOnce();
    expect(toasts).toEqual(['That did not work; try again.']);
  } finally {
    console.warn = warned;
  }
});

test.skipIf(!hasDom)('a person who went elsewhere while the make was out is not pulled back to the chat', async () => {
  setCoordinatorsForTest(true, []);
  let answer: (r: Response) => void = () => {};
  makeAnswer = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'));
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => makes.length === 1, 'the make');
  window.location.hash = '#settings';
  await act(async () => answer(json({ ok: true, coordinator: coordinator(9, 'thr_1') })));
  await until(() => document.querySelector('[data-probe-live]')?.getAttribute('data-probe-live') === 'thr_1', 'the coordinator made');
  await act(() => new Promise((r) => setTimeout(r, 30)));
  expect(readRoute().page).toBe('settings');
  expect(readRoute().thread ?? null).toBeNull();
});

test.skipIf(!hasDom)("made: focus goes to the chat that opened, not left on the page (the sidebar's New coordinator is gone)", async () => {
  setCoordinatorsForTest(true, []);
  let answer: (r: Response) => void = () => {};
  makeAnswer = () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response;
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'));
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => makes.length === 1, 'the make');
  // Send closed compose (App does), and the chat's pane is drawn: its subject is the pane's focus target.
  act(() => root?.unmount());
  const pane = document.createElement('section');
  pane.className = 'ib-pane';
  pane.innerHTML = '<h2 class="ib-subject" tabindex="-1">Look after the harbor release</h2>';
  document.body.appendChild(pane);
  (document.activeElement as HTMLElement | null)?.blur?.();
  await act(async () => answer(json({ ok: true, coordinator: coordinator(9, 'thr_1') })));
  await until(() => readRoute().thread === 'thr_1', 'its chat open');
  await act(() => new Promise((r) => setTimeout(r, 450)));
  expectFocusOn(pane.querySelector('h2'), "the chat's subject");
});

test.skipIf(!hasDom)('Escape with the chip pressed keeps the typed words as a draft, as New message does', async () => {
  setCoordinatorsForTest(true, []);
  let closed = 0;
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { drafts: true, onClose: () => void closed++ });
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  typeWords();
  act(() => void document.querySelector('dialog[data-compose]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await until(() => [...kept.values()].includes('Look after the harbor release.'), 'the words kept');
  expect(closed).toBe(0);
  expect(starts).toEqual([]);
  expect(makes).toEqual([]);
  // The chip is kept with them, so the draft reopens as New coordinator.
  expect([...keptAs.values()].at(-1)?.coordinator).toBe(true);
});

/** A draft kept from New coordinator, its To a folder on this computer. */
const KEPT_DRAFT = {
  v: 1 as const,
  id: 'drf_01KBZ00000000000000000000D',
  created_at: '2026-12-05T15:00:00.000Z',
  updated_at: '2026-12-05T15:00:00.000Z',
  body: 'Look after the harbor release.',
  to: null,
  project: null,
  files: [],
  start: { agent: 'claude-code', machine: null, folder: '~/work/harbor', name: 'harbor' },
  coordinator: true as const,
  status: 'none' as const,
};

test.skipIf(!hasDom)('a kept New coordinator draft reopened with the switch on: the chip pressed, its title, and Send makes the coordinator', async () => {
  setCoordinatorsForTest(true, []);
  await compose({ body: '', draft: KEPT_DRAFT });
  await until(() => inDialog('[data-compose-coordinator]') !== null, 'the chip');
  expect(inDialog('[data-compose-coordinator]')?.getAttribute('aria-pressed')).toBe('true');
  expect(inDialog('h2')?.textContent).toBe('New coordinator');
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => makes.length === 1, 'the make');
  expect(starts.length).toBe(1);
  expect(makes[0]).toMatchObject({ thread_id: 'thr_1' });
});

test.skipIf(!hasDom)('the same draft with the switch off: a plain draft that sends an ordinary thread and keeps the field', async () => {
  setCoordinatorsForTest(false, []);
  await compose({ body: '', draft: KEPT_DRAFT }, { drafts: true });
  await act(() => new Promise((r) => setTimeout(r, 30)));
  expect(inDialog('[data-compose-coordinator]')).toBeNull();
  expect(inDialog('h2')?.textContent).toBe('Draft');
  // A change saved while the switch is off keeps the chip for when it is on again.
  const area = inDialog<HTMLTextAreaElement>('[data-compose-text] textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Look after the harbor release today.');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => void document.querySelector('dialog[data-compose]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await until(() => keptAs.get(KEPT_DRAFT.id)?.body === 'Look after the harbor release today.', 'the change kept');
  expect(keptAs.get(KEPT_DRAFT.id)?.coordinator).toBe(true);
  act(() => root?.unmount());
  host?.remove();
  await compose({ body: '', draft: KEPT_DRAFT });
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => starts.length === 1, 'the send');
  await act(() => new Promise((r) => setTimeout(r, 30)));
  expect(makes).toEqual([]);
});

test.skipIf(!hasDom)('the chip turned off: a plain New message (its title, the Board chip back, Escape keeps the words)', async () => {
  setCoordinatorsForTest(true, []);
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { drafts: true });
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  expect(inDialog('[data-compose-board]')).toBeNull();
  // Ship it is a plain thread's: never offered beside a pressed Coordinator, so it can't ride a coordinator's Send.
  expect(inDialog('[data-compose-ship-it]')).toBeNull();
  act(() => inDialog<HTMLButtonElement>('[data-compose-coordinator]')!.click());
  expect(inDialog('h2')?.textContent).toBe('New message');
  expect(inDialog('[data-compose-board]')).not.toBeNull();
  expect(inDialog('[data-compose-ship-it]')).not.toBeNull();
  // Still there, unpressed: the person can press it again.
  expect(inDialog('[data-compose-coordinator]')?.getAttribute('aria-pressed')).toBe('false');
  typeWords();
  act(() => void document.querySelector('dialog[data-compose]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await until(() => [...kept.values()].includes('Look after the harbor release.'), 'the words kept');
  expect([...keptAs.values()].at(-1)?.coordinator).toBeUndefined();
});

test.skipIf(!hasDom)('Ship it ticked, then Coordinator pressed: the kept draft carries no hidden Ship it', async () => {
  setCoordinatorsForTest(true, []);
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { drafts: true });
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  act(() => inDialog<HTMLButtonElement>('[data-compose-coordinator]')!.click());
  act(() => inDialog<HTMLButtonElement>('[data-compose-ship-it]')!.click());
  act(() => inDialog<HTMLButtonElement>('[data-compose-coordinator]')!.click());
  expect(inDialog('[data-compose-ship-it]')).toBeNull();
  typeWords();
  act(() => void document.querySelector('dialog[data-compose]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  await until(() => [...kept.values()].includes('Look after the harbor release.'), 'the words kept');
  expect([...keptAs.values()].at(-1)?.coordinator).toBeDefined();
  expect([...keptAs.values()].at(-1)?.ship_it).toBeUndefined();
});

/** The open thread already named "launch notes" in harbor. */
const TAKEN_ROOT = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
function takenThread() {
  const base = { project_id: PROJECT.id, thread_id: TAKEN_ROOT, subject_question: null, resolved_at: null };
  const first = { ...base, id: TAKEN_ROOT, reply_to: null, author: { kind: 'person' }, subject: 'Launch notes', body: 'Start the launch notes.', created_at: '2026-12-05T15:04:00.000Z', idempotency_key: 'c1', to: { host: 'codex', session: 'ses_codex' }, started_by_person: true, thread_name: 'Launch notes' };
  return { thread_id: TAKEN_ROOT, project: { ...PROJECT, key: 'harbor-abcdef', created_at: '2026-12-01T10:00:00.000Z' }, subject: 'Launch notes', thread_name: 'Launch notes', resolved_at: null, messages: [first] };
}
const LAUNCH = { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [PROJECT], scratch: { root: '/Users/me/scratch' } };

test.skipIf(!hasDom)('a taken name with the chip pressed: no "Send to that thread" (it would reply into an old thread and make nothing)', async () => {
  setCoordinatorsForTest(true, []);
  routes = (url, init) => {
    if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/me', projects: [], launch: LAUNCH });
    if (url.pathname === '/api/inbox/messages' && init?.method === 'POST') return json({ code: 'thread_name_taken', error: 'Another open thread in this project is already named that.', field: 'thread_name', thread_id: TAKEN_ROOT }, 409);
    if (url.pathname.startsWith(`/api/inbox/threads/${TAKEN_ROOT}`)) return json({ serverSession: 's', cursor: 1, thread: takenThread() });
    return json({});
  };
  const refusedName = async (pressed: boolean) => {
    await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { api: true });
    await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
    if (!pressed) act(() => inDialog<HTMLButtonElement>('[data-compose-coordinator]')!.click());
    typeWords();
    const name = inDialog<HTMLInputElement>('input[aria-label="Thread name"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'launch notes');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => inDialog('[data-compose-send]')!.click());
    await until(() => inDialog('[data-compose-thread-name-error]') !== null, 'the taken name said');
    await act(() => new Promise((r) => setTimeout(r, 60)));
  };
  // The chip off (a plain New message): the offer is there, so the setup reaches it.
  await refusedName(false);
  await until(() => inDialog('[data-compose-thread-name-join]') !== null, 'the offer for a plain New message');
  act(() => root?.unmount());
  host?.remove();
  // Pressed: the name is said, and the person renames; nothing offers to reply into the old thread.
  await refusedName(true);
  expect(inDialog('[data-compose-thread-name-join]')).toBeNull();
  expect(makes).toEqual([]);
});

test.skipIf(!hasDom)("To starts on this computer while the chip is pressed, though a linked machine's project is the one shown", async () => {
  setCoordinatorsForTest(true, []);
  const SELF = `ibx_01K${'0'.repeat(22)}S`;
  const MAC = `ibx_01K${'0'.repeat(22)}M`;
  const view = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, self: id === SELF, state: 'online', since: '2026-12-05T08:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over });
  const FERN = { id: 'prj_fern', name: 'fern-api', root: '/Users/me/code/fern-api', exists: true };
  setSelfMachine(SELF);
  routes = (url) => {
    if (url.pathname.startsWith('/api/inbox/machines')) return json({ self: SELF, machines: [view(SELF, 'Studio', { launch: null }), view(MAC, 'MacBook')] });
    if (url.pathname.startsWith(`/api/inbox/m/${MAC}/sessions`)) return json({ serverSession: 'm', home: '/Users/me', projects: [], launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [FERN] } });
    // This computer can launch but has no project of its own yet: its default waits for the linked machine's read.
    if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/me', projects: [], launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [] } });
    return json({});
  };
  /** The folder a new session starts in (To's folder chip, with its machine when it is a linked one's), once the reads are in. */
  const folder = () => inDialog('[data-compose-folder]')?.textContent ?? '';
  const open = async (request: ComposeRequest) => {
    await compose(request, { api: true, current: { id: FERN.id, root: FERN.root, name: FERN.name } });
    await act(() => new Promise((r) => setTimeout(r, 250)));
  };
  // A plain new session: the project shown, the linked machine's.
  await open(composeRequestOf({ body: '', to: 'new' }, 'claude-code'));
  expect(folder()).toContain('fern-api');
  act(() => root?.unmount());
  host?.remove();
  // New coordinator: never a linked machine's project the person did not choose (its Send would be refused); To waits for them.
  await open(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'));
  expect(inDialog('[data-compose-coordinator]')?.getAttribute('aria-pressed')).toBe('true');
  expect(folder()).not.toContain('fern-api');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => document.querySelector('dialog[data-compose]')!.textContent!.includes('Nothing sent: choose a live agent first.'), 'Send asking for an agent');
  expect(makes).toEqual([]);
  // The chip turned off: To starts as a plain New message's would, in the project shown.
  act(() => inDialog<HTMLButtonElement>('[data-compose-coordinator]')!.click());
  await until(() => folder().includes('fern-api'), "To filled as New message's");
});

test.skipIf(!hasDom)('To starts in a project on this computer while the chip is pressed, the one shown when it is here', async () => {
  setCoordinatorsForTest(true, []);
  const QUILL = { id: 'prj_quill', name: 'quill-docs', root: '/Users/me/code/quill-docs', exists: true };
  // quill-docs is not this computer's first project: To shows it only because it is the project shown.
  routes = (url) => (url.pathname === '/api/inbox/sessions' ? json({ serverSession: 's', home: '/Users/me', projects: [], launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [PROJECT, QUILL] } }) : json({}));
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { api: true, current: { id: QUILL.id, root: QUILL.root, name: QUILL.name } });
  expect(inDialog('[data-compose-coordinator]')?.getAttribute('aria-pressed')).toBe('true');
  await until(() => (inDialog('[data-compose-folder]')?.textContent ?? '').includes('quill-docs'), 'the project shown in To');
  expect(inDialog('[data-compose-folder]')?.textContent).not.toContain('harbor');
});

test.skipIf(!hasDom)('the chip turned off: an ordinary New message, nothing made', async () => {
  setCoordinatorsForTest(true, []);
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'));
  await until(() => inDialog('input[data-compose-start-name]') !== null, 'a new session in To');
  act(() => inDialog<HTMLButtonElement>('[data-compose-coordinator]')!.click());
  expect(inDialog('[data-compose-coordinator]')?.getAttribute('aria-pressed')).toBe('false');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => starts.length === 1, 'the send');
  await act(() => new Promise((r) => setTimeout(r, 30)));
  expect(makes).toEqual([]);
});

for (const canStart of [false, true]) {
  test.skipIf(!hasDom)(`welcome with no workers: ${canStart ? 'a startable coordinator can take the goal' : 'explain how to enable Send and keep the goal as a draft'}`, async () => {
    setCoordinatorsForTest(true, []);
    routes = (url) => {
      if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', projects: [], launch: canStart ? LAUNCH : undefined });
      if (url.pathname === '/api/inbox/coordinators/projects') return json({ computers: [{ name: 'Studio', self: true, projects: [], workers: [] }] });
      return json({});
    };
    await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { api: true });
    await until(() => !!inDialog('.ib-wc [data-connect-prompt]') && !!inDialog(canStart ? '[data-compose-to="start"]' : '[data-compose-to="none"]'), 'empty worker list and To');
    typeWords();
    const card = inDialog('.ib-wc')!;
    expect(/start an agent/i.test(card.textContent!)).toBe(!canStart);
    expect(inDialog('[data-compose-send]')!.getAttribute('aria-disabled')).toBe(canStart ? null : 'true');
    if (!canStart) {
      expect(card.textContent).not.toMatch(/still send/i);
      act(() => inDialog('[data-compose-save]')!.click());
      await until(() => keptAs.size === 1, 'saved goal');
      expect([...keptAs.values()][0]).toMatchObject({ coordinator: true, body: 'Look after the harbor release.' });
      expect(makes).toHaveLength(0);
    }
  });
}

test.skipIf(!hasDom)('welcome: Begin keeps choices without a launch, then Send carries them with the first goal', async () => {
  setCoordinatorsForTest(true, []);
  await compose(composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), { drafts: true });
  await until(() => !!inDialog('.ib-wc-instructions textarea'), 'welcome');
  const area = inDialog<HTMLTextAreaElement>('.ib-wc-instructions textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Use German in chat.');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => inDialog('.ib-wc-begin')!.click());
  await until(() => !![...keptAs.values()].at(-1)?.coordinator_welcome, 'setup kept before a goal');
  expect([...keptAs.values()].at(-1)?.coordinator_welcome).toEqual({ instructions: 'Use German in chat.', folded: true });
  expect(starts).toHaveLength(0);
  expect(makes).toHaveLength(0);
  act(() => inDialog('.ib-co-fold')!.click());
  expect(inDialog<HTMLTextAreaElement>('.ib-wc-instructions textarea')!.value).toBe('Use German in chat.');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => starts.length === 1, 'first send');
  expect(welcomeInputs.at(-1)).toEqual({ instructions: 'Use German in chat.' });
});
