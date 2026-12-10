/**
 * The Board's bulk move when it does not simply go (board/useBoardSelect.tsx, bulkMove.ts). The failures these guard:
 * an Undo held for an asleep computer shown as a failure (and its "Try again" queueing a second Undo); a linked
 * computer on an older Inbox (no `cards/move`) refusing every bulk move with "Try again" forever; a disk write that
 * failed part way said as "None moved" while some had; the toast counting cards that were already there; picks
 * surviving a trip to All done, or hidden in a folded List group and moved unseen.
 */
import { expect, test } from 'bun:test';
import { act } from 'react';
import type { BoardPageProps } from './board/BoardPage';
import { $, CARDS, LAPTOP, box, card, click, draw, hasDom, held, json, moveTo, net, pickedIds, restorers, useBoardHarness } from './boardSelect.fixtures';

const { BOARD_LAYOUT_COOKIE } = await import('./board/boardLayout');

useBoardHarness();

/** Two of Laptop's cards on the Board, Laptop named. */
function drawLaptop() {
  const far = [card('crd_far1', 'Ledger export', 'todo', { machine: LAPTOP }), card('crd_far2', 'Quarter close', 'todo', { machine: LAPTOP })];
  CARDS.push(...far);
  for (const c of far) net.cards.set(c.id, c);
  restorers.push(() => void CARDS.splice(-2));
  const drawn = draw({ model: { serverSession: 's', cursor: 1, cards: [...CARDS], dropped_unseen: 0, seen_seq: 10 }, machines: { names: new Map([[LAPTOP, 'Laptop']]), linked: [] } as unknown as BoardPageProps['machines'] });
  const caught = () => drawn.redraw({ model: { serverSession: 's', cursor: 2, cards: [...net.cards.values()], dropped_unseen: 0, seen_seq: 10 } });
  return { drawn, caught };
}

async function pickAndMove(ids: string[], column: string) {
  click($('[data-board-select="select"]')!);
  for (const id of ids) click(box(id));
  await moveTo(column);
}

test.if(hasDom)('Undo held for an asleep computer: the clock toast, no failure line, nothing to try again', async () => {
  const { drawn, caught } = drawLaptop();
  await pickAndMove(['crd_far1', 'crd_far2'], 'done');
  caught();
  net.bulk = () => held();
  await act(async () => drawn.toasts.at(-1)!.onUndo!());
  expect($('[role="alert"]')).toBeNull();
  expect(drawn.toasts.at(-1)!.icon).toBe('clock');
  expect(net.writes.length).toBe(2);
});

test.if(hasDom)('a linked computer on an older Inbox (no cards/move): each card’s own move, all sent, the same toast and Undo', async () => {
  const { drawn, caught } = drawLaptop();
  net.bulk = () => json({ error: 'Not a phone route.', code: 'device_route_not_found' }, 404);
  await pickAndMove(['crd_far1', 'crd_far2'], 'done');
  expect(net.writes.map((w) => `${w.kind} ${w.path}`)).toEqual([
    `bulk /api/inbox/m/${LAPTOP}/cards/move`,
    `one /api/inbox/m/${LAPTOP}/cards/crd_far1`,
    `one /api/inbox/m/${LAPTOP}/cards/crd_far2`,
  ]);
  expect($('[role="alert"]')).toBeNull();
  expect(pickedIds()).toEqual([]);
  expect(drawn.changed).toEqual([['crd_far1:done', 'crd_far2:done']]);
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail, typeof toast.onUndo]).toEqual(['Moved to Done', '2 cards', 'function']);
  // Undo, and any later move there, go card by card at once: the older Inbox is not asked for the route again.
  caught();
  await act(async () => toast.onUndo!());
  expect(net.writes.slice(3).map((w) => `${w.kind} ${w.moves[0]!.card}:${w.moves[0]!.column}`)).toEqual(['one crd_far1:todo', 'one crd_far2:todo']);
  expect($('[role="alert"]')).toBeNull();
});

test.if(hasDom)('the older computer’s one-by-one moves: one refused, the line names it and it stays picked', async () => {
  const { drawn } = drawLaptop();
  net.bulk = () => json({ code: 'device_route_not_found' }, 404);
  net.one = (id) => (id === 'crd_far2' ? json({ error: 'No card crd_far2.', code: 'card_not_found' }, 404) : null);
  await pickAndMove(['crd_far1', 'crd_far2'], 'done');
  expect($('[role="alert"]')!.textContent).toBe('1 of the 2 cards moved to Done; “Quarter close” did not. Try again.');
  expect(pickedIds()).toEqual(['crd_far2']);
  expect(drawn.toasts.at(-1)!.detail).toBe('1 card');
});

test.if(hasDom)('a write failed part way (500): the cards are read back, and the line says which moved, not "None"', async () => {
  const drawn = draw();
  net.bulk = (moves) => {
    // The first card's write landed, the second's did not.
    net.cards.set(moves[0]!.card, { ...net.cards.get(moves[0]!.card)!, column: 'done' });
    return json({ error: 'disk full', code: 'internal_error' }, 500);
  };
  await pickAndMove(['crd_dock', 'crd_march'], 'done');
  expect(net.reads.length).toBe(2);
  expect($('[role="alert"]')!.textContent).toBe('1 of the 2 cards moved to Done; “Reconcile March” did not. Try again.');
  expect(drawn.changed).toEqual([['crd_dock:done']]);
  expect(pickedIds()).toEqual(['crd_march']);
  const toast = drawn.toasts.at(-1)!;
  expect([toast.detail, typeof toast.onUndo]).toEqual(['1 card', 'function']);
});

test.if(hasDom)('the toast counts the cards that moved; every pick already there: nothing sent, and the toast says so', async () => {
  const drawn = draw();
  await pickAndMove(['crd_dock', 'crd_march'], 'todo');
  expect(net.writes[0]!.moves).toEqual([{ card: 'crd_dock', column: 'todo' }]);
  expect(drawn.toasts.at(-1)!.detail).toBe('1 card');
  await pickAndMove(['crd_march'], 'todo');
  expect(net.writes.length).toBe(1);
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail, toast.onUndo]).toEqual(['Already in Todo', '1 card', undefined]);
  expect($('[data-board-live]')!.textContent).toBe('');
  expect($('[data-board-select="select"]')).not.toBeNull();
});

test.if(hasDom)('leaving the lanes (All done) or the width (a phone) ends select mode: no pick comes back', () => {
  const drawn = draw();
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  drawn.redraw({ view: 'done' });
  drawn.redraw({ view: 'lanes' });
  expect($('[data-board-select="select"]')).not.toBeNull();
  expect(pickedIds()).toEqual([]);
  click($('[data-board-select="select"]')!);
  click(box('crd_tide'));
  drawn.redraw({ phone: true });
  drawn.redraw({ phone: false });
  expect($('[data-board-select="select"]')).not.toBeNull();
  expect(pickedIds()).toEqual([]);
});

test.if(hasDom)('in the List, a group folded away takes its picks with it: nothing hidden moves', async () => {
  net.stored.set(BOARD_LAYOUT_COOKIE, 'list');
  draw();
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_march'));
  click($('[data-board-list-fold="todo"]')!);
  expect($('[data-board-picked]')!.textContent).toBe('1 selected');
  await moveTo('done');
  expect(net.writes[0]!.moves.map((m) => m.card)).toEqual(['crd_dock']);
});
