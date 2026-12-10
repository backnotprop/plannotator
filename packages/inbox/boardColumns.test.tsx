/**
 * The Board with the person's columns (board/boardColumns.tsx, BoardLanes.tsx, the menus): the lanes, the List and
 * select mode's Move to drawn from `board_columns` in the person's order, a card in its column or the first of its
 * state, and a move to a column that is not the first of its state sending the state, then the column. The failures
 * these guard: a Board that never changed its columns drawing or writing anything new; a placed card shown in the
 * wrong column; Move to still listing the five; a move between two columns of one state doing nothing.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import type { InboxBoardColumnsWire, InboxCardWire } from '@plannotator/core/inbox-types';
import { $, $$, CARDS, box, click, draw, hasDom, net, useBoardHarness, wait } from './boardSelect.fixtures';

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

test.if(hasDom)('the List view groups by the person’s columns, Done’s folded', () => {
  net.stored.set(BOARD_LAYOUT_COOKIE, 'list');
  draw({ model: model(), onMove });
  expect($$('[data-list-group]').map((el) => el.dataset.listGroup)).toEqual(DELIVERY.columns.map((c) => c.id));
  expect($('.ib-brow[data-card-id="crd_api"]')!.closest<HTMLElement>('[data-list-group]')!.dataset.listGroup).toBe('col_impl');
  expect($('[data-board-list-fold="done"], [data-board-list-empty="done"]')).not.toBeNull();
});
