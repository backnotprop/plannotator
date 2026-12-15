import { expect, test } from 'bun:test';
import type { InboxSubagentView } from '@plannotator/core/inbox-subagents';
import type { InboxMessageWire, InboxThread, InboxQuestion } from '@plannotator/core/inbox-types';
import { workerConversation, workerDescendants } from './workerConversation';

const one: InboxSubagentView = {
  id: 'a', key: 's.a', name: 'Read', session: 's', started_at: 100, state: 'working', steps: 0,
};
const root: InboxMessageWire = {
  author: { kind: 'agent', session: 's', host: 'claude-code', name: 'Claude Code' }, project_id: 'p', id: 'm', thread_id: 'm',
  created_at: '2026-12-15T12:00:00Z', subject: null, body: 'Parent', reply_to: null, resolved_at: null, idempotency_key: null,
};
const answered = (id: string) => ({ sent_reply_id: id } as InboxQuestion);
const person = { ...root, author: { kind: 'person' as const }, body: 'A reply', reply_to: 'm' };
const thread = (messages: InboxMessageWire[]) => ({ thread_id: 'm', thread_name: 'Parent', messages } as InboxThread);

test('an empty worker still has a reply target without any questions or content of its parent', () => {
  const empty = workerConversation(thread([root]), one);
  expect(empty.anchor).toBe(root.id);
  expect(empty.thread.messages[0]?.body).toBe('');
  expect(empty.thread.messages[0]?.author).toMatchObject({ session: 's' });
});

test('directed replies and answers to this worker only, even with identical names and another session', () => {
  const author = { kind: 'agent' as const, session: 's', host: 'claude-code', name: 'Claude Code', subagent: { id: 'a', name: 'Read' } };
  const view = workerConversation(thread([root,
    { ...root, id: 'ask', author, questions: [answered('answer'), answered('mixed')] },
    { ...root, id: 'different', questions: [answered('mixed')] },
    { ...person, id: 'mixed', reply_to: 'ask' },
    { ...root, id: 'other', author: { ...author, session: 'other' } },
    { ...person, id: 'answer', reply_to: 'ask' },
    { ...person, id: 'wrong', reply_to: 'ask', for_subagent: { id: 'b', name: 'Read' } },
    { ...person, id: 'direct', for_subagent: author.subagent },
    { ...person, id: 'plain', reply_to: 'ask' },
    { ...person, id: 'quote', quote: { of: 'ask', words: 'the issue' } },
  ]), one);
  expect(view.thread.messages.map(m => m.id)).toEqual(['ask', 'answer', 'direct', 'quote']);
  expect(view.anchor).toBeUndefined();
});

test('Stop includes grandchildren through a finished child but never the parent or its siblings', () => {
  const row = (key: string, parent: string) => ({ ...one, key, parent });
  const all = [row('s.b', 'top'), row('s.c', 's.a'), row('s.a', 'top'), { ...row('s.d', 's.a'), state: 'done' as const }, row('s.e', 's.d')];
  expect(workerDescendants('s.a', all).map(s => s.key)).toEqual(['s.c', 's.d', 's.e']);
});
