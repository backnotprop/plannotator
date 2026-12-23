import { afterEach, beforeEach, expect, test } from 'bun:test';
import { expectFocusOn } from '../../tests/helpers/focus';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxCardHistoryEntry, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import type { BoardMove, BoardPageProps } from './board/BoardPage';

const hasDom = typeof document !== 'undefined';
const { BoardPage } = (hasDom ? await import('./board/BoardPage') : {}) as typeof import('./board/BoardPage');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { BOARD_LAYOUT_COOKIE } = await import('./board/boardLayout');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' };
const OLD = '2026-10-20T09:00:00.000Z';
const RECENT = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();

function card(id: string, over: Partial<InboxCardWire> = {}): InboxCardWire {
  return {
    id,
    project_id: 'prj_1',
    title: id,
    column: 'backlog',
    you: null,
    said: null,
    threads: [],
    prs: [],
    refs: [],
    agent: CLAUDE,
    created_at: OLD,
    created_by: CLAUDE,
    moved_at: OLD,
    heard_at: OLD,
    heard_by: CLAUDE,
    heard_seq: 5,
    dropped: null,
    aside_from: null,
    idempotency_key: null,
    notes: null,
    sent: null,
    ...over,
  } as InboxCardWire;
}

const CARDS: InboxCardWire[] = [
  card('crd_review', { title: 'Pricing page', column: 'in_review', you: 'Read the copy, then say go' }),
  card('crd_idea', { title: 'Polylane plan', column: 'backlog' }),
  card('crd_todo', { title: 'Auto-update', column: 'todo', heard_seq: 12 }),
  card('crd_hero', { title: 'Hero scene timers', column: 'in_progress' }),
  card('crd_week', { title: 'Unread count on the tab', column: 'done', moved_at: RECENT }),
  card('crd_old', { title: 'Old ship', column: 'done' }),
  card('crd_gone', { title: 'Spike', column: 'dropped', aside_from: 'todo', dropped: { at: OLD, by: CLAUDE, reason: 'No', seen_at: OLD } }),
];

let heroHistory: InboxCardHistoryEntry[] = [];
const stored = new Map<string, string>();
let root: Root | null = null;
const restorers: Array<() => void> = [];

beforeEach(() => {
  stored.clear();
  setStorageBackend({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value),
    removeItem: (key) => void stored.delete(key),
  });
  if (!hasDom) return;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://127.0.0.1:1').pathname;
    if (path === '/api/inbox/cards/crd_hero') return new Response(JSON.stringify({ card: CARDS[3], history: heroHistory }), { headers: { 'Content-Type': 'application/json' } });
    const body = path === '/api/inbox/sessions' ? { serverSession: 's', home: '/Users/ada', projects: [] } : path === '/api/inbox/board/intro' ? { show: false } : { error: 'not scripted' };
    return new Response(JSON.stringify(body), { status: 'error' in body ? 404 : 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  restorers.push(() => void (globalThis.fetch = original));
});

afterEach(() => {
  resetStorageBackend();
  if (!hasDom) return;
  unmount();
  document.body.innerHTML = '';
  while (restorers.length > 0) restorers.pop()!();
});

function unmount() {
  act(() => root?.unmount());
  root = null;
}

function draw(over: Partial<BoardPageProps> = {}) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const drawn = { opened: [] as (string | null)[], moves: [] as { id: string; move: BoardMove }[] };
  const props: BoardPageProps = {
    view: 'lanes',
    mcpCommand: null,
    claimIntro: false,
    model: { serverSession: 's', cursor: 1, cards: CARDS, dropped_unseen: 0, seen_seq: 10 },
    error: null,
    visitLook: 10,
    handled: new Set(),
    projects: [{ id: 'prj_1', key: 'web', name: 'web', root: '/Users/ada/src/web', created_at: OLD, threads: 1, unread: 0 }] as BoardPageProps['projects'],
    defaultProject: 'prj_1',
    home: '/Users/ada',
    phone: false,
    openCard: null,
    onOpenCard: (id) => drawn.opened.push(id),
    rowOf: () => null as InboxListRow | null,
    onView: () => {},
    onMove: async (target, move) => {
      drawn.moves.push({ id: target.id, move });
      const moved = { ...target, column: move.op === 'move' ? move.column : target.column, ...(move.op === 'priority' ? { priority: move.priority, priority_at: new Date().toISOString() } : { moved_at: new Date().toISOString() }) };
      props.model = { ...props.model!, cards: props.model!.cards.map((c) => (c.id === moved.id ? moved : c)) };
      root!.render(<SidebarProvider><BoardPage {...props} /></SidebarProvider>);
      return moved;
    },
    onChanged: () => {},
    onSeeDrops: () => {},
    onOpenThread: () => {},
    onCreateThread: () => {},
    ...over,
  };
  act(() => root!.render(<SidebarProvider><BoardPage {...props} /></SidebarProvider>));
  return drawn;
}

const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const row = (id: string) => $(`[data-board-list] .ib-bcard[data-card-id="${id}"]`);

test.if(hasDom)('List shows the lanes’ cards by status, Done folded to its week; a row opens its card; the choice outlives a reload', async () => {
  const first = draw();
  expect($('.ib-blanes')).not.toBeNull();
  expect($('[data-board-layout-pick="board"]')!.getAttribute('aria-pressed')).toBe('true');
  act(() => $('[data-board-layout-pick="list"]')!.click());
  expect($('.ib-blanes')).toBeNull();
  expect(stored.get(BOARD_LAYOUT_COOKIE)).toBe('list');
  expect($$('[data-list-group]').map((group) => group.dataset.listGroup)).toEqual(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
  expect($$('[data-board-list] .ib-bcard').map((el) => el.dataset.cardId)).toEqual(['crd_idea', 'crd_todo', 'crd_hero', 'crd_review', 'crd_week']);
  expect(row('crd_week')!.closest('ul')!.hidden).toBe(true);
  act(() => $('[data-board-list-fold="done"]')!.click());
  expect(row('crd_week')!.closest('ul')!.hidden).toBe(false);
  expect(row('crd_review')!.querySelector('.ib-brow-state')!.textContent).toBe('You: Read the copy, then say go');
  expect(row('crd_review')!.querySelector('[data-row-project]')).toBeNull();
  expect(row('crd_todo')!.hasAttribute('data-unread')).toBe(true);
  expect(row('crd_review')!.querySelector('[data-card-open]')!.getAttribute('aria-label')).toContain('In review');
  expect(row('crd_review')!.querySelector('.ib-smark')!.getAttribute('aria-hidden')).toBe('true');
  expect(row('crd_hero')!.hasAttribute('data-unread')).toBe(false);
  act(() => row('crd_hero')!.querySelector<HTMLElement>('[data-card-open]')!.click());
  expect(first.opened).toEqual(['crd_hero']);

  unmount();
  draw();
  expect($('[data-board-list]')).not.toBeNull();
  expect($('[data-board-layout-pick="list"]')!.getAttribute('aria-pressed')).toBe('true');
  act(() => $('[data-board-layout-pick="board"]')!.click());
  expect($('.ib-blanes')).not.toBeNull();
  expect(stored.has(BOARD_LAYOUT_COOKIE)).toBe(false);
});

test.if(hasDom)('a row’s right-click opens the card menu, and its Move moves the card', async () => {
  stored.set(BOARD_LAYOUT_COOKIE, 'list');
  const drawn = draw();
  const open = row('crd_idea')!.querySelector<HTMLElement>('[data-card-open]')!;
  act(() => void open.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })));
  await wait(20);
  expect($('[data-card-context-menu]')?.getAttribute('data-card-context-menu')).toBe('crd_idea');
  act(() => $('[data-card-menu-to="in_progress"]')!.click());
  await wait(20);
  expect(drawn.moves).toEqual([{ id: 'crd_idea', move: { op: 'move', column: 'in_progress' } }]);
});

test.if(hasDom)('a phone keeps its stacked list and has no switch, whatever was chosen', () => {
  stored.set(BOARD_LAYOUT_COOKIE, 'list');
  draw({ phone: true });
  expect($('.ib-bstack')).not.toBeNull();
  expect($('[data-board-list]')).toBeNull();
  expect($('[data-board-layout-pick]')).toBeNull();
});

test.if(hasDom)('a card the menu moves into a folded group leaves focus on that group’s heading, never on the page', async () => {
  stored.set(BOARD_LAYOUT_COOKIE, 'list');
  draw();
  const open = row('crd_todo')!.querySelector<HTMLElement>('[data-card-open]')!;
  act(() => open.focus());
  act(() => void open.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })));
  await wait(20);
  act(() => $('[data-card-menu-to="done"]')!.click());
  await wait(50);
  expect(row('crd_todo')!.closest('ul')!.hidden).toBe(true);
  expectFocusOn($('[data-board-list-fold="done"]'), 'the Done heading');
});

test.if(hasDom)('a row’s menu sets its priority: the row shows the mark in its slot, says it, and sorts first in its group', async () => {
  stored.set(BOARD_LAYOUT_COOKIE, 'list');
  const drawn = draw({ model: { serverSession: 's', cursor: 1, cards: [...CARDS, card('crd_second', { title: 'Second idea', column: 'backlog' })], dropped_unseen: 0, seen_seq: 10 } });
  expect($$('[data-list-group="backlog"] .ib-bcard').map((el) => el.dataset.cardId)).toEqual(['crd_idea', 'crd_second']);
  expect(row('crd_second')!.querySelector('.ib-prio:not([data-priority])')).not.toBeNull();
  const open = row('crd_second')!.querySelector<HTMLElement>('[data-card-open]')!;
  act(() => void open.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 30, clientY: 30 })));
  await wait(20);
  act(() => $('[data-card-menu-action="priority"]')!.click());
  await wait(20);
  expect($$('[data-card-priority-option]').map((el) => el.textContent)).toEqual(['Urgent', 'High', 'Medium', 'Low', 'No priority']);
  act(() => $('[data-card-priority-option="high"]')!.click());
  await wait(20);
  expect(drawn.moves).toEqual([{ id: 'crd_second', move: { op: 'priority', priority: 'high' } }]);
  expect(row('crd_second')!.querySelector('.ib-prio')!.getAttribute('data-priority')).toBe('high');
  expect(row('crd_second')!.querySelector('[data-card-open]')!.getAttribute('aria-label')).toContain('High priority');
  expect($$('[data-list-group="backlog"] .ib-bcard').map((el) => el.dataset.cardId)).toEqual(['crd_second', 'crd_idea']);
});

test.if(hasDom)('the opened card’s Priority menu sets a level; a value from a newer Inbox checks nothing and No priority clears it', async () => {
  const drawn = draw({ openCard: 'crd_hero', model: { serverSession: 's', cursor: 1, cards: [...CARDS.filter((c) => c.id !== 'crd_hero'), card('crd_hero', { title: 'Hero scene timers', column: 'in_progress', priority: 'someday' as never })], dropped_unseen: 0, seen_seq: 10 } });
  await wait(20);
  const trigger = $('[data-card-panel] [data-card-priority]')!;
  expect(trigger.getAttribute('aria-label')).toBe('Priority: No priority. Change');
  expect(trigger.textContent).toContain('No priority');
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    trigger.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    trigger.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    trigger.click();
  });
  await wait(20);
  expect($$('[data-card-priority-menu] [aria-checked="true"]')).toHaveLength(0);
  act(() => $('[data-card-priority-menu] [data-card-priority-option="none"]')!.click());
  await wait(20);
  expect(drawn.moves).toEqual([{ id: 'crd_hero', move: { op: 'priority', priority: null } }]);
  act(() => $('[data-card-panel] [data-card-priority]')!.click());
  await wait(20);
  act(() => $('[data-card-priority-menu] [data-card-priority-option="urgent"]')!.click());
  await wait(20);
  expect(drawn.moves.at(-1)).toEqual({ id: 'crd_hero', move: { op: 'priority', priority: 'urgent' } });
  expect($('[data-card-panel] [data-card-priority]')!.getAttribute('aria-label')).toBe('Priority: Urgent. Change');
});

test.if(hasDom)('the open card’s History shows the person’s priority change at once, though the card was not heard from', async () => {
  heroHistory = [{ at: OLD, by: CLAUDE, kind: 'said', text: 'Option 3 of 6 rendered' } as InboxCardHistoryEntry];
  restorers.push(() => void (heroHistory = []));
  draw({ openCard: 'crd_hero' });
  await wait(20);
  const lines = () => $$('[data-card-panel] .ib-crdp-hist li').map((el) => el.textContent);
  expect(lines()).toHaveLength(1);
  heroHistory = [...heroHistory, { at: new Date().toISOString(), by: { kind: 'person' }, kind: 'priority', priority: 'high' } as InboxCardHistoryEntry];
  act(() => $('[data-card-panel] [data-card-priority]')!.click());
  await wait(20);
  act(() => $('[data-card-priority-menu] [data-card-priority-option="high"]')!.click());
  await wait(50);
  expect(lines()).toHaveLength(2);
  expect(lines()[1]).toContain('Priority: High by you');
});
