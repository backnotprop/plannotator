import { expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { repliesBelow } from './repliesTo';

const at = '2026-12-14T10:00:00.000Z';
const base = { thread_id: 'chat', project_id: 'project', body: '', subject: null, created_at: at, resolved_at: null, idempotency_key: null };
const person = (id: string, together?: number): InboxMessageWire => ({
  ...base, id, author: { kind: 'person' }, reply_to: 'root',
  delivery: together ? { state: 'delivered', host: 'claude-code', session: 'owner', at, together } : undefined,
});
const agent = (id: string, reply_to: string | null): InboxMessageWire => ({
  ...base, id, author: { kind: 'agent', session: 'owner', name: null, host: 'claude-code' }, reply_to,
});
const links = (messages: InboxMessageWire[]) => [...repliesBelow(messages)].map(([id, replies]) => [id, replies.map(m => m.id)]);

test('a message links only to replies that name it and are not already right under it', () => {
  expect(links([
    person('usage'), agent('on-it', 'usage'), person('favicons'), agent('news', null),
    agent('answer', 'usage'), agent('icons', 'favicons'),
  ])).toEqual([['usage', ['answer']], ['favicons', ['icons']]]);
});

test('one reply to a joined turn is linked from every message of it', () => {
  expect(links([person('a', 3), person('b', 3), person('c', 3), agent('reply', 'c')]))
    .toEqual([['a', ['reply']], ['b', ['reply']]]);
});
