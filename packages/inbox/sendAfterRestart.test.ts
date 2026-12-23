/** A keyed send refused because the Inbox restarted under the page: it goes once more only when the page takes the new run. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from '@plannotator/core/server-session';
import { adoptPageSession, apiPost, inboxApi, pageServerSession, resetPageSessionForTests, setPageSession } from './api';
import { WITHIN } from './apiWrite';
import { assistantSend } from './assistant/assistantStore';
import { postReaskAll } from './data/actions/reaskAll';
import { sendGridNudge } from './grid/gridNudge';
import { groupWrites } from './groupWrites';
import { machinesModel } from './machines';
import { adoptRestartedInbox, resetTakenForTests, type RestartHealth } from './sessionAdopt';
import { resetUsageCountsForTests } from './usageApi';

const realFetch = globalThis.fetch;
let accepts = 'run-two';
let sent: Record<string, unknown>[] = [];
/** What the Inbox kept: the message replied to and the reply's key. */
let saved: [string, unknown][] = [];

beforeEach(() => {
  resetUsageCountsForTests();
  resetPageSessionForTests();
  resetTakenForTests();
  setPageSession('run-one');
  accepts = 'run-two';
  sent = [];
  saved = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!/\/(reply|picks|annotations|reask|send)$/.test(String(input))) return Response.json({});
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    if (body.serverSession !== accepts) return Response.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), { status: 409 });
    saved.push([String(input).split('/').at(-2)!, body.idempotency_key]);
    return Response.json({ reply: { id: 'msg_new' }, questions: [], replayed: false });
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

test('words to several threads, some refused by the restart: each thread gets them exactly once', async () => {
  const self = 'ibx_01JDSTVD10000000000000000S';
  const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
    thread_id: `msg_${id}`, machine: self, resolved_at: null,
    grid_nudge: { to: `msg_${id}2`, seq: 9, agent: { host: 'codex', session: `ses_${id}` }, last: null, taken: 0 },
  }) as unknown as InboxListRow);
  // The first two land before the restart.
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    accepts = saved.length < 2 ? 'run-one' : 'run-two';
    return answer(input, init);
  }) as typeof fetch;
  const results = groupWrites('tell', rows, machinesModel([{ id: self, name: 'Here', self: true, state: 'online' }] as never), 'Use the new URL.');
  while (sent.length < 3) await Bun.sleep(1);
  await Bun.sleep(5);
  expect(saved).toHaveLength(2);
  await comesBack();
  expect((await results).map((one) => one.state)).toEqual(['sent', 'sent', 'sent', 'sent', 'sent']);
  expect(saved.map(([message]) => message).sort()).toEqual(['msg_a2', 'msg_b2', 'msg_c2', 'msg_d2', 'msg_e2']);
  expect(new Set(saved.map(([, key]) => key)).size).toBe(5);
});

test('a Nudge refused by the restart goes once more', async () => {
  const nudged = sendGridNudge({ machine: null }, { to: 'msg_A', thread: 'msg_A', quietFrom: 1_000, turn: 1, taken: 0, seq: 9 } as unknown as Parameters<typeof sendGridNudge>[1], 'Still on it?', 0);
  await refusedOnce();
  await comesBack();
  expect((await nudged)?.reply?.id).toBe('msg_new');
  expect(sent.map((body) => body.serverSession)).toEqual(['run-one', 'run-two']);
  expect(saved).toHaveLength(1);
});

test.each([
  ['a message to the Inbox assistant', () => assistantSend({ body: 'Ship it.', uploads: [], idempotency_key: 'k1' })],
  ['Re-ask all', () => postReaskAll('msg_A', 'k1')],
])('%s refused by the restart goes once more under the same key', async (_, send) => {
  const result = send().then(() => 'sent', (cause: Error) => cause.message);
  await refusedOnce();
  await comesBack();
  expect(await result).toBe('sent');
  expect(sent.map((body) => [body.serverSession, body.idempotency_key ?? body.batch_id])).toEqual([['run-one', 'k1'], ['run-two', 'k1']]);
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
