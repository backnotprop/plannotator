/**
 * A coordinator whose own session is not running while urgent news waits that the Inbox could not wake it for
 * (`not_running` on the record's read; CoordinatorNotRunning.tsx, the sidebar entry in CoordinatorParts.tsx), no
 * server: the record set as a read would leave it. What this catches: the person not told where they look (the sidebar
 * entry and the top of its chat), the count of threads that need it missing, no way to start it again right there (or
 * a button offered that cannot work), the action or the cause said twice (the run line under the chat owns a failed
 * start and a CLI gone), and the warning staying after a Restart the server answered.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { CoordinatorNotRunning } from '../../shared/inbox/coordinator-wake';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  const query = (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}
const store = (hasDom ? await import('./coordinatorStore') : {}) as typeof import('./coordinatorStore');
const NOW = Date.now();

let root: Root | null = null;
const realFetch = globalThis.fetch;
/** The window's requests: the record's read answers 404 (set by hand); a Restart answers the coordinator running. */
let posts: string[] = [];
beforeEach(() => {
  if (!hasDom) return;
  posts = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/restart')) {
      posts.push(url);
      const id = url.split('/').at(-2)!;
      return Response.json({ ok: true, coordinator: coordinator({ id }) });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  window.location.hash = '';
  globalThis.fetch = realFetch;
  store.resetCoordinatorsForTest();
});

async function render(node: ReactNode): Promise<HTMLElement> {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
  return host;
}
const until = async (host: HTMLElement, selector: string) => {
  for (let i = 0; i < 40 && !host.querySelector(selector); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
};

const ID = 'coo_01KBZ0000000000000000000N1';
const coordinator = (over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({ id: ID, thread_id: 'msg_chat_n1', name: 'Release week', created_at: new Date(NOW - 86_400_000).toISOString(), managed: [], ...over });
const down = (over: Partial<CoordinatorNotRunning> = {}): CoordinatorNotRunning => ({ why: 'stopped_by_you', threads: 2, reminders: 0, cause: null, agent: 'claude-code', ...over });
const chatThread = (c: InboxCoordinator) =>
  ({ thread_id: c.thread_id, thread_name: 'Release week', subject: 'Keep the release week moving', messages: [{ id: c.thread_id, author: { kind: 'user' }, launch: { agent: 'claude-code' } }] }) as unknown as InboxThread;

test.skipIf(!hasDom)('the sidebar entry shows the warning icon ("Not running" its name) before its count, and only while it is not running', async () => {
  const { CoordinatorNavEntries } = await import('./CoordinatorParts');
  const { COORDINATOR_NOT_RUNNING_NAV } = await import('./notRunningWords');
  const { putList } = await import('../data/queries/list');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const client = new QueryClient();
  putList(client, { sections: [{ id: 'quiet', threads: [{ thread_id: 'msg_chat_n1', thread_name: 'Release week', subject: null, section: 'quiet', project: { id: 'prj_harbor', name: 'harbor' }, questions: { open: 0 } }] }] } as unknown as import('../api').ListModel);
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const draw = (c: InboxCoordinator) => act(async () => root!.render(<QueryClientProvider client={client}><CoordinatorNavEntries live={[c]} current={null} wrap={(fn) => fn} /></QueryClientProvider>));
  await draw(coordinator({ not_running: down() }));
  await until(host, '[data-coordinator-nav]');
  const status = host.querySelector('[data-co-nav-not-running]');
  expect(status?.getAttribute('aria-label')).toBe(COORDINATOR_NOT_RUNNING_NAV);
  expect(status?.querySelector('svg')).not.toBeNull();
  // No native title (its words are the Tip's), and no words beside the name to cut it further.
  expect(host.querySelector('[title]')).toBeNull();
  expect(host.querySelector('[data-coordinator-nav]')?.textContent).toBe('Release week');
  await draw(coordinator());
  expect(host.querySelector('[data-co-nav-not-running]')).toBeNull();
});

test.skipIf(!hasDom)('the warning icon\'s Tip opens above it, as the sidebar\'s other Tips, never over the count to its right', async () => {
  const { CoordinatorNavEntries } = await import('./CoordinatorParts');
  const { COORDINATOR_NOT_RUNNING_NAV } = await import('./notRunningWords');
  const { putList } = await import('../data/queries/list');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const client = new QueryClient();
  putList(client, { sections: [{ id: 'quiet', threads: [{ thread_id: 'msg_chat_n1', thread_name: 'Release week', subject: null, section: 'quiet', project: { id: 'prj_harbor', name: 'harbor' }, questions: { open: 0 } }] }] } as unknown as import('../api').ListModel);
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client}><CoordinatorNavEntries live={[coordinator({ not_running: down() })]} current={null} wrap={(fn) => fn} /></QueryClientProvider>));
  await until(host, '[data-co-nav-not-running]');
  const icon = host.querySelector<HTMLElement>('[data-co-nav-not-running]')!;
  await act(async () => {
    for (const type of ['pointerenter', 'pointerover', 'pointermove']) icon.dispatchEvent(new PointerEvent(type, { bubbles: type !== 'pointerenter', pointerType: 'mouse' }));
    for (const type of ['mouseenter', 'mouseover', 'mousemove']) icon.dispatchEvent(new MouseEvent(type, { bubbles: type !== 'mouseenter' }));
  });
  const tip = () => [...document.querySelectorAll<HTMLElement>('[data-side]')].find((el) => el.textContent?.includes(COORDINATOR_NOT_RUNNING_NAV));
  for (let i = 0; i < 60 && !tip(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(tip()?.getAttribute('data-side')).toBe('top');
});

test.skipIf(!hasDom)('the top of its chat says it is not running and how many threads need it, with Restart right there; the answer takes it away', async () => {
  const { CoordinatorNotice } = await import('./CoordinatorParts');
  const c = coordinator({ not_running: down() });
  store.setCoordinatorsForTest(true, [c]);
  const Live = () => {
    const live = store.useCoordinators().live[0] ?? c;
    return <CoordinatorNotice coordinator={live} thread={chatThread(live)} phone={false} open={() => {}} />;
  };
  const host = await render(<Live />);
  await until(host, '[data-co-not-running]');
  const line = host.querySelector('[data-co-not-running]')!;
  const { COORDINATOR_NOT_RUNNING } = await import('./notRunningWords');
  expect(line.textContent).toContain(COORDINATOR_NOT_RUNNING);
  expect(line.textContent).toContain('2 threads need it.');
  // Above its presence, not under its messages.
  expect(line.compareDocumentPosition(host.querySelector('[data-co-presence]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const button = line.querySelector<HTMLButtonElement>('[data-co-restart]')!;
  expect(button.textContent).toBe('Restart');
  await act(async () => button.click());
  for (let i = 0; i < 20 && host.querySelector('[data-co-not-running]'); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(posts).toEqual([expect.stringContaining(`/api/inbox/coordinators/${ID}/restart`)]);
  expect(host.querySelector('[data-co-not-running]')).toBeNull();
});

test.skipIf(!hasDom)("one place for the action: a failed start, a start that cannot be tried again and a CLI gone leave it to the run line (no Restart, no second cause); Restart where the run line offers nothing; Switch agent… on all of them", async () => {
  const { CoordinatorNotRunning } = await import('./CoordinatorNotRunning');
  const draw = async (over: Partial<CoordinatorNotRunning>) => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    return render(<CoordinatorNotRunning coordinator={coordinator({ not_running: down(over) })} />);
  };
  const buttons = (host: HTMLElement) => [...host.querySelectorAll('button')].map((b) => (b.hasAttribute('data-co-switch-agent') ? 'switch' : b.textContent));
  // The run line under the chat says the cause and offers Try again: not repeated here.
  const failed = await draw({ why: 'failed', threads: 1, cause: "Claude Code isn't signed in." });
  expect(buttons(failed)).toEqual(['switch']);
  expect(failed.textContent).not.toContain("Claude Code isn't signed in.");
  expect(failed.textContent).toContain('1 thread needs it.');
  // Nothing can start it again (`no_retry`): no button that cannot work.
  const cannot = await draw({ why: 'cannot', threads: 1, cause: 'T3 Code never connected.' });
  expect(buttons(cannot)).toEqual(['switch']);
  const gone = await draw({ why: 'missing', threads: 0, reminders: 1 });
  expect(buttons(gone)).toEqual(['switch']);
  expect(gone.textContent).not.toContain("isn't on this computer any more");
  expect(gone.textContent).toContain('A reminder it set is due.');
  // An agent the Inbox did not launch ended: only the person can start it, so it says so.
  const ended = await draw({ why: 'agent_ended', threads: 1, agent: null });
  expect(buttons(ended)).toEqual(['switch']);
  const { COORDINATOR_AGENT_ENDED } = await import('./notRunningWords');
  expect(ended.textContent).toContain(COORDINATOR_AGENT_ENDED);
  expect(ended.textContent).toContain('1 thread needs it.');
  // Said only for that: a launched one's line never claims its agent ended.
  expect((await draw({ why: 'stopped_by_you' })).textContent).not.toContain(COORDINATOR_AGENT_ENDED);
  // The run line offers nothing for these: Restart is here.
  for (const why of ['stopped_by_you', 'not_woken', 'keeps_ending'] as const) {
    const host = await draw({ why });
    expect(host.querySelector('[data-co-restart]')?.textContent).toBe('Restart');
  }
});
