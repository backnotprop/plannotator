/**
 * The Board's select mode (board/useBoardSelect.tsx; the Pull requests board's, on the Board): Select turns the cards
 * into checkboxes, ticks go across lanes, Move to sends every pick together, a refusal is one line with the picks kept,
 * and the mode ends after a move with focus on Select and the toast's Undo. The failures these guard: a click in select
 * mode opening the card, a move sent card by card, picks lost on a refusal, focus dropped to the page after the move.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { expectFocusOn } from '../../tests/helpers/focus';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import type { BoardPageProps } from './board/BoardPage';
import type { InboxToastModel } from './components/Toast';

const hasDom = typeof document !== 'undefined';
const { BoardPage } = (hasDom ? await import('./board/BoardPage') : {}) as typeof import('./board/BoardPage');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { BOARD_LAYOUT_COOKIE } = await import('./board/boardLayout');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' };
const OLD = '2026-10-20T09:00:00.000Z';

function card(id: string, title: string, column: InboxCardWire['column'], over: Partial<InboxCardWire> = {}): InboxCardWire {
  const at = OLD;
  return { id, project_id: 'prj_1', title, column, you: null, said: null, threads: [], prs: [], refs: [], agent: CLAUDE, created_at: at, created_by: CLAUDE, moved_at: at, heard_at: at, heard_by: CLAUDE, heard_seq: 5, dropped: null, aside_from: null, idempotency_key: null, notes: null, sent: null, ...over } as InboxCardWire;
}

const CARDS: InboxCardWire[] = [
  card('crd_dock', 'Fix the dock schedule', 'backlog'),
  card('crd_tide', 'Tide table import', 'backlog'),
  card('crd_march', 'Reconcile March', 'todo'),
  card('crd_api', 'Rate limits for fern-api', 'in_progress'),
];

const stored = new Map<string, string>();
let root: Root | null = null;
const restorers: Array<() => void> = [];
/** What the bulk route was sent, and how it answers (a refusal, or each card in its new column). */
let sent: { moves: { card: string; column: string }[] }[] = [];
let refuse: { status: number; code: string; error: string } | null = null;
let paths: string[] = [];

beforeEach(() => {
  stored.clear();
  sent = [];
  paths = [];
  refuse = null;
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  if (!hasDom) return;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://127.0.0.1:1').pathname;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (path.endsWith('/cards/move')) {
      paths.push(path);
      const body = JSON.parse(String(init?.body)) as { moves: { card: string; column: string }[] };
      sent.push({ moves: body.moves });
      if (refuse) return json({ error: refuse.error, code: refuse.code }, refuse.status);
      return json({ cards: body.moves.map((m) => ({ ...CARDS.find((c) => c.id === m.card)!, column: m.column, moved_at: new Date().toISOString() })) });
    }
    if (path === '/api/inbox/sessions') return json({ serverSession: 's', home: '/Users/ada', projects: [] });
    if (path === '/api/inbox/board/intro') return json({ show: false });
    return json({ error: 'not scripted' }, 404);
  }) as typeof fetch;
  restorers.push(() => void (globalThis.fetch = original));
});

afterEach(() => {
  resetStorageBackend();
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  while (restorers.length > 0) restorers.pop()!();
});

function draw(over: Partial<BoardPageProps> = {}) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const drawn = { opened: [] as (string | null)[], toasts: [] as (Omit<InboxToastModel, 'id'> | null)[], changed: [] as string[] };
  const props: BoardPageProps = {
    view: 'lanes',
    mcpCommand: null,
    claimIntro: false,
    model: { serverSession: 's', cursor: 1, cards: CARDS, dropped_unseen: 0, seen_seq: 10 },
    error: null,
    visitLook: 10,
    handled: new Set(),
    projects: [{ id: 'prj_1', key: 'harbor', name: 'harbor', root: '/work/harbor', created_at: OLD, threads: 1, unread: 0 }] as BoardPageProps['projects'],
    defaultProject: 'prj_1',
    home: '/Users/ada',
    phone: false,
    openCard: null,
    onOpenCard: (id) => drawn.opened.push(id),
    rowOf: () => null as InboxListRow | null,
    onView: () => {},
    onMove: async () => null,
    onChanged: (changed) => void (changed && drawn.changed.push(`${changed.id}:${changed.column}`)),
    onSeeDrops: () => {},
    onOpenThread: () => {},
    onCreateThread: () => {},
    onToast: (toast) => void drawn.toasts.push(toast),
    ...over,
  };
  act(() => root!.render(<SidebarProvider><BoardPage {...props} /></SidebarProvider>));
  return drawn;
}

const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const box = (id: string) => $(`.ib-bcard[data-card-id="${id}"] [data-card-open]`)!;
const click = (el: HTMLElement, shiftKey = false) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey })));
const pickedIds = () => $$('.ib-bcard[data-picked]').map((el) => el.dataset.cardId);

async function moveTo(column: string) {
  const trigger = $('[data-board-move]')!;
  act(() => trigger.focus());
  act(() => void trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })));
  click(trigger);
  await wait(20);
  expect($$('[data-board-move-to]').map((el) => el.textContent)).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  click($(`[data-board-move-to="${column}"]`)!);
  await wait(60);
}

test.if(hasDom)('Select turns cards into checkboxes; ticks go across lanes; Move to sends every pick in one move, then the mode ends', async () => {
  const drawn = draw();
  expect($('[role="checkbox"]')).toBeNull();
  click($('[data-board-select="select"]')!);
  expect($('[data-board-select="done"]')!.textContent).toBe('Done');
  expect($$('.ib-bcard [data-card-open][role="checkbox"]').length).toBe(4);
  // Three cards across two lanes; a click on a card picks it and opens nothing.
  click(box('crd_dock'));
  click(box('crd_tide'));
  click($('.ib-bcard[data-card-id="crd_march"]')!);
  expect(drawn.opened).toEqual([]);
  expect(pickedIds()).toEqual(['crd_dock', 'crd_tide', 'crd_march']);
  expect(box('crd_dock').getAttribute('aria-checked')).toBe('true');
  expect(box('crd_api').getAttribute('aria-checked')).toBe('false');
  expect($('[data-board-picked]')!.textContent).toBe('3 selected');
  // The picks' actions take the place of List | Board, the links and New card; Done stays.
  expect($('[data-board-layout-pick]')).toBeNull();
  expect($('[data-board-link]')).toBeNull();
  await moveTo('in_review');
  expect(sent).toEqual([{ moves: ['crd_dock', 'crd_tide', 'crd_march'].map((id) => ({ card: id, column: 'in_review' })) }]);
  expect(drawn.changed).toEqual(['crd_dock:in_review', 'crd_tide:in_review', 'crd_march:in_review']);
  // The mode ends: no boxes, no picks, Select again with the focus, and the toast offers Undo.
  expect($('[role="checkbox"]')).toBeNull();
  expect(pickedIds()).toEqual([]);
  expectFocusOn($('[data-board-select="select"]'), 'Select');
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail, typeof toast.onUndo]).toEqual(['Moved to In review', '3 cards', 'function']);
});

test.if(hasDom)('one card refused: nothing moved, one line says which, and the picks stay', async () => {
  const drawn = draw();
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_march'));
  refuse = { status: 404, code: 'card_not_found', error: 'No card crd_march.' };
  await moveTo('done');
  expect(sent.length).toBe(1);
  expect($('[role="alert"]')!.textContent).toBe('None of the 2 cards moved: “Reconcile March” is no longer on the Board.');
  expect(pickedIds()).toEqual(['crd_dock', 'crd_march']);
  expect($('[data-board-select="done"]')).not.toBeNull();
  expect(drawn.changed).toEqual([]);
  expect(drawn.toasts).toEqual([]);
  // Done leaves the mode: the picks and the line go, focus stays on the button, now Select.
  const done = $('[data-board-select="done"]')!;
  act(() => done.focus());
  click(done);
  expect(pickedIds()).toEqual([]);
  expect($('[role="alert"]')).toBeNull();
  expectFocusOn($('[data-board-select="select"]'), 'Select');
});

test.if(hasDom)('a linked computer’s cards move there together; picks on two computers send nothing, and the line says why', async () => {
  const laptop = 'ibx_01JZ0000000000000000000000';
  const far = [card('crd_far1', 'Ledger export', 'todo', { machine: laptop }), card('crd_far2', 'Quarter close', 'todo', { machine: laptop })];
  CARDS.push(...far);
  restorers.push(() => void CARDS.splice(-2));
  draw({ model: { serverSession: 's', cursor: 1, cards: [...CARDS], dropped_unseen: 0, seen_seq: 10 }, machines: { names: new Map([[laptop, 'Laptop']]), linked: [] } as unknown as BoardPageProps['machines'] });
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_far1'));
  await moveTo('done');
  expect(sent).toEqual([]);
  expect($('[role="alert"]')!.textContent).toBe('None of the 2 cards moved: some are on this computer and some on Laptop. Move each computer’s cards on their own.');
  expect(pickedIds()).toEqual(['crd_dock', 'crd_far1']);
  // Only Laptop's cards: one move, through Laptop's forward.
  click(box('crd_dock'));
  click(box('crd_far2'));
  await moveTo('done');
  expect(paths).toEqual([`/api/inbox/m/${laptop}/cards/move`]);
  expect(sent[0]!.moves).toEqual([
    { card: 'crd_far1', column: 'done' },
    { card: 'crd_far2', column: 'done' },
  ]);
  expect($('[role="alert"]')).toBeNull();
});

test.if(hasDom)('in the List, a shift-click picks the rows between, as on the Pull requests board', async () => {
  stored.set(BOARD_LAYOUT_COOKIE, 'list');
  draw();
  click($('[data-board-select="select"]')!);
  expect($$('[data-board-list] .ib-bcard [role="checkbox"]').length).toBe(4);
  click(box('crd_dock'));
  click(box('crd_api'), true);
  expect(pickedIds()).toEqual(['crd_dock', 'crd_tide', 'crd_march', 'crd_api']);
  click(box('crd_tide'));
  expect($('[data-board-picked]')!.textContent).toBe('3 selected');
  await moveTo('todo');
  expect(sent[0]!.moves.map((m) => m.card)).toEqual(['crd_dock', 'crd_march', 'crd_api']);
});
