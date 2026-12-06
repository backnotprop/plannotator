/**
 * New coordinator (coordinator/CoordinatorNav.tsx, coordinatorCompose.tsx, makeSentCoordinator.ts): the visible way to
 * start a coordinator while the `coordinator` switch is on. The real Sidebar and the real ComposeDialog over a
 * transport stand-in, and the coordinators route behind a fetch stand-in; no Inbox is started.
 *
 * What this catches: anything of it showing while the switch is off; no way in with the switch on and no coordinator;
 * the entry opening an ordinary New message (no chip, a draft kept, To empty); a Send that never makes the thread a
 * coordinator, or makes it through another call than the "…" menu's (`POST /api/inbox/coordinators`); a To whose
 * thread cannot be a coordinator sent anyway; a make refused after the Send leaving the person in the dark; the chip
 * turned off still making one; the sidebar with a coordinator changing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ComposeRequest } from '../compose/ComposeDialog';
import type { ComposerPrefill } from '../compose/openComposer';

const hasDom = typeof document !== 'undefined';
if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');
const { OPEN_COMPOSER_EVENT, composeRequestOf } = await import('../compose/openComposer');
const { readRoute } = await import('../app/route');
const { setCoordinatorsForTest, resetCoordinatorsForTest, useCoordinators } = await import('./coordinatorStore');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');

const PROJECT = { id: 'prj_harbor', name: 'harbor', root: '/Users/me/work/harbor', exists: true };
const NOT_A_CHAT = 'Only a thread you started with an agent the Inbox launched can be one.';
const coordinator = (n: number, thread = `msg_chat${n}`): InboxCoordinator => ({ id: `coo_01KBZ0000000000000000000A${n}`, thread_id: thread, name: `Charlie Dunn ${n}`, created_at: new Date().toISOString(), managed: [] });

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
/** What reached the coordinators route, and how it answers a make. */
let makes: Record<string, unknown>[] = [];
let makeAnswer: () => Response;
let starts: unknown[] = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  if (!hasDom) return;
  realFetch = globalThis.fetch;
  makes = [];
  starts = [];
  window.location.hash = '';
  window.localStorage.clear();
  makeAnswer = () => json({ ok: true, coordinator: coordinator(9, 'thr_1') });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:4000');
    if (url.pathname === '/api/inbox/coordinators' && init?.method === 'POST') {
      makes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return makeAnswer();
    }
    return json({ error: 'not here' }, 404);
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

async function compose(request: ComposeRequest) {
  mount(
    <>
      <StoreProbe />
      <ComposeDialog
        request={request}
        phone={false}
        current={{ id: PROJECT.id, root: PROJECT.root, name: PROJECT.name }}
        lastSent={null}
        home="/Users/me"
        board
        onSent={() => {}}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={() => {}}
        transport={{
          sessions: async () => ({
            serverSession: 's',
            home: '/Users/me',
            projects: [{ project: { id: PROJECT.id, name: PROJECT.name, root: PROJECT.root }, sessions: [{ session: 'ses_live', host: 'claude-code', started_at: '2026-12-05T14:00:00.000Z', last_seen_at: new Date().toISOString(), busy: false, idle_since: null, last_thread: null }] }],
            launch: { agents: [{ agent: 'claude-code', name: 'Claude Code' }, { agent: 'codex', name: 'Codex' }], projects: [PROJECT], scratch: { root: '/Users/me/scratch' } },
          }),
          startThread: async (input) => {
            starts.push(input.to);
            return { thread_id: 'thr_1', launch: { id: 'lch_1', state: 'starting' } } as unknown as { thread_id: string };
          },
          drafts: false,
          uploads: false,
        }}
      />
    </>,
  );
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
}

function typeWords() {
  const area = inDialog<HTMLTextAreaElement>('textarea')!;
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

test.skipIf(!hasDom)('switch on, no coordinator: New coordinator under Inbox opens New message set up to start one', async () => {
  setCoordinatorsForTest(true, []);
  const side = await sidebar();
  const entry = side.querySelector<HTMLButtonElement>('[data-coordinator-new]');
  expect(entry?.textContent).toBe('New coordinator');
  // In a coordinator's own place: right under Inbox, and no group.
  const navs = [...side.querySelectorAll('.ib-nav')];
  expect(navs.indexOf(entry!)).toBe(navs.indexOf(side.querySelector('[data-inbox-nav]')!) + 1);
  expect(side.querySelector('[data-coordinator-group]')).toBeNull();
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

test.skipIf(!hasDom)('switch on with one coordinator: its entry as today, no New coordinator; two: the group heading carries "+"', async () => {
  setCoordinatorsForTest(true, [coordinator(1)]);
  let side = await sidebar();
  await until(() => side.querySelector('[data-coordinator-nav]') !== null, 'its entry');
  expect(side.querySelector('[data-coordinator-new]')).toBeNull();
  expect(side.querySelector('[data-coordinator-group]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();
  setCoordinatorsForTest(true, [coordinator(1), coordinator(2)]);
  side = await sidebar();
  await until(() => side.querySelector('[data-coordinator-group]') !== null, 'the group');
  const plus = side.querySelector<HTMLButtonElement>('[data-coordinator-group] [data-coordinator-new="group"]');
  expect(plus?.getAttribute('aria-label')).toBe('New coordinator');
  expect(side.querySelectorAll('[data-coordinator-nav]').length).toBe(2);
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
  expect(makes[0]).toMatchObject({ thread_id: 'thr_1' });
  await until(() => readRoute().thread === 'thr_1', 'its chat open');
  await until(() => document.querySelector('[data-probe-live]')?.getAttribute('data-probe-live') === 'thr_1', 'the coordinator in the store');
  expect(toasts).toEqual([]);
});

test.skipIf(!hasDom)('a running session in To is refused in the rules\' words before anything is sent', async () => {
  setCoordinatorsForTest(true, []);
  await compose({ ...composeRequestOf(NEW_COORDINATOR_PREFILL, 'claude-code'), launch: null, session: 'ses_live' });
  await until(() => inDialog('[data-compose-to]')?.textContent?.includes('Claude Code') === true, 'the running session in To');
  typeWords();
  act(() => inDialog('[data-compose-send]')!.click());
  await until(() => (inDialog('dialog [role="alert"], [role="alert"]')?.textContent ?? document.querySelector('dialog[data-compose]')!.textContent ?? '').includes(NOT_A_CHAT), 'the refusal');
  await act(() => new Promise((r) => setTimeout(r, 30)));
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
