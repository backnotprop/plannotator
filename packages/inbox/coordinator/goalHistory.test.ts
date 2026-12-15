import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { goalHistory } from './goalHistory';

const turn = (id: string, kind: 'person' | 'agent', reply_to?: string, data = {}) =>
  ({ id, body: id, author: { kind }, reply_to, ...data }) as InboxMessageWire;

test('a goal follows quotes and sent answers, never the delivery address of another request', () => {
  const messages = [
    turn('source', 'person'),
    turn('options', 'agent', 'source', { questions: [{ sent_reply_id: 'answer' }] }),
    turn('unrelated', 'person', 'options'),
    turn('answer', 'person', 'other'),
    turn('change', 'agent', 'answer'),
    turn('followup', 'person', 'other', { quote: { of: 'change' } }),
  ];
  expect(goalHistory(messages, 'source').map(m => m.id)).toEqual(['source', 'options', 'answer', 'change', 'followup']);
});

test('a goal created from an answer includes only the choices answered there', () => {
  const questions = [{ key: 'color', sent_reply_id: 'a' }, { key: 'size', sent_reply_id: 'b' }];
  const messages = [turn('options', 'agent', undefined, { questions }), turn('a', 'person'), turn('b', 'person')];
  const history = goalHistory(messages, 'a');
  expect(history.map(m => m.id)).toEqual(['options', 'a']);
  expect(history[0]!.questions?.map(q => q.key)).toEqual(['color']);
});

test('a reply about one goal and the coordinator’s answer stay out of a sibling with the same source', () => {
  const messages = [
    turn('source', 'person'),
    turn('followup', 'person', 'other', { quote: { of: 'source' }, goal_key: 'size' }),
    turn('update', 'agent', 'followup'),
  ];
  expect(goalHistory(messages, 'source', 'size').map(m => m.id)).toEqual(['source', 'followup', 'update']);
  expect(goalHistory(messages, 'source', 'color').map(m => m.id)).toEqual(['source']);
});
