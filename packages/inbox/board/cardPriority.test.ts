import { expect, test } from 'bun:test';
import type { InboxAuthor, InboxCardWire } from '@plannotator/core/inbox-types';
import type { MachinesModel } from '../machines';
import { boardLanes, cardLabel, historyWords } from './model';
import { cardTakesPriority } from './cardPriority';

const CLAUDE: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 's1', name: 'Claude Code' };
const NOW = Date.parse('2026-12-01T12:00:00.000Z');

function card(id: string, over: Partial<InboxCardWire> = {}): InboxCardWire {
  return {
    id,
    project_id: 'prj_1',
    title: id,
    column: 'todo',
    you: null,
    said: null,
    threads: [],
    prs: [],
    refs: [],
    agent: CLAUDE,
    created_at: '2026-11-30T10:00:00.000Z',
    created_by: CLAUDE,
    moved_at: '2026-11-30T10:00:00.000Z',
    heard_at: '2026-11-30T10:00:00.000Z',
    heard_by: CLAUDE,
    dropped: null,
    aside_from: null,
    idempotency_key: null,
    notes: null,
    sent: null,
    ...over,
  } as InboxCardWire;
}

const ids = (cards: readonly InboxCardWire[]) => cards.map((c) => c.id);

test('live lanes put higher priority first, after a sent card waiting in Todo; within a level the order is as given', () => {
  const sent = card('sent', { sent: { at: '2026-11-30T11:00:00.000Z', to: CLAUDE, thread_id: 'msg_1' } });
  const cards = [
    card('none1'),
    card('low', { priority: 'low' }),
    card('high1', { priority: 'high' }),
    sent,
    card('newer', { priority: 'newer-level' as never }),
    card('urgent', { priority: 'urgent' }),
    card('high2', { priority: 'high' }),
    card('medium', { priority: 'medium' }),
    card('none2'),
  ];
  const todo = boardLanes(cards, NOW).find((lane) => lane.column === 'todo')!;
  expect(ids(todo.cards)).toEqual(['sent', 'urgent', 'high1', 'high2', 'medium', 'low', 'none1', 'newer', 'none2']);
  const review = boardLanes(cards.map((c) => ({ ...c, column: 'in_review' as const, sent: null })), NOW).find((lane) => lane.column === 'in_review')!;
  expect(ids(review.cards)).toEqual(['urgent', 'high1', 'high2', 'medium', 'low', 'none1', 'sent', 'newer', 'none2']);
});

test('with no priorities the order is exactly the order given, and Done keeps its date order whatever is set', () => {
  const plain = ['a', 'b', 'c', 'd'].map((id) => card(id, { column: 'in_progress' }));
  expect(ids(boardLanes(plain, NOW).find((lane) => lane.column === 'in_progress')!.cards)).toEqual(['a', 'b', 'c', 'd']);
  const done = [card('d1', { column: 'done', moved_at: '2026-11-30T12:00:00.000Z' }), card('d2', { column: 'done', moved_at: '2026-11-30T11:00:00.000Z', priority: 'urgent' })];
  expect(ids(boardLanes(done, NOW).find((lane) => lane.column === 'done')!.cards)).toEqual(['d1', 'd2']);
});

test('the history line and the accessible name say the priority', () => {
  expect(historyWords({ at: '', by: { kind: 'person' }, kind: 'priority', priority: 'high' })).toEqual({ before: 'Priority: ', bold: 'High', after: ' by you', quote: null });
  expect(historyWords({ at: '', by: { kind: 'person' }, kind: 'priority', priority: null }).before).toBe('Priority cleared by you');
  expect(cardLabel(card('Ship it', { priority: 'urgent' }), false, NOW)).toContain('Todo. Urgent priority. ');
  expect(cardLabel(card('Ship it'), false, NOW)).not.toContain('priority');
});

test('a linked machine\'s card is offered priority only when that machine takes the mark', () => {
  const machines = {
    self: 'ibx_self',
    names: new Map([['ibx_new', 'Mac-mini'], ['ibx_old', 'MacBook']]),
    linked: [
      { id: 'ibx_new', marks: ['cards', 'card-priority'] },
      { id: 'ibx_old', marks: ['cards'] },
    ],
  } as unknown as MachinesModel;
  expect(cardTakesPriority({}, machines)).toBe(true);
  expect(cardTakesPriority({}, undefined)).toBe(true);
  expect(cardTakesPriority({ machine: 'ibx_new' }, machines)).toBe(true);
  expect(cardTakesPriority({ machine: 'ibx_old' }, machines)).toBe(false);
  expect(cardTakesPriority({ machine: 'ibx_gone' }, machines)).toBe(false);
});
