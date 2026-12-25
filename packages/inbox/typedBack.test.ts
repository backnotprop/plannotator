/** What was typed on a question or an action item that closed meanwhile is never lost: it goes in the thread's reply draft, once. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import { InboxApiError } from './api';
import { InboxHeldError } from './outboxReceipt';
import { typedBack, typedSettled } from './typedBack';

const T = 'msg_01K7AAAAAAAAAAAAAAAAAAAAAA';
const M = 'msg_01K7BBBBBBBBBBBBBBBBBBBBBB';
const AT = { threadId: T, messageId: M };
let draft: { body: string; updated_at: string } | null = null;
let sent: unknown = null;
const realFetch = globalThis.fetch;

beforeEach(() => {
  draft = null;
  sent = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path.endsWith(`/threads/${T}/draft`)) {
      if (init?.method === 'POST') draft = { body: (JSON.parse(String(init.body)) as { body: string }).body, updated_at: String(Math.random()) };
      return Response.json({ draft: draft && { v: 1, thread_id: T, created_at: 't', ...draft } });
    }
    if (path.endsWith(`/threads/${T}`)) return Response.json({ thread: { thread_id: T, messages: [{ id: M, questions: [{ key: 'q', message_id: M, kind: 'single', choices: [{ label: 'Friday' }], answer: sent }, { key: 'a-1', message_id: M, kind: 'action', action_result: { outcome: 'done', note: 'Seat 12A' } }] }] } });
    return Response.json({});
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const refused = (code: string) => new InboxApiError(409, code, 'Closed.');
const until = async (words: string) => {
  for (let i = 0; i < 40 && !draft?.body.includes(words); i += 1) await Bun.sleep(10);
  return draft?.body;
};

test('a note on a closed question or action item goes after what the reply draft holds, once', async () => {
  draft = { body: 'My reply.', updated_at: 't1' };
  await typedBack(refused('question_superseded'), AT, [undefined, 'Before noon']);
  await typedBack(refused('action_closed'), AT, ['Seat 12A']);
  await typedBack(refused('action_closed'), AT, ['Seat 12A']);
  expect(draft!.body).toBe('My reply.\n\nBefore noon\n\nSeat 12A');
});

test('words that went with the reply that closed it do not come back; words it did not carry do', async () => {
  sent = { selected: ['Yes'], note: 'Before noon' };
  await typedBack(refused('question_already_sent'), AT, [null, 'Before noon']);
  await typedBack(refused('action_already_sent'), AT, ['Seat 12A']);
  expect(draft).toBeNull();
  await typedBack(refused('question_already_sent'), AT, [null, 'Before noon, by train']);
  expect(draft!.body).toBe('Before noon, by train');
});

test('short words inside a longer word of the draft, or that only an option of the question says, still come back', async () => {
  draft = { body: 'I know the date.', updated_at: 't1' };
  await typedBack(refused('question_superseded'), AT, ['no']);
  expect(draft!.body).toBe('I know the date.\n\nno');
  sent = { selected: [], note: 'Before noon' };
  await typedBack(refused('question_already_sent'), AT, ['Friday']);
  expect(draft!.body).toBe('I know the date.\n\nno\n\nFriday');
});

test('any other refusal leaves the words where they are', async () => {
  await typedBack(refused('question_revision_conflict'), AT, ['Before noon']);
  await typedBack(new TypeError('Failed to fetch'), AT, ['Before noon']);
  expect(draft).toBeNull();
});

test('held for a linked computer and refused there later, also when that is known before the hold is', async () => {
  const entry = (key: string, state: OutboxView['state']) => ({ key, machine: 'm', route: `messages/${M}/picks`, state, answer: state === 'refused' ? { code: 'question_superseded' } : null }) as OutboxView;
  await typedBack(new InboxHeldError(entry('k1', 'queued'), null), AT, ['By train']);
  typedSettled([entry('k1', 'queued')]);
  expect(draft).toBeNull();
  typedSettled([entry('k1', 'refused'), entry('k2', 'refused')]);
  expect(await until('By train')).toBe('By train');
  await typedBack(new InboxHeldError(entry('k2', 'queued'), null), AT, ['Or by bus']);
  expect(await until('Or by bus')).toBe('By train\n\nOr by bus');
});
