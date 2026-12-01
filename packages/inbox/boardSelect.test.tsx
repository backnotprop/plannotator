/**
 * The Board's Select mode as the window draws it, over a scripted fetch: nothing changes until Select is pressed; then a
 * press toggles a card (it never opens it), a column's checkbox selects the cards it draws, the bar counts what is
 * selected, Move opens the destination list and only the explicit Move sends the one request; a refusal keeps the
 * selection. What regresses: checkboxes on the ordinary Board, a card that opens while selecting, a destination that moves
 * on a highlight, a count that includes cards a filter hides, a failed move that clears the selection.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxCardWire } from '@plannotator/core/inbox-types';
import type { BoardPageProps } from './board/BoardPage';

const hasDom = typeof document !== 'undefined';
const { BoardPage } = (hasDom ? await import('./board/BoardPage') : {}) as typeof import('./board/BoardPage');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' };
const OLD = '2026-10-20T09:00:00.000Z';

const card = (id: string, column: InboxCardWire['column']): InboxCardWire =>
  ({ id, project_id: 'prj_1', title: id, column, you: null, said: null, threads: [], prs: [], refs: [], agent: CLAUDE, created_at: OLD, created_by: CLAUDE, moved_at: OLD, heard_at: OLD, heard_by: CLAUDE, heard_seq: 5, dropped: null, aside_from: null, idempotency_key: null, notes: null, sent: null }) as unknown as InboxCardWire;

const CARDS = [card('crd_a', 'backlog'), card('crd_b', 'backlog'), card('crd_c', 'todo'), card('crd_d', 'in_progress'), card('crd_e', 'in_progress')];

let root: Root | null = null;
let calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
let moveStatus = 200;
const restorers: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  calls = [];
  moveStatus = 200;
  while (restorers.length > 0) restorers.pop()!();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function scriptFetch() {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:1');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, path: url.pathname, body });
    if (url.pathname === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/ada', projects: [] });
    if (url.pathname === '/api/inbox/board/intro') return json({ show: false });
    if (url.pathname === '/api/inbox/cards/marks') return json({ serverSession: 's', marks: {} });
    if (url.pathname === '/api/inbox/cards/move') {
      if (moveStatus !== 200) return json({ error: 'No card crd_x.', code: 'card_not_found' }, moveStatus);
      const ids = body?.cards as string[];
      return json({ operation_id: body?.operation_id, replayed: false, results: ids.map((id) => ({ id, status: 'moved' })), cards: [] });
    }
    return json({ error: 'not scripted' }, 404);
  }) as typeof fetch;
  restorers.push(() => {
    globalThis.fetch = original;
  });
}

function draw(over: Partial<BoardPageProps> = {}) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const opened: (string | null)[] = [];
  let changed = 0;
  let props: BoardPageProps = {
    view: 'lanes',
    mcpCommand: ['plannotator', 'inbox', 'mcp'],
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
    onOpenCard: (id) => opened.push(id),
    rowOf: () => null,
    onView: () => {},
    onMove: async (target) => target,
    onChanged: () => {
      changed += 1;
    },
    onSeeDrops: () => {},
    onOpenThread: () => {},
    onCreateThread: () => {},
    ...over,
  };
  const render = () => act(() => root!.render(<SidebarProvider><BoardPage {...props} /></SidebarProvider>));
  render();
  return {
    opened,
    changes: () => changed,
    rerender: (next: Partial<BoardPageProps>) => {
      props = { ...props, ...next };
      render();
    },
  };
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0));
  });
function $<T extends HTMLElement = HTMLElement>(selector: string) {
  return document.querySelector<T>(selector);
}
const press = (el: Element) => act(() => (el as HTMLElement).click());
const cardEl = (id: string) => $(`.ib-bcard[data-card-id="${id}"]`)!;
const count = () => $('[data-select-count]')?.textContent ?? null;

test.if(hasDom)('the ordinary Board has no checkboxes and no bar; a card press opens it', async () => {
  scriptFetch();
  const page = draw();
  await settle();
  expect($('[data-board-select]')).not.toBeNull();
  expect($('[data-select-bar]')).toBeNull();
  expect($('.ib-bcard .ib-pick-box')).toBeNull();
  expect($('[data-lane-select-all]')).toBeNull();
  press(cardEl('crd_a').querySelector('[data-card-open]')!);
  expect(page.opened).toEqual(['crd_a']);
});

test.if(hasDom)('Select: a press toggles a card and never opens it; the bar counts; Clear and Cancel', async () => {
  scriptFetch();
  const page = draw();
  await settle();
  press($('[data-board-select]')!);
  expect(count()).toBe('Select cards');
  expect(cardEl('crd_a').querySelector('.ib-pick-box')).not.toBeNull();
  press(cardEl('crd_a').querySelector('[data-card-open]')!);
  press(cardEl('crd_c').querySelector('[data-card-open]')!);
  press(cardEl('crd_d'));
  expect(count()).toBe('3 selected');
  expect(page.opened).toEqual([]);
  expect(cardEl('crd_a').hasAttribute('data-selected')).toBe(true);
  press(cardEl('crd_a').querySelector('[data-card-open]')!);
  expect(count()).toBe('2 selected');
  press($('[data-select-clear]')!);
  expect(count()).toBe('Select cards');
  expect($<HTMLButtonElement>('[data-select-move]')!.disabled).toBe(true);
  press($('[data-select-cancel]')!);
  expect($('[data-select-bar]')).toBeNull();
  expect($('.ib-bcard .ib-pick-box')).toBeNull();
});
test.if(hasDom)('a column checkbox selects the cards the column draws: none, some (indeterminate), all', async () => {
  scriptFetch();
  draw();
  await settle();
  press($('[data-board-select]')!);
  const all = (lane: string) => $(`[data-lane="${lane}"] [data-lane-select-all]`) as HTMLInputElement;
  expect(all('backlog').indeterminate).toBe(false);
  press(cardEl('crd_a').querySelector('[data-card-open]')!);
  expect(all('backlog').indeterminate).toBe(true);
  expect(all('backlog').checked).toBe(false);
  press(all('backlog'));
  expect(count()).toBe('2 selected');
  expect(all('backlog').checked).toBe(true);
  press(all('in_progress'));
  expect(count()).toBe('4 selected');
  press(all('backlog'));
  expect(count()).toBe('2 selected');
});

test.if(hasDom)('Move: a highlighted destination moves nothing; Move sends one request with the stable ids; one confirmation, selection gone', async () => {
  scriptFetch();
  const page = draw();
  await settle();
  press($('[data-board-select]')!);
  for (const id of ['crd_a', 'crd_c', 'crd_d']) press(cardEl(id).querySelector('[data-card-open]')!);
  press($('[data-select-move]')!);
  const row = (lane: string) => $(`[data-move-to="${lane}"]`) as HTMLButtonElement;
  expect($('[data-move-selected]')!.textContent).toContain('Move 3 cards to');
  press(row('in_review'));
  expect(calls.some((c) => c.path === '/api/inbox/cards/move')).toBe(false);
  expect(($('[data-move-confirm]') as HTMLButtonElement).textContent).toBe('Move 3 cards');
  await act(async () => {
    $('[data-move-confirm]')!.click();
    await new Promise((done) => setTimeout(done, 0));
  });
  await settle();
  const sent = calls.filter((c) => c.path === '/api/inbox/cards/move');
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toMatchObject({ cards: ['crd_a', 'crd_c', 'crd_d'], column: 'in_review' });
  expect(String(sent[0]!.body!.operation_id)).toMatch(/^op_/);
  expect($('[data-board-live]')!.textContent).toBe('3 cards moved to In review.');
  expect($('[data-select-bar]')).toBeNull();
  expect(page.changes()).toBeGreaterThan(0);
});

test.if(hasDom)('a destination that already holds every selected card is disabled', async () => {
  scriptFetch();
  draw();
  await settle();
  press($('[data-board-select]')!);
  press(cardEl('crd_a').querySelector('[data-card-open]')!);
  press(cardEl('crd_b').querySelector('[data-card-open]')!);
  press($('[data-select-move]')!);
  expect(($('[data-move-to="backlog"]') as HTMLButtonElement).disabled).toBe(true);
  expect(($('[data-move-to="todo"]') as HTMLButtonElement).disabled).toBe(false);
});

test.if(hasDom)('a refused move keeps the selection and says so; nothing is reported moved', async () => {
  scriptFetch();
  moveStatus = 404;
  draw();
  await settle();
  press($('[data-board-select]')!);
  press(cardEl('crd_a').querySelector('[data-card-open]')!);
  press($('[data-select-move]')!);
  press($('[data-move-to="todo"]')!);
  await act(async () => {
    $('[data-move-confirm]')!.click();
    await new Promise((done) => setTimeout(done, 0));
  });
  await settle();
  expect($('[data-move-error]')).not.toBeNull();
  expect($('[data-board-live]')!.textContent).not.toContain('moved');
  press($('.ib-btn:not(.ib-pri)') as HTMLElement);
  expect(count()).toBe('1 selected');
});

test.if(hasDom)('cards a filter hides leave the count: the selection only counts what is drawn', async () => {
  scriptFetch();
  const page = draw();
  await settle();
  press($('[data-board-select]')!);
  press(cardEl('crd_a').querySelector('[data-card-open]')!);
  press(cardEl('crd_d').querySelector('[data-card-open]')!);
  expect(count()).toBe('2 selected');
  page.rerender({ model: { serverSession: 's', cursor: 2, cards: CARDS.filter((c) => c.id !== 'crd_d'), dropped_unseen: 0, seen_seq: 10 } });
  await settle();
  expect(count()).toBe('1 selected');
});
