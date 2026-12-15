/**
 * A card's Skip draws the closed card at once (no draft look while the save runs), and a save that fails puts the
 * question back as it was. What regresses here: the card showing "in your draft" / Unskip until the Inbox answers
 * (longer on a linked machine), or staying closed after the Inbox refused the skip.
 */
import { afterEach, expect, test } from 'bun:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { inboxKeys } from '../keys';
import type { HeldThread } from '../apply/record';
import { pickSaveOptions } from './picks';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const T = 'msg_01M7SKIPSKIPSKIPSKIPSKIPSK';
const open = { message_id: T, key: 'q1', kind: 'single', prompt: 'Ship harbor today?', state: 'open', revision: 0, answer: null, sent_reply_id: null, picked_at: null } as unknown as InboxQuestion;
const skip: QuestionAnswer = { v: 1, key: 'q1', kind: 'single', prompt: 'Ship harbor today?', selected: [], skipped: true };

function held(): QueryClient {
  const client = new QueryClient();
  const thread = { thread_id: T, project: { id: 'prj', name: 'harbor', root: '/r' }, subject: 'Release', thread_name: null, resolved_at: null, archive_seq: null, messages: [{ id: T, thread_id: T, author: { kind: 'agent', host: 'claude-code', session: 'ses_a' }, body: '', created_at: '2026-12-14T10:00:00.000Z', questions: [open] }] };
  client.setQueryData<HeldThread>(inboxKeys.thread(T), { serverSession: 's', cursor: 1, thread } as unknown as HeldThread);
  return client;
}
const drawn = (client: QueryClient) => client.getQueryData<HeldThread>(inboxKeys.thread(T))!.thread.messages[0]!.questions![0]!;

test("a card's Skip draws closed at once; a failed save puts the question back", async () => {
  let answer: (response: Response) => void = () => {};
  globalThis.fetch = (() => new Promise<Response>((done) => (answer = done))) as unknown as typeof fetch;
  const client = held();
  const saving = new MutationObserver(client, pickSaveOptions(client)).mutate({ messageId: T, key: 'q1', revision: 0, answer: skip, card: 'skip' });
  await Promise.resolve();
  expect(drawn(client)).toMatchObject({ state: 'sent', sent_reply_id: null, answer: { skipped: true }, revision: 0 });
  answer(new Response(JSON.stringify({ error: 'Nope.', code: 'internal' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
  await saving.catch(() => {});
  expect(drawn(client)).toEqual(open);
});
