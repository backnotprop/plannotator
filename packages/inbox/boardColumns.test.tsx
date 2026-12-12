/**
 * The Board with the person's columns (board/boardColumns.tsx, BoardLanes.tsx, the menus): the lanes, the List and
 * select mode's Move to drawn from `board_columns` in the person's order, a card in its column or the first of its
 * state, and a move to a column that is not the first of its state sending the state, then the column. The failures
 * these guard: a Board that never changed its columns drawing or writing anything new; a placed card shown in the
 * wrong column; Move to still listing the five; a move between two columns of one state doing nothing; an Undo
 * (one card or many) that lands a card in the first column of its state instead of its own; a column deleted in
 * another window failing every try; a placement that failed told as done; words naming the state, not the column.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import type { InboxBoardColumnsWire, InboxCardWire } from '@plannotator/core/inbox-types';
import { $, $$, CARDS, box, click, draw, hasDom, net, restorers, useBoardHarness, wait, type Drawn } from './boardSelect.fixtures';

const { BOARD_LAYOUT_COOKIE } = await import('./board/boardLayout');

useBoardHarness();

const DELIVERY: InboxBoardColumnsWire = {
  rev: 3,
  columns: [
    { id: 'backlog', name: 'Backlog', color: 'grey', counts_as: 'backlog' },
    { id: 'todo', name: 'Approved', color: 'blue', counts_as: 'todo' },
    { id: 'col_spec', name: 'Specification', color: 'blue', counts_as: 'in_progress' },
    { id: 'col_impl', name: 'Implementation', color: 'amber', counts_as: 'in_progress' },
    { id: 'in_review', name: 'Review', color: 'amber', counts_as: 'in_review' },
    { id: 'col_stage', name: 'Staging', color: 'red', counts_as: 'in_review' },
    { id: 'done', name: 'Done', color: 'green', counts_as: 'done' },
  ],
  placed: {},
};

/** The model with the delivery columns, the rate-limits card placed in Implementation. */
function model(placed: InboxBoardColumnsWire['placed'] = { crd_api: { lane: 'col_impl', at: CARDS[3]!.moved_at } }) {
  // The scripted server holds the same, so its answers come after this read.
  net.board = { ...DELIVERY, placed };
  return { serverSession: 's', cursor: 1, cards: [...net.cards.values()], dropped_unseen: 0, seen_seq: 10, board_columns: net.board };
}

/** The window's own move, as App's: the card in its new state, a new moved_at. */
async function onMove(card: InboxCardWire, change: { op: string; column?: InboxCardWire['column'] }) {
  const next = { ...card, column: change.column ?? card.column, moved_at: new Date(Date.now() + 1000).toISOString() } as InboxCardWire;
  net.cards.set(card.id, next);
  return next;
}

const laneNames = () => $$('.ib-lane .ib-lane-l').map((el) => el.textContent);
const laneOf = (id: string) => $(`.ib-bcard[data-card-id="${id}"]`)?.closest<HTMLElement>('[data-lane]')?.dataset.lane;

async function openMenu(trigger: HTMLElement) {
  act(() => trigger.focus());
  act(() => void trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })));
  click(trigger);
  await wait(20);
}

test.if(hasDom)('a Board that never changed its columns: the five lanes as before, and a move writes nothing new', async () => {
  draw({ onMove });
  expect(laneNames()).toEqual(['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  expect($$('[data-lane]').map((el) => el.dataset.lane)).toEqual(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
  expect($('[data-counts-as]')).toBeNull();
  expect(laneOf('crd_api')).toBe('in_progress');
  // A drag to In progress: the card's own move, and nothing to place (it lands in the first column of its state).
  const transfer = { effectAllowed: '', dropEffect: '', setData() {} };
  const drag = (type: string) => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: transfer });
  act(() => void $('.ib-bcard[data-card-id="crd_march"]')!.dispatchEvent(drag('dragstart')));
  act(() => void $('[data-lane="in_progress"]')!.dispatchEvent(drag('drop')));
  await wait(20);
  expect(net.cards.get('crd_march')!.column).toBe('in_progress');
  expect(net.columnWrites).toEqual([]);
});

test.if(hasDom)('the person’s columns: names and colours in their order, a placed card in its column, another in the first of its state', () => {
  const card = { ...CARDS[2]!, id: 'crd_spec', title: 'Spec the import', column: 'in_progress' as const };
  net.cards.set(card.id, card);
  draw({ model: model(), onMove });
  expect(laneNames()).toEqual(DELIVERY.columns.map((c) => c.name));
  expect(laneOf('crd_api')).toBe('col_impl');
  expect(laneOf('crd_spec')).toBe('col_spec');
  // The heading keeps its state's mark, in the person's colour.
  const mark = $('[data-lane="col_stage"] .ib-smark')!;
  expect([mark.dataset.col, mark.dataset.tone]).toEqual(['in_review', 'red']);
  expect($('[data-lane="col_impl"]')!.dataset.countsAs).toBe('in_progress');
  // An empty column of a state with two says only that it is empty.
  expect($('[data-lane="col_stage"] .ib-lane-empty')!.textContent).toBe('Nothing here.');
});

test.if(hasDom)('a placement older than the card’s last move (an agent moved it since) lands it in the first column of its state', () => {
  draw({ model: model({ crd_api: { lane: 'col_impl', at: '2026-10-01T00:00:00.000Z' } }), onMove });
  expect(laneOf('crd_api')).toBe('col_spec');
});

test.if(hasDom)('the card menu lists the person’s columns; one of the same state places the card without a state move', async () => {
  draw({ model: model(), onMove });
  const button = box('crd_api');
  act(() => void button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
  await wait(20);
  expect($$('[data-card-menu-to]').map((el) => el.textContent)).toEqual(DELIVERY.columns.map((c) => c.name));
  expect($('[data-card-menu-to="col_impl"]')!.getAttribute('aria-checked')).toBe('true');
  click($('[data-card-menu-to="col_spec"]')!);
  await wait(40);
  expect(net.cards.get('crd_api')!.column).toBe('in_progress');
  expect(net.columnWrites).toEqual([{ route: '/board/columns/place', body: { cards: ['crd_api'], lane: 'col_spec' } }]);
  expect(laneOf('crd_api')).toBe('col_spec');
  expect($('[data-board-live]')!.textContent).toBe('Moved “Rate limits for fern-api” to Specification.');
});

test.if(hasDom)('Move to lists the person’s columns; Staging moves the picks to In review, then puts them there', async () => {
  const drawn = draw({ model: model(), onMove });
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_api'));
  await openMenu($('[data-board-move]')!);
  expect($$('[data-board-move-to]').map((el) => el.textContent)).toEqual(DELIVERY.columns.map((c) => c.name));
  click($('[data-board-move-to="col_stage"]')!);
  await wait(60);
  expect(net.writes.map((w) => w.moves)).toEqual([[{ card: 'crd_dock', column: 'in_review' }, { card: 'crd_api', column: 'in_review' }]]);
  expect(net.columnWrites).toEqual([{ route: '/board/columns/place', body: { cards: ['crd_dock', 'crd_api'], lane: 'col_stage' } }]);
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail, typeof toast.onUndo]).toEqual(['Moved to Staging', '2 cards', 'function']);
});

test.if(hasDom)('the List view groups by the person’s columns, Done’s folded; a row’s mark and name are its column’s', () => {
  net.stored.set(BOARD_LAYOUT_COOKIE, 'list');
  draw({ model: model(), onMove });
  expect($$('[data-list-group]').map((el) => el.dataset.listGroup)).toEqual(DELIVERY.columns.map((c) => c.id));
  const row = $('.ib-brow[data-card-id="crd_api"]')!;
  expect(row.closest<HTMLElement>('[data-list-group]')!.dataset.listGroup).toBe('col_impl');
  expect($('[data-board-list-fold="done"], [data-board-list-empty="done"]')).not.toBeNull();
  // The row's mark has the group heading's colour (Implementation's amber, not In progress's own), its label the name.
  expect(row.querySelector<HTMLElement>('.ib-smark')!.dataset.tone).toBe('amber');
  expect(row.querySelector('[data-card-open]')!.getAttribute('aria-label')).toContain('. Implementation');
});

/** The window's read after a write (App's): the server's cards and columns now. */
const fresh = (drawn: Drawn) =>
  drawn.redraw({ model: { serverSession: 's', cursor: 2, cards: [...net.cards.values()], dropped_unseen: 0, seen_seq: 10, board_columns: net.board! } });

/** A card in Staging (the second In review column). */
function staged() {
  const card = { ...CARDS[0]!, id: 'crd_stage', title: 'Export to CSV', column: 'in_review' as const };
  net.cards.set(card.id, card);
  return model({ crd_stage: { lane: 'col_stage', at: card.moved_at } });
}

async function menuTo(id: string, lane: string) {
  act(() => void box(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
  await wait(20);
  click($(`[data-card-menu-to="${lane}"]`)!);
  await wait(40);
}

test.if(hasDom)('Undo of a card menu’s move puts the card back in its own column, not the first of its state', async () => {
  const drawn = draw({ model: staged(), onMove });
  expect(laneOf('crd_stage')).toBe('col_stage');
  expect(box('crd_stage').getAttribute('aria-label')).toContain('. Staging');
  await menuTo('crd_stage', 'done');
  fresh(drawn);
  expect(laneOf('crd_stage')).toBe('done');
  const toast = drawn.toasts.at(-1)!;
  expect(toast.lead).toBe('Done');
  await act(async () => toast.onUndo!());
  await wait(40);
  fresh(drawn);
  expect(net.cards.get('crd_stage')!.column).toBe('in_review');
  expect(net.columnWrites.at(-1)).toEqual({ route: '/board/columns/place', body: { cards: ['crd_stage'], lane: 'col_stage' } });
  expect(laneOf('crd_stage')).toBe('col_stage');
  expect($('[data-board-live]')!.textContent).toBe('Moved “Export to CSV” to Staging.');
});

test.if(hasDom)('an Undo whose column was deleted since says where the card is now, not the column it left', async () => {
  const drawn = draw({ model: staged(), onMove });
  await menuTo('crd_stage', 'done');
  fresh(drawn);
  net.board = { ...net.board!, rev: 9, columns: DELIVERY.columns.filter((c) => c.id !== 'col_stage') };
  await act(async () => drawn.toasts.at(-1)!.onUndo!());
  await wait(40);
  expect(net.cards.get('crd_stage')!.column).toBe('in_review');
  expect($('[data-board-live]')!.textContent).toBe('Staging is gone, so “Export to CSV” moved to Review.');
});

test.if(hasDom)('Undo of a Cancel from the card menu puts the card back in its own column', async () => {
  // The server's drop and restore, as App's: restore puts the card back in the state it was in.
  const drop = (card: InboxCardWire, change: { op: string; column?: InboxCardWire['column'] }) =>
    onMove(card, { op: change.op, column: change.op === 'drop' ? 'dropped' : change.op === 'restore' ? 'in_review' : change.column });
  const drawn = draw({ model: staged(), onMove: drop });
  act(() => void box('crd_stage').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
  await wait(20);
  click($('[data-card-menu-action="drop"]')!);
  expect(drawn.opened.at(-1)).toBe('crd_stage');
  drawn.redraw({ openCard: 'crd_stage' });
  await wait(20);
  const reason = $('[data-drop-reason]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(reason, 'Folded into the plan');
    reason.dispatchEvent(new Event('input', { bubbles: true }));
  });
  click($('[data-drop-confirm]')!);
  await wait(40);
  expect(net.cards.get('crd_stage')!.column).toBe('dropped');
  drawn.redraw({ model: { serverSession: 's', cursor: 2, cards: [...net.cards.values()], dropped_unseen: 0, seen_seq: 10, board_columns: net.board! }, openCard: null });
  await act(async () => drawn.toasts.at(-1)!.onUndo!());
  await wait(40);
  fresh(drawn);
  expect(net.columnWrites.at(-1)).toEqual({ route: '/board/columns/place', body: { cards: ['crd_stage'], lane: 'col_stage' } });
  expect(laneOf('crd_stage')).toBe('col_stage');
  expect($('[data-board-live]')!.textContent).toBe('Restored “Export to CSV” to Staging.');
});

test.if(hasDom)('a bulk Undo puts each card back in its own column', async () => {
  const drawn = draw({ model: staged(), onMove });
  click($('[data-board-select="select"]')!);
  click(box('crd_stage'));
  click(box('crd_dock'));
  await openMenu($('[data-board-move]')!);
  click($('[data-board-move-to="done"]')!);
  await wait(60);
  // Done is the first (only) column of its state: no placement.
  expect(net.columnWrites).toEqual([]);
  fresh(drawn);
  await act(async () => drawn.toasts.at(-1)!.onUndo!());
  await wait(60);
  fresh(drawn);
  expect([net.cards.get('crd_stage')!.column, net.cards.get('crd_dock')!.column]).toEqual(['in_review', 'backlog']);
  // Only Staging needs a write: Backlog is where a Backlog card lands anyway.
  expect(net.columnWrites).toEqual([{ route: '/board/columns/place', body: { cards: ['crd_stage'], lane: 'col_stage' } }]);
  expect(laneOf('crd_stage')).toBe('col_stage');
});

test.if(hasDom)('a column deleted in another window: the move reads the columns again, lands in the first of the state and says so', async () => {
  const drawn = draw({ model: model(), onMove });
  // Another window deleted Staging: the server has the six.
  net.board = { ...net.board!, rev: 9, columns: DELIVERY.columns.filter((c) => c.id !== 'col_stage') };
  await menuTo('crd_march', 'col_stage');
  expect(net.cards.get('crd_march')!.column).toBe('in_review');
  expect(net.columnWrites.map((w) => w.body.lane)).toEqual(['col_stage', 'in_review']);
  // The columns came back with the refusal: Staging is gone before any read.
  expect(laneNames()).not.toContain('Staging');
  fresh(drawn);
  expect(laneOf('crd_march')).toBe('in_review');
  expect($('[data-board-live]')!.textContent).toBe('Staging is gone, so “Reconcile March” moved to Review.');
  // Bulk says the same, and its toast names where the cards are.
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  await openMenu($('[data-board-move]')!);
  // Another window deletes Implementation while the menu is open.
  net.board = { ...net.board!, rev: 10, columns: DELIVERY.columns.filter((c) => c.id !== 'col_impl') };
  click($('[data-board-move-to="col_impl"]')!);
  await wait(60);
  expect(drawn.toasts.at(-1)!.lead).toBe('Moved to Specification');
  expect($('[data-board-live]')!.textContent).toBe('Implementation is gone, so 1 card moved to Specification.');
});

test.if(hasDom)('a state move whose column did not take the card says where it is, and bulk names the column it is in', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes('/board/columns/place') ? new Response('{"error":"No.","code":"internal_error"}', { status: 500 }) : original(input, init)) as typeof fetch;
  restorers.push(() => void (globalThis.fetch = original));
  const drawn = draw({ model: model(), onMove });
  await menuTo('crd_march', 'col_stage');
  expect($('.ib-bfail')!.textContent).toBe('“Reconcile March” moved to Review, not Staging. Try again.');
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  await openMenu($('[data-board-move]')!);
  click($('[data-board-move-to="col_stage"]')!);
  await wait(60);
  expect(drawn.toasts.at(-1)!.lead).toBe('Moved to Review');
  expect($('.ib-bfail')!.textContent).toBe('1 card did not go to Staging: 1 card moved to Review.');
});
