/** A keyed send refused because the Inbox restarted under the page: it goes once more only when the page takes the new run. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from '@plannotator/core/server-session';
import { adoptPageSession, apiPost, inboxApi, pageServerSession, resetPageSessionForTests, setPageSession } from './api';
import { WITHIN } from './apiWrite';
import { adoptRestartedInbox, resetTakenForTests, type RestartHealth } from './sessionAdopt';
import { resetUsageCountsForTests } from './usageApi';

const realFetch = globalThis.fetch;
let accepts = 'run-two';
let sent: Record<string, unknown>[] = [];

beforeEach(() => {
  resetUsageCountsForTests();
  resetPageSessionForTests();
  resetTakenForTests();
  setPageSession('run-one');
  accepts = 'run-two';
  sent = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!/\/(reply|picks|annotations)$/.test(String(input))) return Response.json({});
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    if (body.serverSession !== accepts) return Response.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), { status: 409 });
    return Response.json({ reply: null, questions: [], replayed: false });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  resetPageSessionForTests();
  resetTakenForTests();
});

const comesBack = (health: Partial<RestartHealth> = {}) =>
  adoptRestartedInbox(
    { serverSession: 'run-two', cursor: 5 },
    {
      pageSession: pageServerSession,
      loadedVersion: () => '0.29.52',
      pageCursor: () => 5,
      readHealth: async () => ({ serverSession: 'run-two', version: '0.29.52', follows: ['run-one'], ...health }),
      catchUp: async () => 'run-two',
      adopt: adoptPageSession,
    },
  );
const reply = () => inboxApi.reply('msg_A', { idempotency_key: 'k1', words: 'Ship it.', questions: [] }).then(() => 'sent', (cause: Error) => cause.message);
const refusedOnce = async () => {
  while (sent.length === 0) await Bun.sleep(1);
  await Bun.sleep(5);
};

test('a refused reply goes once more, the same words under the same key, once the page takes the new run', async () => {
  const result = reply();
  await refusedOnce();
  expect(sent).toHaveLength(1);
  await comesBack();
  expect(await result).toBe('sent');
  expect(sent.map((body) => [body.serverSession, body.idempotency_key, body.words])).toEqual([
    ['run-one', 'k1', 'Ship it.'],
    ['run-two', 'k1', 'Ship it.'],
  ]);
});

test.each([
  ['another release', { version: '0.29.53' }],
  ['not the Inbox the page read', { follows: [] }],
])('%s: nothing goes again and the refusal is said', async (_, health) => {
  const result = reply();
  await refusedOnce();
  await comesBack(health);
  expect(await result).toBe(INBOX_SERVER_SESSION_MISMATCH_ERROR);
  expect(sent).toHaveLength(1);
  // Pressed after that decision: refused at once, with no wait.
  expect(await reply()).toBe(INBOX_SERVER_SESSION_MISMATCH_ERROR);
  expect(sent).toHaveLength(2);
});

test('refused a second time: it is said, and nothing goes a third time', async () => {
  const result = reply();
  await refusedOnce();
  accepts = 'run-three';
  await comesBack();
  expect(await result).toBe(INBOX_SERVER_SESSION_MISMATCH_ERROR);
  expect(sent).toHaveLength(2);
});

test('a pick has no key, and a later pick may already have gone: it is never sent again', async () => {
  const picked = inboxApi.pick('msg_A', 'q1', 1, null).then(() => 'sent', (cause: Error) => cause.message);
  await refusedOnce();
  await comesBack();
  expect(await picked).toBe(INBOX_SERVER_SESSION_MISMATCH_ERROR);
  expect(sent).toHaveLength(1);
});

test('a comment with a key of its own is not a send: it is never sent again', async () => {
  const commented = apiPost('/api/inbox/annotations', { idempotency_key: 'k2', text: 'Rename this.' }, WITHIN).then(() => 'sent', (cause: Error) => cause.message);
  await refusedOnce();
  await comesBack();
  expect(await commented).toBe(INBOX_SERVER_SESSION_MISMATCH_ERROR);
  expect(sent).toHaveLength(1);
});
