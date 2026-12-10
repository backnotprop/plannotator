/**
 * The bulk move's rules (bulkMove.ts): the range a shift-click picks, which cards Undo puts back, and Undo sending
 * nothing once one card moved on. The failures these guard: Undo pulling a card out of where an agent moved it since,
 * Undo "moving back" a card the move never changed, and a shift-click picking cards off screen order.
 */
import { expect, test } from 'bun:test';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { InboxApiError } from '../api';
import { bulkMoveFailed, bulkMovePartial, bulkMoveRefusal, bulkMoved, bulkUndoPlan, pickCards } from './bulkMove';

const card = (id: string, column: InboxCardWire['column'], moved_at = '2026-12-09T10:00:00.000Z') => ({ id, title: id, column, moved_at }) as InboxCardWire;

test('a click flips one card; a shift-click picks every card from the last one clicked, in the order on screen', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  expect([...pickCards(new Set(), order, null, 'b', false)]).toEqual(['b']);
  expect([...pickCards(new Set(['b']), order, 'b', 'b', false)]).toEqual([]);
  expect([...pickCards(new Set(['b']), order, 'b', 'd', true)].sort()).toEqual(['b', 'c', 'd']);
  expect([...pickCards(new Set(['e']), order, 'e', 'c', true)].sort()).toEqual(['c', 'd', 'e']);
  // No last click (or one no longer on screen): a shift-click flips the one card.
  expect([...pickCards(new Set(), order, 'gone', 'c', true)]).toEqual(['c']);
});

test('Undo puts back only the cards the move changed, each to its own column', () => {
  const before = [card('a', 'backlog'), card('b', 'todo'), card('c', 'in_review')];
  const after = [card('a', 'in_review', 'T1'), card('b', 'in_review', 'T1'), card('c', 'in_review')];
  const moved = bulkMoved(before, after);
  expect(moved.map((m) => m.was.id)).toEqual(['a', 'b']);
  expect(bulkUndoPlan(moved, after)).toEqual({
    moves: [
      { card: 'a', column: 'backlog' },
      { card: 'b', column: 'todo' },
    ],
  });
});

test('one card moved on since (an agent, or the person elsewhere): Undo sends nothing and names it', () => {
  const before = [card('a', 'backlog'), card('b', 'todo')];
  const after = [card('a', 'done', 'T1'), card('b', 'done', 'T1')];
  const moved = bulkMoved(before, after);
  const plan = bulkUndoPlan(moved, [card('a', 'done', 'T1'), card('b', 'in_progress', 'T2')]);
  expect('since' in plan && plan.since.id).toBe('b');
  expect('since' in bulkUndoPlan(moved, [card('a', 'done', 'T1')])).toBe(true);
});

test('the failure line: the card the refusal names, else Try again', () => {
  const picks = [card('crd_a', 'todo'), card('crd_b', 'todo')];
  expect(bulkMoveFailed(picks, new InboxApiError(404, 'card_not_found', 'No card crd_b.'))).toBe('None of the 2 cards moved: “crd_b” is no longer on the Board.');
  expect(bulkMoveFailed(picks, new Error('offline'))).toBe('None of the 2 cards moved. Try again.');
  expect(bulkMoveFailed([picks[0]!], new Error('offline'))).toBe('“crd_a” did not move. Try again.');
  // One pick, gone: its title once.
  expect(bulkMoveFailed([picks[1]!], new InboxApiError(404, 'card_not_found', 'No card crd_b.'))).toBe('“crd_b” is no longer on the Board.');
});

test('picks on three computers: the line names all three', () => {
  const at = (id: string, machine: string | null) => ({ ...card(id, 'todo'), machine }) as InboxCardWire;
  const names = new Map([
    ['ibx_laptop', 'Laptop'],
    ['ibx_studio', 'Studio'],
  ]);
  expect(bulkMoveRefusal([at('a', null), at('b', 'ibx_laptop'), at('c', 'ibx_studio')], names)).toBe(
    'None of the 3 cards moved: some are on this computer, some on Laptop and some on Studio. Move each computer’s cards on their own.',
  );
  expect(bulkMoveRefusal([at('a', null), at('b', 'ibx_laptop')], names)).toBe('None of the 2 cards moved: some are on this computer and some on Laptop. Move each computer’s cards on their own.');
});

test('some moved and some did not: how many went, and which did not', () => {
  expect(bulkMovePartial(1, [card('crd_b', 'todo')], 'done')).toBe('1 of the 2 cards moved to Done; “crd_b” did not. Try again.');
  expect(bulkMovePartial(2, [card('crd_c', 'todo'), card('crd_d', 'todo')], null)).toBe('2 of the 4 cards moved back; 2 did not. Try again.');
});
