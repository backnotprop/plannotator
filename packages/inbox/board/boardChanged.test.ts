/**
 * The window's answer to the Board's `onChanged` (boardChanged.ts, App.tsx). The failure this guards: select mode's
 * bulk move of N cards costing N updates of the window's cards and N Board reads (2×N requests), as it did when each
 * card was handed over on its own.
 */
import { expect, test } from 'bun:test';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import type { CardsModel } from '../cardsWire';
import { takeBoardChanged } from './boardChanged';

const card = (id: string, column: InboxCardWire['column']) => ({ id, title: id, column }) as InboxCardWire;

function parts(start: CardsModel) {
  let model: CardsModel | null = start;
  const calls = { setCards: 0, refreshBoard: 0, refreshList: 0, handled: [] as string[] };
  return {
    calls,
    model: () => model,
    parts: {
      boardCard: (c: InboxCardWire) => c,
      handleCard: (id: string) => void calls.handled.push(id),
      setCards: (update: (m: CardsModel | null) => CardsModel | null) => {
        calls.setCards += 1;
        model = update(model);
      },
      refreshBoard: () => void (calls.refreshBoard += 1),
      refreshList: () => void (calls.refreshList += 1),
    },
  };
}

test('a bulk move of three cards: one update of the window’s cards and one Board read', () => {
  const was = { cards: [card('a', 'todo'), card('b', 'todo'), card('c', 'backlog'), card('d', 'done')] } as unknown as CardsModel;
  const run = parts(was);
  takeBoardChanged([card('a', 'done'), card('b', 'done'), card('c', 'done')], run.parts);
  expect(run.calls).toEqual({ setCards: 1, refreshBoard: 1, refreshList: 0, handled: ['a', 'b', 'c'] });
  expect(run.model()!.cards.map((c) => `${c.id}:${c.column}`).sort()).toEqual(['a:done', 'b:done', 'c:done', 'd:done']);
});

test('one card: one update and one read; nothing named (the Tags dialog): no update, the Board and the list read', () => {
  const run = parts({ cards: [card('a', 'todo')] } as unknown as CardsModel);
  takeBoardChanged(card('a', 'in_review'), run.parts);
  expect(run.calls).toEqual({ setCards: 1, refreshBoard: 1, refreshList: 0, handled: ['a'] });
  takeBoardChanged(undefined, run.parts);
  expect(run.calls).toEqual({ setCards: 1, refreshBoard: 2, refreshList: 1, handled: ['a'] });
});
