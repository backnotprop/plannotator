/**
 * The Board's select mode (board/useBoardSelect.tsx; the Pull requests board's, on the Board): Select turns the cards
 * into checkboxes, ticks go across lanes, Move to sends every pick together, a refusal is one line with the picks kept,
 * and the mode ends after a move with focus on Select and the toast's Undo. The failures these guard: a click in select
 * mode opening the card, a move sent card by card, the answered cards handed to the window one by one (a Board read
 * each), picks lost on a refusal, focus dropped to the page after the move.
 */
import { expect, test } from 'bun:test';
import { expectFocusOn } from '../../tests/helpers/focus';
import { act } from 'react';
import type { BoardPageProps } from './board/BoardPage';
import { $, $$, CARDS, LAPTOP, box, card, click, draw, hasDom, moveTo, net, pickedIds, restorers, useBoardHarness } from './boardSelect.fixtures';

const { BOARD_LAYOUT_COOKIE } = await import('./board/boardLayout');

useBoardHarness();
const bulkSent = () => net.writes.filter((w) => w.kind === 'bulk').map((w) => w.moves);

test.if(hasDom)('Select turns cards into checkboxes; ticks go across lanes; Move to sends every pick in one move, then the mode ends', async () => {
  const drawn = draw();
  expect($('[role="checkbox"]')).toBeNull();
  click($('[data-board-select="select"]')!);
  expect($('[data-board-select="done"]')!.textContent).toBe('Cancel');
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
  // The picks' actions take the place of List | Board, the links and New card; Cancel stays.
  expect($('[data-board-layout-pick]')).toBeNull();
  expect($('[data-board-link]')).toBeNull();
  await moveTo('in_review');
  expect(bulkSent()).toEqual([['crd_dock', 'crd_tide', 'crd_march'].map((id) => ({ card: id, column: 'in_review' }))]);
  // The window gets the three answered cards in one call (one update, one Board read), never one call per card.
  expect(drawn.changed).toEqual([['crd_dock:in_review', 'crd_tide:in_review', 'crd_march:in_review']]);
  // The mode ends: no boxes, no picks, Select again with the focus, and the toast offers Undo.
  expect($('[role="checkbox"]')).toBeNull();
  expect(pickedIds()).toEqual([]);
  expectFocusOn($('[data-board-select="select"]'), 'Select');
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail, typeof toast.onUndo]).toEqual(['Moved to In review', '3 cards', 'function']);
  // The toast says it (its own live region): the Board's stays quiet, so a screen reader hears it once.
  expect($('[data-board-live]')!.textContent).toBe('');
  // Undo (the window has the moved cards): the three back in one move, handed over in one call.
  drawn.redraw({ model: { serverSession: 's', cursor: 2, cards: [...net.cards.values()], dropped_unseen: 0, seen_seq: 10 } });
  await act(async () => toast.onUndo!());
  expect(bulkSent()[1]).toEqual([
    { card: 'crd_dock', column: 'backlog' },
    { card: 'crd_tide', column: 'backlog' },
    { card: 'crd_march', column: 'todo' },
  ]);
  expect(drawn.changed.length).toBe(2);
});

test.if(hasDom)('one card refused: nothing moved, one line says which, and the picks stay', async () => {
  const drawn = draw();
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_march'));
  net.bulk = () => new Response(JSON.stringify({ error: 'No card crd_march.', code: 'card_not_found' }), { status: 404 });
  await moveTo('done');
  expect(net.writes.length).toBe(1);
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
  const far = [card('crd_far1', 'Ledger export', 'todo', { machine: LAPTOP }), card('crd_far2', 'Quarter close', 'todo', { machine: LAPTOP })];
  CARDS.push(...far);
  for (const c of far) net.cards.set(c.id, c);
  restorers.push(() => void CARDS.splice(-2));
  draw({ model: { serverSession: 's', cursor: 1, cards: [...CARDS], dropped_unseen: 0, seen_seq: 10 }, machines: { names: new Map([[LAPTOP, 'Laptop']]), linked: [{ id: LAPTOP, name: 'Laptop', marks: ['cards', 'cards-move'] }] } as unknown as BoardPageProps['machines'] });
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_far1'));
  await moveTo('done');
  expect(net.writes).toEqual([]);
  expect($('[role="alert"]')!.textContent).toBe('None of the 2 cards moved: some are on this computer and some on Laptop. Move each computer’s cards on their own.');
  expect(pickedIds()).toEqual(['crd_dock', 'crd_far1']);
  // Only Laptop's cards: one move, through Laptop's forward.
  click(box('crd_dock'));
  click(box('crd_far2'));
  await moveTo('done');
  expect(net.writes.map((w) => w.path)).toEqual([`/api/inbox/m/${LAPTOP}/cards/move`]);
  expect(bulkSent()[0]).toEqual([
    { card: 'crd_far1', column: 'done' },
    { card: 'crd_far2', column: 'done' },
  ]);
  expect($('[role="alert"]')).toBeNull();
});

test.if(hasDom)('in the List, a shift-click picks the rows between, as on the Pull requests board', async () => {
  net.stored.set(BOARD_LAYOUT_COOKIE, 'list');
  draw();
  click($('[data-board-select="select"]')!);
  expect($$('[data-board-list] .ib-bcard [role="checkbox"]').length).toBe(4);
  click(box('crd_dock'));
  click(box('crd_api'), true);
  expect(pickedIds()).toEqual(['crd_dock', 'crd_tide', 'crd_march', 'crd_api']);
  click(box('crd_tide'));
  expect($('[data-board-picked]')!.textContent).toBe('3 selected');
  await moveTo('todo');
  // Reconcile March is in Todo already: it is not sent.
  expect(bulkSent()[0]!.map((m) => m.card)).toEqual(['crd_dock', 'crd_api']);
});
