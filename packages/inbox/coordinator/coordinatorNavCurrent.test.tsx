/**
 * Which sidebar entry is the current one around a coordinator's chat (coordinator/CoordinatorNav.tsx, Sidebar.tsx).
 * What regresses: Inbox and the coordinator's entry both showing as current while the coordinator's chat is open, or
 * Inbox not coming back as the current one on the ordinary list.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');

const CHAT = 'msg_chat';
const coordinator: InboxCoordinator = { id: 'coo_01KBZ0000000000000000000AB', thread_id: CHAT, name: 'Coordinator', created_at: new Date().toISOString(), managed: [] };

let root: Root | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  window.location.hash = '';
  globalThis.fetch = realFetch;
  resetCoordinatorsForTest();
});

async function sidebar(openThreadId: string | null): Promise<HTMLElement> {
  const noop = () => {};
  window.location.hash = openThreadId ? `thread=${openThreadId}` : '';
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <SidebarProvider>
          <Sidebar page="inbox" projectId={null} openThreadId={openThreadId} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} />
        </SidebarProvider>
      </QueryClientProvider>,
    ),
  );
  // The coordinator's entries come from its lazy chunk: let it arrive.
  for (let i = 0; i < 20 && !host.querySelector('[data-coordinator-nav]'); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  return host;
}

/** The current entries, by which entry each is: `inbox`, `coordinator`, or another nav's text. */
const currents = (host: HTMLElement) =>
  [...host.querySelectorAll('[aria-current="page"]')].map((el) => (el.hasAttribute('data-inbox-nav') ? 'inbox' : el.hasAttribute('data-coordinator-nav') ? 'coordinator' : (el.textContent ?? '')));

test.skipIf(!hasDom)("a coordinator's chat open: its entry is the only current one; the ordinary list: Inbox is", async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  setCoordinatorsForTest(true, [coordinator]);

  let host = await sidebar(CHAT);
  expect(host.querySelector('[data-coordinator-nav]')).not.toBeNull();
  expect(currents(host)).toEqual(['coordinator']);
  expect(host.querySelector('[data-inbox-nav]')?.classList.contains('ib-on')).toBe(false);
  expect(host.querySelectorAll('.ib-nav.ib-on').length).toBe(1);

  act(() => root?.unmount());
  document.body.innerHTML = '';
  host = await sidebar(null);
  expect(currents(host)).toEqual(['inbox']);
  expect(host.querySelector('[data-coordinator-nav]')?.getAttribute('aria-current')).toBeNull();

  // An ordinary thread opened from the coordinator's list shows beside the Inbox list: Inbox is current again.
  act(() => root?.unmount());
  document.body.innerHTML = '';
  host = await sidebar('msg_other');
  expect(currents(host)).toEqual(['inbox']);
});

test.skipIf(!hasDom)('the switch off: a thread open leaves Inbox current, as before', async () => {
  setCoordinatorsForTest(false, []);
  const host = await sidebar(CHAT);
  expect(host.querySelector('[data-coordinator-nav]')).toBeNull();
  expect(currents(host)).toEqual(['inbox']);
});

test.skipIf(!hasDom)('one sidebar pass keeps the first pinned chat and resolves linked and missing names', async () => {
  const { CoordinatorNavEntries } = await import('./CoordinatorParts');
  const client = new QueryClient();
  let scans = 0;
  const sections = [
    { id: 'pinned', get threads() { scans++; return [{ thread_id: CHAT, thread_name: 'Pinned' }]; } },
    { id: 'new', threads: [{ thread_id: CHAT, thread_name: 'Duplicate' }, { thread_id: 'far', subject: 'Remote' }] },
  ];
  client.setQueryData(['inbox', 'list'], { sections });
  const live = [
    { ...coordinator, name: '' },
    { ...coordinator, id: 'linked', machine: 'other', thread_id: 'far', name: '' },
    { ...coordinator, id: 'named', thread_id: 'missing' },
    { ...coordinator, id: 'hidden', thread_id: 'unknown', name: '' },
  ];
  const host = document.createElement('div');
  root = createRoot(host);
  scans = 0;
  await act(async () => root!.render(
    <QueryClientProvider client={client}>
      <CoordinatorNavEntries live={live} current={null} wrap={(go) => go} />
    </QueryClientProvider>,
  ));
  expect([...host.querySelectorAll('.ib-co-navname')].map(el => el.textContent)).toEqual(['Pinned', 'Remote', 'Coordinator']);
  expect(scans).toBe(1);
});
