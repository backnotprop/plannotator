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
import { $, CARDS, CLAUDE, LAPTOP, OLD, box, card, click, draw, hasDom, held, json, moveTo, net, pickedIds, restorers, useBoardHarness } from './boardSelect.fixtures';

const { BOARD_LAYOUT_COOKIE } = await import('./board/boardLayout');

useBoardHarness();

/** Two of Laptop's cards on the Board, Laptop named; its list's marks (`cards-move`: it takes the bulk route). */
function drawLaptop(marks = ['cards', 'cards-move']) {
  const far = [card('crd_far1', 'Ledger export', 'todo', { machine: LAPTOP }), card('crd_far2', 'Quarter close', 'todo', { machine: LAPTOP })];
  CARDS.push(...far);
  for (const c of far) net.cards.set(c.id, c);
  restorers.push(() => void CARDS.splice(-2));
  const machines = { names: new Map([[LAPTOP, 'Laptop']]), linked: [{ id: LAPTOP, name: 'Laptop', marks }] } as unknown as BoardPageProps['machines'];
  const drawn = draw({ model: { serverSession: 's', cursor: 1, cards: [...CARDS], dropped_unseen: 0, seen_seq: 10 }, machines });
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

test.if(hasDom)('a linked computer on an older Inbox (no cards-move mark): never sent the bulk route; each card’s own move, the same toast and Undo', async () => {
  const { drawn, caught } = drawLaptop(['cards']);
  await pickAndMove(['crd_far1', 'crd_far2'], 'done');
  expect(net.writes.map((w) => `${w.kind} ${w.path}`)).toEqual([`one /api/inbox/m/${LAPTOP}/cards/crd_far1`, `one /api/inbox/m/${LAPTOP}/cards/crd_far2`]);
  expect($('[role="alert"]')).toBeNull();
  expect(pickedIds()).toEqual([]);
  expect(drawn.changed).toEqual([['crd_far1:done', 'crd_far2:done']]);
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail, typeof toast.onUndo]).toEqual(['Moved to Done', '2 cards', 'function']);
  caught();
  await act(async () => toast.onUndo!());
  expect(net.writes.slice(2).map((w) => `${w.kind} ${w.moves[0]!.card}:${w.moves[0]!.column}`)).toEqual(['one crd_far1:todo', 'one crd_far2:todo']);
  expect($('[role="alert"]')).toBeNull();
});

test.if(hasDom)('the older computer asleep: each card’s move held (never a bulk move it would refuse on waking), the clock toast, no line', async () => {
  const { drawn } = drawLaptop(['cards']);
  net.one = () => held();
  await pickAndMove(['crd_far1', 'crd_far2'], 'done');
  expect(net.writes.map((w) => w.kind)).toEqual(['one', 'one']);
  expect($('[role="alert"]')).toBeNull();
  expect(drawn.toasts.at(-1)!.icon).toBe('clock');
  expect(drawn.toasts.at(-1)!.lead).toBe('Waiting for Laptop: this applies when Laptop is back.');
  expect($('[data-board-select="select"]')).not.toBeNull();
});

test.if(hasDom)('one-by-one moves held part way: the held ones are neither moved nor failed; the clock toast says what moved now', async () => {
  const { drawn } = drawLaptop(['cards']);
  net.one = (id) => (id === 'crd_far2' ? held() : null);
  await pickAndMove(['crd_far1', 'crd_far2'], 'done');
  expect($('[role="alert"]')).toBeNull();
  const toast = drawn.toasts.at(-1)!;
  expect([toast.icon, toast.lead, toast.detail]).toEqual(['clock', 'Waiting for Laptop: this applies when Laptop is back.', '1 card moved to Done now']);
  expect($('[data-board-select="select"]')).not.toBeNull();
});

test.if(hasDom)('a computer that answers the bulk route 404 anyway: each card’s own move; one gone, the line keeps why', async () => {
  const { drawn } = drawLaptop();
  net.bulk = () => json({ code: 'device_route_not_found' }, 404);
  net.one = (id) => (id === 'crd_far2' ? json({ error: 'No card crd_far2.', code: 'card_not_found' }, 404) : null);
  await pickAndMove(['crd_far1', 'crd_far2'], 'done');
  expect(net.writes.map((w) => w.kind)).toEqual(['bulk', 'one', 'one']);
  expect($('[role="alert"]')!.textContent).toBe('1 of the 2 cards moved to Done; “Quarter close” is no longer on the Board.');
  expect(pickedIds()).toEqual(['crd_far2']);
  expect(drawn.toasts.at(-1)!.detail).toBe('1 card');
});

test.if(hasDom)('a 500 after every card moved: no failure line, select mode ends, the toast with Undo; the same for Undo', async () => {
  const drawn = draw();
  const landed = (moves: { card: string; column: string }[]) => {
    for (const m of moves) net.cards.set(m.card, { ...net.cards.get(m.card)!, column: m.column as 'done' });
    return json({ error: 'The connection dropped.', code: 'internal_error' }, 500);
  };
  net.bulk = landed;
  await pickAndMove(['crd_dock', 'crd_march'], 'done');
  expect($('[role="alert"]')).toBeNull();
  expect($('[data-board-select="select"]')).not.toBeNull();
  const toast = drawn.toasts.at(-1)!;
  expect([toast.lead, toast.detail, typeof toast.onUndo]).toEqual(['Moved to Done', '2 cards', 'function']);
  drawn.redraw({ model: { serverSession: 's', cursor: 2, cards: [...net.cards.values()], dropped_unseen: 0, seen_seq: 10 } });
  await act(async () => toast.onUndo!());
  expect($('[role="alert"]')).toBeNull();
  expect($('[data-board-live]')!.textContent).toBe('Moved 2 cards back.');
});

test.if(hasDom)('an Undo that fails part way says what is true, with no "Try again"', async () => {
  const drawn = draw();
  await pickAndMove(['crd_dock', 'crd_march'], 'done');
  drawn.redraw({ model: { serverSession: 's', cursor: 2, cards: [...net.cards.values()], dropped_unseen: 0, seen_seq: 10 } });
  net.bulk = (moves) => {
    net.cards.set(moves[0]!.card, { ...net.cards.get(moves[0]!.card)!, column: moves[0]!.column as 'backlog' });
    return json({ error: 'disk full', code: 'internal_error' }, 500);
  };
  await act(async () => drawn.toasts.at(-1)!.onUndo!());
  expect($('[role="alert"]')!.textContent).toBe('1 of the 2 cards moved back; “Reconcile March” did not.');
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

test.if(hasDom)('cards not picked up yet: the one its agent keeps stays picked and is named, the others move', async () => {
  const sent = { at: OLD, to: CLAUDE, thread_id: 'msg_1' };
  const waiting = ['Alpha export', 'Beta totals', 'Gamma rounding'].map((title, i) => card(`crd_w${i}`, title, 'in_progress', { sent, picked_up: false }));
  for (const one of waiting) net.cards.set(one.id, one);
  net.unsend = (id) => (id === 'crd_w1' ? json({ error: 'Take back the later messages of this thread first.', code: 'cannot_take_back' }, 409) : null);
  const drawn = draw({ model: { serverSession: 's', cursor: 1, cards: waiting, dropped_unseen: 0, seen_seq: 10 } });
  click($('[data-board-select="select"]')!);
  for (const one of waiting) click(box(one.id));
  await moveTo('in_review');
  expect(net.writes.filter((w) => w.kind === 'bulk').map((w) => w.moves.map((m) => m.card))).toEqual([['crd_w0', 'crd_w2']]);
  expect(net.cards.get('crd_w1')!.sent).toEqual(sent);
  expect($('[role="alert"]')!.textContent).toBe('“Beta totals” did not move. Take back the later messages of this thread first.');
  expect(pickedIds()).toEqual(['crd_w1']);
  expect(drawn.toasts.at(-1)).toMatchObject({ lead: 'Moved to In review', detail: '2 cards' });
});
