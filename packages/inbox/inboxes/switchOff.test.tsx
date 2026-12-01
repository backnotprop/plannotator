/**
 * Multiple Inboxes is off unless config.json `inboxMultipleInboxes` is true (the settings answer then says
 * `inboxes: { on: true }`). Off, the window is the one it was before the feature:
 *  - the sidebar's header is the wordmark as it was (the same markup: no +, no tip, no data attribute), even when a list
 *    answer carries `inboxes` or the Inbox offers the New Inbox tip;
 *  - the "?" menu has no New Inbox, the list title stays "Inbox" with nothing beside it;
 *  - no request carries the feature: no `inbox=` in the list read, no `inbox` field in New message, a project's batch
 *    or the window's report, and no read of `/api/inbox/inboxes` for an opened thread.
 * On, the first slice is there: the + in the header, and the list read and the writes name the Inbox shown.
 *
 * The failures this catches: any of the feature leaking to a person, an agent or a linked computer while it is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_FIRST_ID, type InboxWithWaits } from '@plannotator/core/inbox-inboxes';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { TaterMark } = (hasDom ? await import('../components/TaterMark') : {}) as typeof import('../components/TaterMark');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const current = (hasDom ? await import('./current') : {}) as typeof import('./current');
const { useInboxListTitle } = (hasDom ? await import('./InboxPhone') : {}) as typeof import('./InboxPhone');
const { NewInboxHelpItem } = (hasDom ? await import('./NewInboxHelpItem') : {}) as typeof import('./NewInboxHelpItem');
const { useInboxWindow } = (hasDom ? await import('./useInboxWindow') : {}) as typeof import('./useInboxWindow');
const tip = (hasDom ? await import('./newInbox') : {}) as typeof import('./newInbox');
const api = (hasDom ? await import('../api') : {}) as typeof import('../api');

const AT = '2026-11-30T09:00:00.000Z';
const FIRST: InboxWithWaits = { id: INBOX_FIRST_ID, name: 'Inbox', colour: 'violet', order: 0, created_at: AT, waiting: 0, new: 0, top: null, tab: 0 };
const HOME: InboxWithWaits = { id: 'box_01M8PV5Z31XYPWTBAVWNMJYG2W', name: 'Home lab', colour: 'teal', order: 1, created_at: AT, waiting: 0, new: 0, top: null, tab: 0 };
const LIST_MODEL = { sections: [], projects: [], cursor: 1, serverSession: 'sess', list_version: 'v1' };

let roots: Root[] = [];
const requests: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
const savedFetch = globalThis.fetch;

beforeEach(() => {
  if (!hasDom) return;
  Object.assign(tip.NEW_INBOX_TIP_TIMES, { settleMs: 5, recheckMs: 5, leaveMs: 5 });
  tip.resetNewInboxTipForTests();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    if (url.includes('/threads?')) return Response.json(LIST_MODEL);
    if (url === '/api/inbox/reveal') return Response.json({ show: true, reveal: { next: null }, board: { on: false } });
    return Response.json({ ok: true, notify_reach: {} });
  }) as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  for (const root of roots) act(() => root.unmount());
  roots = [];
  document.body.innerHTML = '';
  requests.length = 0;
  globalThis.fetch = savedFetch;
  current.setInboxesOn(false);
  api.resetListReads();
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

/** App's offer of the New Inbox tip, as if the Inbox had it due for this page. */
function Offer() {
  tip.useNewInboxTipHost(true);
  return null;
}

function sidebar(): HTMLElement {
  return mount(
    <SidebarProvider>
      <Offer />
      <Sidebar page="inbox" projectId={null} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} version="0.29.9" onInbox={() => {}} onProject={() => {}} onSettings={() => {}} onUpdate={() => {}} onWhatsNew={() => {}} onShortcuts={() => {}} onTour={() => {}} onFeedback={() => {}} />
    </SidebarProvider>,
  );
}

/** The header as the Sidebar drew it before the feature (origin/main's `brand`, packages/inbox/components/Sidebar.tsx). */
function mainBrand(): string {
  const host = mount(
    <div className="ib-brand" data-sidebar-item="logo">
      <TaterMark />
      <b>Plannotator</b>
      <span>Inbox</span>
    </div>,
  );
  return host.innerHTML;
}

test.skipIf(!hasDom)('off: the header is the wordmark as before, even with a list that names Inboxes and the tip offered; no claim is made', async () => {
  const expected = mainBrand();
  const host = sidebar();
  // A list answer that carries `inboxes` (an Inbox switched on elsewhere): not learned while off.
  act(() => current.learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [FIRST, HOME] } }));
  await settle();
  const head = host.querySelector('[data-sidebar-item="logo"]')!;
  expect(head.outerHTML).toBe(expected);
  expect(host.querySelector('[data-ibx-plus], [data-ibx-head], [data-new-inbox-tip]')).toBeNull();
  expect(requests.filter((r) => r.url.includes('/reveal'))).toEqual([]);
  expect(current.inboxesSnapshot().wire).toBeNull();
});

test.skipIf(!hasDom)("off: the \"?\" menu has no New Inbox, and the list's title stays Inbox", async () => {
  let title = '';
  function Title() {
    title = useInboxListTitle('Inbox');
    return null;
  }
  const host = mount(
    <SidebarProvider open={false} onOpenChange={() => {}}>
      <Title />
      <NewInboxHelpItem run={(open) => open} />
    </SidebarProvider>,
  );
  act(() => current.learnInboxes({ inboxes: { current: HOME.id, list: [FIRST, HOME] } }));
  await settle();
  // Only the provider's own wrapper: no menu row, no words.
  expect(host.querySelector('[data-help-item]')).toBeNull();
  expect(host.textContent).toBe('');
  expect(title).toBe('Inbox');
});

test.skipIf(!hasDom)('off: no request carries the feature; on: the list read and every write name the Inbox shown', async () => {
  const send = async () => {
    requests.length = 0;
    api.resetListReads();
    await api.inboxApi.list();
    await api.inboxApi.markProjectRead('prj_01M8PV5Z31XYPWTBAVWNMJYG2W', 'batch-0001');
    await api.inboxApi.archiveProject('prj_01M8PV5Z31XYPWTBAVWNMJYG2W', 'batch-0002');
    await api.inboxApi.reportWindow({ window: 'win-0001', permission: 'granted', origin: 'http://127.0.0.1:1', used: true });
    await api.inboxApi.startThread({ to: { host: 'claude-code', session: 'ses-harbor' }, body: 'Charlie Dunn asks about harbor.', idempotency_key: 'idem-0001' }).catch(() => {});
    // New tag: made in the Inbox shown.
    await api.inboxApi.createInitiative('Payments').catch(() => {});
    return requests.map((r) => ({ url: r.url, keys: r.body ? Object.keys(r.body).sort() : null }));
  };
  const off = await send();
  expect(off).toHaveLength(6);
  for (const sent of off) {
    expect(sent.url).not.toContain('inbox=');
    expect(sent.keys ?? []).not.toContain('inbox');
  }
  act(() => void current.setInboxesOn(true));
  const on = await send();
  // The same requests, each with only the Inbox added.
  expect(on.map((sent) => sent.url.replace(`&inbox=${INBOX_FIRST_ID}`, ''))).toEqual(off.map((sent) => sent.url));
  expect(on[0]!.url).toContain(`&inbox=${INBOX_FIRST_ID}`);
  expect(on.slice(1).map((sent) => sent.keys)).toEqual(off.slice(1).map((sent) => [...(sent.keys ?? []), 'inbox'].sort()));
});

test.skipIf(!hasDom)("off: opening a thread asks nothing of the Inboxes; the settings' word turns it on and the list is read again", async () => {
  let on: boolean | null = false;
  let reads = 0;
  let thread: string | null = 'msg_01M8PV5Z31XYPWTBAVWNMJYG2W';
  // App's `refreshList`: one function across renders.
  const refresh = () => void (reads += 1);
  function Window() {
    useInboxWindow(refresh, thread, on);
    return null;
  }
  const host = mount(<Window />);
  await settle();
  expect(requests.filter((r) => r.url.includes('/inboxes'))).toEqual([]);
  expect(reads).toBe(0);
  on = true;
  thread = 'msg_01M8PV5Z31H3K1Z5NW7696ZYG1';
  act(() => roots[0]!.render(<Window />));
  await settle();
  expect(current.inboxesOn()).toBe(true);
  expect(reads).toBe(1);
  expect(requests.filter((r) => r.url.includes('/inboxes?thread='))).toHaveLength(1);
  expect(host.innerHTML).toBe('');
});

test.skipIf(!hasDom)('on: the first slice is there: the + in the header, and two Inboxes make the switcher', async () => {
  act(() => void current.setInboxesOn(true));
  const host = sidebar();
  act(() => current.learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [FIRST] } }));
  await settle();
  expect(host.querySelector('[data-sidebar-item="logo"] [data-ibx-plus]')).not.toBeNull();
  act(() => current.learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [FIRST, HOME] } }));
  await settle();
  expect(host.querySelector('[data-ibx-head]')?.textContent).toContain('Inbox');
  expect(host.querySelector('[data-ibx-plus]')).toBeNull();
});
