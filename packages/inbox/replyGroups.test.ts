import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { replyGroups } from './replyGroups';

const at = '2026-12-14T10:00:00.000Z';
const base = { thread_id: 'chat', project_id: 'project', body: '', subject: null, created_at: at, resolved_at: null, idempotency_key: null };
const person = (id: string, together?: number, session = 'owner'): InboxMessageWire => ({
  ...base, id, author: { kind: 'person' }, reply_to: 'root',
  delivery: { state: 'delivered', host: 'claude-code', session, at, together },
});
const answer = (id: string, reply_to: string, session = 'owner'): InboxMessageWire => ({
  ...base, id, author: { kind: 'agent', session, name: null, host: 'claude-code' }, reply_to,
});
const members = (messages: InboxMessageWire[]) => [...replyGroups(messages)].map(([id, group]) => [id, group.map(m => m.id)]);

test('one reply to the newest covers the joined turn once, even with later messages waiting', () => {
  expect(members([
    person('a', 3), person('b', 3), person('c', 3), person('d'), person('e'),
    answer('reply', 'c'), answer('update', 'c'), answer('other', 'e'),
  ])).toEqual([['reply', ['a', 'b', 'c']]]);
});

test('separate answers stay separate, even when delivered as a single turn', () => {
  const stack = ['a', 'b', 'c', 'd', 'e'].map(id => person(id, 5));
  expect(members([...stack, answer('first', 'b'), answer('second', 'e')])).toEqual([]);
  expect(members([...stack, answer('first', 'e'), answer('second', 'b')])).toEqual([]);
  expect(members([...stack, answer('one', 'c')])).toEqual([]);
});

test('adjacent turns of equal size do not mix, even when the replies arrive out of order', () => {
  const both = ['a', 'b', 'c', 'd'].map(id => person(id, 2));
  const groups = replyGroups([...both, answer('later', 'd'), answer('earlier', 'b')]);
  expect(groups.get('later')?.map(m => m.id)).toEqual(['c', 'd']);
  expect(groups.get('earlier')?.map(m => m.id)).toEqual(['a', 'b']);
});

test('missing or conflicting delivery evidence leaves only the explicit target', () => {
  const one = person('a', 2);
  const two = person('b', 2);
  const reply = answer('reply', 'b');
  for (const messages of [
    [person('a'), person('b'), reply],
    [two, reply],
    [person('extra', 2), one, two, reply],
    [person('a', 2, 'another'), two, reply],
    [one, two, answer('guest', 'b', 'another')],
    [one, { ...two, created_at: '2026-12-14T11:00:00.000Z' }, reply],
    [{ ...one, taken_back_at: at }, two, reply],
    [{ ...one, ack_of: 'root' }, two, reply],
  ]) expect(members(messages)).toEqual([]);
});
