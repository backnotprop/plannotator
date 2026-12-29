/**
 * The Board select mode's DOM tests' harness (boardSelect*.test.tsx): made-up cards, a scripted server for the bulk
 * route, each card's own route and its read, and a drawn BoardPage. `useBoardHarness()` registers the set-up and the
 * clean-up in the calling test file; the fetch stub and the storage backend are restored after each test.
 */
import { afterEach, beforeEach, expect } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxBoardColumnsWire, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import type { BoardPageProps } from './board/BoardPage';
import type { InboxToastModel } from './components/Toast';
import { inboxUrl } from './inboxUrl';
import { toastWindow } from './toastWindow.fixtures';

export const hasDom = typeof document !== 'undefined';
const { BoardPage } = (hasDom ? await import('./board/BoardPage') : {}) as typeof import('./board/BoardPage');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

export const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' };
export const OLD = '2026-10-20T09:00:00.000Z';
export const LAPTOP = 'ibx_01JZ0000000000000000000000';

export function card(id: string, title: string, column: InboxCardWire['column'], over: Partial<InboxCardWire> = {}): InboxCardWire {
  const at = OLD;
  return { id, project_id: 'prj_1', title, column, you: null, said: null, threads: [], prs: [], refs: [], agent: CLAUDE, created_at: at, created_by: CLAUDE, moved_at: at, heard_at: at, heard_by: CLAUDE, heard_seq: 5, dropped: null, aside_from: null, idempotency_key: null, notes: null, sent: null, ...over } as InboxCardWire;
}

export const CARDS: InboxCardWire[] = [
  card('crd_dock', 'Fix the dock schedule', 'backlog'),
  card('crd_tide', 'Tide table import', 'backlog'),
  card('crd_march', 'Reconcile March', 'todo'),
  card('crd_api', 'Rate limits for fern-api', 'in_progress'),
];

type Answer = Response | null;
/** The scripted server: what each route was sent, and a way to answer it otherwise (null: the default answer). */
export const net = {
  stored: new Map<string, string>(),
  /** Every card write: `bulk` (cards/move) or `one` (cards/:id), its path, and what it asked. */
  writes: [] as { kind: 'bulk' | 'one' | 'unsend'; path: string; moves: { card: string; column: string }[] }[],
  reads: [] as string[],
  bulk: null as null | ((moves: { card: string; column: string }[]) => Answer),
  one: null as null | ((id: string, column: string) => Answer),
  /** Take back: null puts the card back in Todo. */
  unsend: null as null | ((id: string) => Answer),
  /** The server's cards: the default answers move them here, and a read answers them. */
  cards: new Map<string, InboxCardWire>(),
  /** The Board's columns (board/boardColumns.tsx): each write to `/board/columns` or `/board/columns/place`, and what it saved. */
  columnWrites: [] as { route: string; body: Record<string, any> }[],
  board: null as InboxBoardColumnsWire | null,
};

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** A write held for an asleep linked computer (202 from the outbox). */
export const held = () =>
  json({ outbox: { key: 'k', machine: LAPTOP, route: 'cards/move', state: 'queued', queued_at: OLD, settled_at: null, status: null, answer: null, notice: null, dismissed: false }, machine: { id: LAPTOP, name: 'Laptop', state: 'offline' } }, 202);

let root: Root | null = null;
let shown: ReturnType<typeof toastWindow> | null = null;
export const windowToasts = () => shown!.toasts;
export const restorers: Array<() => void> = [];

export function useBoardHarness() {
  beforeEach(() => {
    net.stored.clear();
    net.writes = [];
    net.reads = [];
    net.bulk = null;
    net.one = null;
    net.unsend = null;
    net.cards = new Map(CARDS.map((c) => [c.id, c]));
    net.columnWrites = [];
    net.board = null;
    setStorageBackend({ getItem: (key) => net.stored.get(key) ?? null, setItem: (key, value) => void net.stored.set(key, value), removeItem: (key) => void net.stored.delete(key) });
    if (!hasDom) return;
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://127.0.0.1:1').pathname;
      const route = path.replace(/^\/api\/inbox(\/m\/ibx_[^/]+)?/, '');
      const moved = (id: string, column: string) => {
        const next = { ...net.cards.get(id)!, column, moved_at: new Date().toISOString() } as InboxCardWire;
        net.cards.set(id, next);
        return next;
      };
      if (route === '/cards/move') {
        const moves = (JSON.parse(String(init?.body)) as { moves: { card: string; column: string }[] }).moves;
        net.writes.push({ kind: 'bulk', path, moves });
        return net.bulk?.(moves) ?? json({ cards: moves.map((m) => moved(m.card, m.column)) });
      }
      const one = /^\/cards\/(crd_[^/]+)$/.exec(route);
      if (one && init?.method === 'POST') {
        const { op, column } = JSON.parse(String(init.body)) as { op: string; column: string };
        if (op === 'unsend') {
          net.writes.push({ kind: 'unsend', path, moves: [] });
          const back = net.unsend?.(one[1]!);
          if (back) return back;
          net.cards.set(one[1]!, { ...net.cards.get(one[1]!)!, sent: null, column: 'todo' });
          return json({ card: net.cards.get(one[1]!) });
        }
        net.writes.push({ kind: 'one', path, moves: [{ card: one[1]!, column }] });
        return net.one?.(one[1]!, column) ?? json({ card: moved(one[1]!, column) });
      }
      if (one) {
        net.reads.push(path);
        return json({ card: net.cards.get(one[1]!), history: [] });
      }
      if (route === '/board/columns' || route === '/board/columns/place') {
        const body = JSON.parse(String(init?.body)) as Record<string, any>;
        net.columnWrites.push({ route, body });
        const was = net.board ?? { rev: 0, columns: [], placed: {} };
        // A column deleted elsewhere: nothing placed, the columns now (the server's `gone`).
        if (route === '/board/columns/place' && net.board && !net.board.columns.some((c) => c.id === body.lane)) return json({ board_columns: net.board, gone: true });
        // An editor's change made before another window's: nothing saved, the columns now (the server's `stale`).
        if (route === '/board/columns' && net.board && typeof body.rev === 'number' && body.rev < net.board.rev) return json({ board_columns: net.board, stale: true });
        const placed = { ...was.placed };
        if (route === '/board/columns/place') for (const id of body.cards as string[]) placed[id] = { lane: body.lane, at: net.cards.get(id)!.moved_at };
        net.board = { rev: was.rev + 1, columns: route === '/board/columns' ? body.columns : was.columns, placed: route === '/board/columns' ? (body.placed ?? was.placed) : placed };
        return json({ board_columns: net.board });
      }
      if (path === inboxUrl('/sessions')) return json({ serverSession: 's', home: '/Users/ada', projects: [] });
      if (path === inboxUrl('/board/intro')) return json({ show: false });
      return json({ error: 'not scripted' }, 404);
    }) as typeof fetch;
    restorers.push(() => void (globalThis.fetch = original));
  });

  afterEach(() => {
    resetStorageBackend();
    if (!hasDom) return;
    act(() => root?.unmount());
    shown?.stop();
    shown = null;
    root = null;
    document.body.innerHTML = '';
    while (restorers.length > 0) restorers.pop()!();
  });
}

export interface Drawn {
  opened: (string | null)[];
  toasts: (Omit<InboxToastModel, 'id'> | null)[];
  /** Each `onChanged` call: the cards it carried, as `id:column`. */
  changed: string[][];
  /** Draw again with other props (a page change, a phone's width). */
  redraw: (over: Partial<BoardPageProps>) => void;
}

export function draw(over: Partial<BoardPageProps> = {}): Drawn {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  shown = toastWindow();
  const drawn: Drawn = { opened: [], toasts: [], changed: [], redraw: () => {} };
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
    onChanged: (changed) => void (changed && drawn.changed.push(('id' in changed ? [changed] : [...changed]).map((c) => `${c.id}:${c.column}`))),
    onSeeDrops: () => {},
    onOpenThread: () => {},
    onToast: (toast, id) => {
      drawn.toasts.push(toast);
      return shown?.onToast(toast, id);
    },
    ...over,
  };
  const render = (next: BoardPageProps) => act(() => root!.render(<SidebarProvider><BoardPage {...next} /></SidebarProvider>));
  render(props);
  drawn.redraw = (more) => render({ ...props, ...more });
  return drawn;
}

export const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
export const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
export const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
export const box = (id: string) => $(`.ib-bcard[data-card-id="${id}"] [data-card-open]`)!;
export const click = (el: HTMLElement, shiftKey = false) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey })));
export const pickedIds = () => $$('.ib-bcard[data-picked]').map((el) => el.dataset.cardId);

export async function moveTo(column: string) {
  const trigger = $('[data-board-move]')!;
  act(() => trigger.focus());
  act(() => void trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })));
  click(trigger);
  await wait(20);
  expect($$('[data-board-move-to]').map((el) => el.textContent)).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  click($(`[data-board-move-to="${column}"]`)!);
  await wait(60);
}
