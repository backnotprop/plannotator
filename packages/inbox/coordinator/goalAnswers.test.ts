import { expect, test } from 'bun:test';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { goalAnswers } from './goalAnswers';

const asked = (id: string) => ({ id, thread_id: 'chat', reply_to: null, author: { kind: 'person' }, body: id });
const reply = (id: string, to: string) => ({ id, thread_id: 'chat', reply_to: to, author: { kind: 'agent' }, body: id });
const chat = { thread_id: 'chat', messages: [asked('q'), reply('ack', 'q'), reply('told', 'q'), asked('work'), reply('on_it', 'work')] } as unknown as InboxThread;
const ask = (key: string, extra: Partial<InboxCoordinatorAsk>): InboxCoordinatorAsk => ({ key, name: key, message_id: key, state: 'complete', ...extra });

test("an answer link goes to what was named, else to the latest reply of a question; never to a worked goal's 'on it'", () => {
  const found = goalAnswers([
    ask('q', {}),
    ask('work', { threads: ['worker'] }),
    ask('named', { message_id: 'q', threads: ['worker'], answer: { thread_id: 'worker', message_id: 'proof' } }),
    ask('waiting', { message_id: 'q', state: 'in-progress' }),
  ], chat);
  expect([...found]).toEqual([['q', { thread_id: 'chat', message_id: 'told' }], ['named', { thread_id: 'worker', message_id: 'proof' }]]);
});
