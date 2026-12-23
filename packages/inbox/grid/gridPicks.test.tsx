/**
 * Picking Grid's lines (gridPicks.tsx), the Inbox list's picks on Grid, with Nudge and Hide on the bar. What regresses:
 * - a line's box, ⌘-click or Shift-click not picking (or opening the thread instead), a range not in the order drawn,
 *   Select all missing a drawn line or taking a hidden one, Escape or Done not ending it;
 * - a picked line that stops being drawn (filtered out, hidden) still counted, or coming back picked;
 * - Nudge on the picks writing to a line without its own Nudge (moving, needs you), more than once per thread, or
 *   without one toast and Undo; Undo not taking each nudge back, or the lines still saying "Nudged just now" after it;
 * - Hide on the picks missing a line, or picking going on after the lines left;
 * - on a phone: a finger held on a line not starting picking, a tap that opens the readout while picking, or the sheet
 *   without Nudge.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgentsGroup, InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { GridRoute } = (hasDom ? await import('../app/hiddenPages') : {}) as typeof import('../app/hiddenPages');
if (hasDom) await (await import('./gridPart')).GridPart.preload();
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { forgetGridSeen } = (hasDom ? await import('./gridSeen') : {}) as typeof import('./gridSeen');
const { setInboxAgents } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');
const { putList } = (hasDom ? await import('../data/queries/list') : {}) as typeof import('../data/queries/list');
const { bulkWrites } = (hasDom ? await import('../bulkWrites') : {}) as typeof import('../bulkWrites');
const { QueryClient, QueryClientProvider } = (hasDom ? await import('@tanstack/react-query') : {}) as typeof import('@tanstack/react-query');

let root: Root | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  if (hasDom) {
    forgetGridSeen();
    setInboxAgents([]);
  }
});

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const STUDIO = 'ibx_studio';
const LAPTOP = 'ibx_laptop';

function row(id: string, name: string, session: string, over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_harbor',
    project: { id: 'prj_harbor', name: 'harbor' },
    subject: null,
    thread_name: name,
    author: { kind: 'agent', host: 'claude-code', session, name: null },
    created_at: ago(400),
    last_at: ago(220),
    last_agent_at: ago(220),
    last_author: 'agent',
    message_count: 3,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: false,
    section: 'sent',
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: { at: ago(230), checked_at: ago(229) },
    guide: false,
    machine: STUDIO,
    grid_nudge: { to: `${id}_last`, seq: 9, agent: { host: 'claude-code', session }, taken: 0, last: null },
    ...over,
  } as InboxListRow;
}
const agent = (session: string, label: string, state: 'idle' | 'working' = 'idle') => ({ id: session, session, host: 'claude-code', label, project: { id: 'prj_harbor', name: 'harbor' }, state, waiting: 0, live: true, started_at: ago(500), last_seen_at: ago(1) });
const agents = [
  {
    machine: STUDIO,
    total: 5,
    ended_today: 0,
    agents: [agent('ses_retry', 'retry'), agent('ses_auth', 'auth'), agent('ses_docs', 'docs'), agent('ses_move', 'mover', 'working'), agent('ses_ask', 'asker')],
  },
] as InboxAgentsGroup[];
const rows = () => [
  // Stale, oldest first: Retry queue (3 h 40), Auth tokens (3 h 30), Docs search (3 h 20).
  row('msg_retry', 'Retry queue', 'ses_retry'),
  row('msg_auth', 'Auth tokens', 'ses_auth', { last_at: ago(210), last_agent_at: ago(210) }),
  row('msg_docs', 'Docs search', 'ses_docs', { last_at: ago(200), last_agent_at: ago(200) }),
  // Moving: its agent at work. Needs you: a question open.
  row('msg_move', 'Fern client', 'ses_move', { last_at: ago(2), last_agent_at: ago(2) }),
  row('msg_ask', 'Ledger rounding', 'ses_ask', { section: 'stopped', waiting_since: ago(30), questions: { open: 1, picked: 0, stopped: true, holds_up: [], prompt: 'Round half up?' }, sent: null }),
  // Hidden from Grid: in the Hidden fold only.
  row('msg_gone', 'Old spike', 'ses_retry', { grid_hidden: true }),
];

function serve() {
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    posts.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (url.endsWith('/reply')) return Response.json({ reply: { id: `msg_n_${posts.length}` }, replayed: false });
    return Response.json({ seen: {}, ok: true });
  }) as typeof fetch;
  return posts;
}

function mount(options: { phone?: boolean; opened?: string[] } = {}) {
  const client = new QueryClient();
  const put = (threads: InboxListRow[]) => act(() => putList(client, {
    sections: [{ id: 'sent', label: 'Sent', threads }],
    machines: [
      { id: STUDIO, name: 'Studio', self: true, state: 'online', since: null },
      { id: LAPTOP, name: 'Laptop', self: false, state: 'online', since: null },
    ],
    self: STUDIO,
  } as never));
  put(rows());
  setInboxAgents(agents);
  const toasts: { lead: string; onUndo?: () => void }[] = [];
  const bulk = bulkWrites({ afterWrite: async () => {}, showToast: (t: { lead: string; onUndo?: () => void }) => void toasts.push(t), dismissToast: () => {}, say: () => {} } as never);
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <SidebarProvider>
          <GridRoute on settingsKnown phone={options.phone === true} bulk={bulk} onOpen={(thread) => options.opened?.push(thread)} />
        </SidebarProvider>
      </QueryClientProvider>,
    ),
  );
  const line = (id: string) => host.querySelector<HTMLElement>(`[data-grid-line="${id}"]`)!;
  const click = (id: string, init: MouseEventInit = {}) => act(() => void line(id).querySelector('.ib-grid-name')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
  const picked = () => [...host.querySelectorAll<HTMLElement>('[data-grid-line][data-picked]')].map((el) => el.dataset.gridLine);
  const count = () => host.querySelector('[data-grid-pick-bar] [data-pick-count]')?.getAttribute('data-pick-count') ?? null;
  return { host, line, click, picked, count, toasts, put };
}

const settle = async (ms = 0) => {
  await act(async () => await new Promise((resolve) => setTimeout(resolve, ms)));
  for (let i = 0; i < 3; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
};

test.skipIf(!hasDom)("a line's box starts picking; ⌘-click and Shift-click pick in the order drawn; Select all and Escape", async () => {
  serve();
  const opened: string[] = [];
  const { host, line, click, picked, count } = mount({ opened });
  await settle();
  // Hidden lines have no box; drawn ones do.
  expect(line('msg_retry').querySelector('[role="checkbox"]')!.getAttribute('aria-label')).toBe('Select Retry queue');
  // The list's row box: out of the Tab order, so a line is one Tab stop (its name), its state said once.
  expect(line('msg_retry').querySelector<HTMLElement>('[role="checkbox"]')!.tabIndex).toBe(-1);
  act(() => (host.querySelector('[data-grid-hidden] button') as HTMLButtonElement).click());
  expect(line('msg_gone').querySelector('[role="checkbox"]')).toBeNull();
  act(() => line('msg_retry').querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  expect(picked()).toEqual(['msg_retry']);
  expect(count()).toBe('1');
  expect(line('msg_retry').querySelector('.ib-grid-name')!.getAttribute('aria-pressed')).toBe('true');
  expect(line('msg_retry').querySelectorAll('[aria-pressed]').length).toBe(1);
  // While picking a click picks, and opens nothing; Shift picks the lines between, as drawn (Retry, Auth, Docs).
  click('msg_docs', { shiftKey: true });
  expect(picked()).toEqual(['msg_retry', 'msg_auth', 'msg_docs']);
  click('msg_auth');
  expect(picked()).toEqual(['msg_retry', 'msg_docs']);
  expect(opened).toEqual([]);
  // Select all: every drawn line (Needs you, Moving and Stale), never the hidden one.
  act(() => host.querySelector<HTMLButtonElement>('[data-grid-pick-bar] [aria-label="Select all"]')!.click());
  expect(picked().sort()).toEqual(['msg_ask', 'msg_auth', 'msg_docs', 'msg_move', 'msg_retry']);
  act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(host.querySelector('[data-grid-pick-bar]')).toBeNull();
  expect(picked()).toEqual([]);
  // Not picking: ⌘-click picks too (and opens nothing); a plain click opens the thread.
  click('msg_move', { metaKey: true });
  expect(picked()).toEqual(['msg_move']);
  act(() => host.querySelector<HTMLButtonElement>('[data-pick-done]')!.click());
  click('msg_move');
  expect(opened).toEqual(['msg_move']);
});

test.skipIf(!hasDom)('Nudge on the picks: one write per line that offers its own Nudge, one toast, and Undo takes each back', async () => {
  const posts = serve();
  const { host, line, click, toasts } = mount();
  await settle();
  act(() => line('msg_retry').querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  for (const id of ['msg_auth', 'msg_move', 'msg_ask']) click(id);
  // Four picked: the moving and the waiting lines have no Nudge of their own, so it takes two.
  const button = host.querySelector<HTMLButtonElement>('[data-grid-pick-bar] [data-bulk-action="nudge"]')!;
  expect(button.textContent).toBe('Nudge 2 threads');
  act(() => button.click());
  await settle();
  const replies = posts.filter((p) => p.url.endsWith('/reply'));
  expect(replies.map((p) => p.url).sort()).toEqual(['/api/inbox/messages/msg_auth_last/reply', '/api/inbox/messages/msg_retry_last/reply']);
  expect(replies.find((p) => p.url.includes('msg_retry'))!.body.words).toBe('Retry queue has been quiet for 3 h 40 min. Please finish it, or tell me in a few words why it stopped.');
  expect(replies.every((p) => !(p.body.nudge as { from?: string }).from)).toBe(true);
  expect(line('msg_retry').querySelector('[data-grid-nudged]')!.textContent).toBe('Nudged just now');
  expect(toasts.map((t) => t.lead)).toEqual(['Nudged 2 threads']);
  // The picks stay; nothing left to nudge, so no Nudge on the bar.
  expect(host.querySelector('[data-grid-pick-bar] [data-bulk-action="nudge"]')).toBeNull();
  act(() => toasts[0]!.onUndo!());
  await settle(20);
  expect(posts.filter((p) => p.url.endsWith('/take-back')).map((p) => p.url).sort()).toEqual(['/api/inbox/messages/msg_n_1/take-back', '/api/inbox/messages/msg_n_2/take-back'].sort());
  expect(line('msg_retry').querySelector('[data-grid-nudged]')).toBeNull();
});

test.skipIf(!hasDom)('a picked line that is no longer drawn leaves the picks; Hide on the picks hides each and ends picking', async () => {
  const posts = serve();
  const { host, line, click, picked, count, put } = mount();
  await settle();
  act(() => line('msg_retry').querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  click('msg_docs');
  // Docs search leaves the list (archived elsewhere) and a new line comes: the picks hold Retry queue only, and the
  // new line is drawn unpicked, so Select all is half filled.
  put([...rows().filter((r) => r.thread_id !== 'msg_docs'), row('msg_new', 'Quill outline', 'ses_docs')]);
  await settle();
  expect(picked()).toEqual(['msg_retry']);
  expect(count()).toBe('1');
  expect(host.querySelector('[data-grid-pick-bar] [aria-label="Select all"]')!.getAttribute('aria-checked')).toBe('mixed');
  // It comes back: not picked.
  put(rows());
  await settle();
  expect(picked()).toEqual(['msg_retry']);
  act(() => host.querySelector<HTMLButtonElement>('[data-pick-done]')!.click());
  act(() => line('msg_retry').querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
  click('msg_ask');
  expect(count()).toBe('2');
  act(() => host.querySelector<HTMLButtonElement>('[data-grid-pick-bar] [data-bulk-action="hide"]')!.click());
  await settle();
  expect(host.querySelector('[data-grid-pick-bar]')).toBeNull();
  expect(posts.filter((p) => p.url.includes('/grid/hidden')).map((p) => p.body.thread).sort()).toEqual(['msg_ask', 'msg_retry']);
  expect(host.querySelector('[data-grid-line="msg_retry"]')).toBeNull();
  // Unhide one: it comes back unpicked.
  act(() => (host.querySelector('[data-grid-hidden] button') as HTMLButtonElement).click());
  act(() => line('msg_retry').querySelector<HTMLButtonElement>('[data-grid-hide="unhide"]')!.click());
  await settle();
  expect(picked()).toEqual([]);
});

test.skipIf(!hasDom)('a phone: a finger held on a line starts picking; a tap then picks, opening no readout; the sheet has Nudge and Hide', async () => {
  serve();
  const { host, line, click, picked } = mount({ phone: true });
  await settle();
  const name = line('msg_retry').querySelector('.ib-grid-name')!;
  act(() => void name.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 20, clientY: 20 })));
  // The platform's long-press menu does not open over the hold.
  const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  act(() => void name.dispatchEvent(menu));
  expect(menu.defaultPrevented).toBe(true);
  await settle(500);
  act(() => void name.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' })));
  // The click that ends the hold is not a tap.
  click('msg_retry');
  expect(picked()).toEqual(['msg_retry']);
  click('msg_auth');
  expect(picked()).toEqual(['msg_retry', 'msg_auth']);
  expect(host.querySelector('[data-grid-readout]')).toBeNull();
  const sheet = host.querySelector('[data-pick-sheet]')!;
  expect([...sheet.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Nudge 2', 'Hide']);
  // Only lines with no Nudge of their own picked: the greyed button's name is "Nudge", never "Nudge 0 threads".
  click('msg_retry');
  click('msg_auth');
  click('msg_move');
  const none = host.querySelector<HTMLButtonElement>('[data-pick-sheet] [data-bulk-action="nudge"]')!;
  expect([none.disabled, none.getAttribute('aria-label'), none.textContent]).toEqual([true, 'Nudge', 'Nudge']);
});

test.skipIf(!hasDom)('a phone: picking starts from what a tap opens too (Select), not by a held finger alone', async () => {
  serve();
  const { host, line, click, picked } = mount({ phone: true });
  await settle();
  click('msg_retry');
  const select = host.querySelector<HTMLButtonElement>('[data-grid-readout] [data-grid-select]')!;
  expect(select.textContent).toBe('Select');
  act(() => select.click());
  expect(picked()).toEqual(['msg_retry']);
  expect(host.querySelector('[data-grid-readout]')).toBeNull();
  expect(line('msg_retry').hasAttribute('data-picked')).toBe(true);
});
