/**
 * A card's Skip draws the closed card at once (no draft look while the save runs), and a save that fails puts the
 * question back as it was. What regresses here: the card showing "in your draft" / Unskip until the Inbox answers
 * (longer on a linked machine), or staying closed after the Inbox refused the skip.
 */
import { afterEach, expect, test } from 'bun:test';
import { MutationObserver, QueryClient, QueryObserver, skipToken } from '@tanstack/react-query';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { inboxKeys } from '../keys';
import type { HeldThread } from '../apply/record';
import { InboxHeldError } from '../../api';
import { hearMachines, resetMachineStates } from '../machineStates';
import { noteWrite } from '../heard';
import { putThread, resetThreadReadsForTests } from '../queries/thread';
import { rememberMachine, resetMachineRoutes } from '../../inboxUrl';
import { drawCardPress, keepSavedQuestions, pickSaveOptions } from './picks';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetMachineStates();
  resetMachineRoutes();
  resetThreadReadsForTests();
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

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

test("a Skip pressed while another question's save is out draws closed at the press, and that save landing keeps it closed", async () => {
  const q2 = { ...open, key: 'q2', prompt: 'Tag it?' } as InboxQuestion;
  const skip2: QuestionAnswer = { ...skip, key: 'q2', prompt: 'Tag it?' };
  const client = held();
  client.setQueryData<HeldThread>(inboxKeys.thread(T), (h) => ({ ...h!, thread: { ...h!.thread, messages: [{ ...h!.thread.messages[0]!, questions: [open, q2] }] } }));
  const answers: ((response: Response) => void)[] = [];
  globalThis.fetch = (() => new Promise<Response>((done) => answers.push(done))) as unknown as typeof fetch;
  const asked = async (n: number) => {
    for (let i = 0; i < 50 && answers.length < n; i += 1) await new Promise((done) => setTimeout(done, 0));
  };
  const yes: QuestionAnswer = { v: 1, key: 'q1', kind: 'single', prompt: 'Ship harbor today?', selected: ['Yes'] };
  const first = new MutationObserver(client, pickSaveOptions(client)).mutate({ messageId: T, key: 'q1', revision: 0, answer: yes });
  // Q1's save is out; Skip on Q2 waits behind it in the line, and draws now.
  drawCardPress(client, { messageId: T, key: 'q2', answer: skip2, card: 'skip' });
  const q2Drawn = () => client.getQueryData<HeldThread>(inboxKeys.thread(T))!.thread.messages[0]!.questions![1]!;
  expect(q2Drawn()).toMatchObject({ state: 'sent', answer: { skipped: true } });
  // Q1 lands, its answer naming Q2 still open (the Inbox has not seen the skip yet).
  await asked(1);
  answers[0]!(json({ questions: [{ ...open, state: 'picked', revision: 1, answer: yes }, q2] }));
  await first;
  expect(drawn(client)).toMatchObject({ state: 'picked', revision: 1 });
  expect(q2Drawn()).toMatchObject({ state: 'sent', answer: { skipped: true } });
  // Q2's own save lands: the Inbox's answer is drawn.
  const second = new MutationObserver(client, pickSaveOptions(client)).mutate({ messageId: T, key: 'q2', revision: 0, answer: skip2, card: 'skip' });
  await asked(2);
  answers[1]!(json({ questions: [{ ...q2, state: 'sent', revision: 1, answer: skip2 }] }));
  await second;
  expect(q2Drawn()).toMatchObject({ state: 'sent', revision: 1 });
  // Its press ended with its save: a later answer of the message draws Q2 as the Inbox has it.
  keepSavedQuestions(client, T, [{ ...q2, state: 'open', revision: 2, answer: null }]);
  expect(q2Drawn()).toMatchObject({ state: 'open', revision: 2, answer: null });
});

test('a pick right after Undo goes as that Undo (opening the question), and leaves no press behind once it lands', async () => {
  const closed = { ...open, state: 'sent', revision: 1, answer: skip } as InboxQuestion;
  const client = held();
  keepSavedQuestions(client, T, [closed]);
  drawCardPress(client, { messageId: T, key: 'q1', answer: null, card: 'reopen' });
  expect(drawn(client)).toMatchObject({ state: 'open', answer: null });
  // "Yes" before the Undo's save ran: it takes that save's place in the line, and must still open the question.
  const yes: QuestionAnswer = { v: 1, key: 'q1', kind: 'single', prompt: 'Ship harbor today?', selected: ['Yes'] };
  const save = { messageId: T, key: 'q1', revision: 1, answer: yes, ...drawCardPress(client, { messageId: T, key: 'q1', answer: yes }) };
  expect(save.card).toBe('reopen');
  expect(drawn(client)).toMatchObject({ state: 'picked', answer: { selected: ['Yes'] } });
  let body: { unsent_only?: true } = {};
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    body = JSON.parse(init.body);
    return json({ questions: [{ ...open, state: 'picked', revision: 2, answer: yes }] });
  }) as unknown as typeof fetch;
  await new MutationObserver(client, pickSaveOptions(client)).mutate(save);
  expect(body.unsent_only).toBeUndefined();
  expect(drawn(client)).toMatchObject({ state: 'picked', revision: 2, answer: { selected: ['Yes'] } });
  // A later save of the message draws the card as the Inbox answers it, never from the Undo's press.
  keepSavedQuestions(client, T, [{ ...open, state: 'sent', revision: 3, answer: yes, sent_reply_id: 'msg_01M7REPLY' } as InboxQuestion]);
  expect(drawn(client)).toMatchObject({ state: 'sent', revision: 3, answer: { selected: ['Yes'] } });
});

test('a plain pick ends a press of its question', () => {
  const client = held();
  drawCardPress(client, { messageId: T, key: 'q1', answer: skip, card: 'skip' });
  const no: QuestionAnswer = { v: 1, key: 'q1', kind: 'single', prompt: 'Ship harbor today?', selected: ['No'] };
  expect(drawCardPress(client, { messageId: T, key: 'q1', answer: no })).toEqual({});
  keepSavedQuestions(client, T, [{ ...open, state: 'picked', revision: 1, answer: no }]);
  expect(drawn(client)).toMatchObject({ state: 'picked', revision: 1, answer: { selected: ['No'] } });
});

test('a skip held for an offline linked machine stays closed (no flip back to the draft look)', async () => {
  const client = held();
  const outbox = { key: 'k', machine: 'mch_mini', route: `messages/${T}/picks`, state: 'queued', queued_at: '2026-12-14T10:01:00.000Z', settled_at: null, status: null, answer: null, notice: null, dismissed: false } as const;
  const options = { ...pickSaveOptions(client), mutationFn: () => Promise.reject(new InboxHeldError(outbox, { id: 'mch_mini', name: 'Mac mini', state: 'offline' } as never)) };
  drawCardPress(client, { messageId: T, key: 'q1', answer: skip, card: 'skip' });
  await new MutationObserver(client, options).mutate({ messageId: T, key: 'q1', revision: 0, answer: skip, card: 'skip' }).catch(() => {});
  expect(drawn(client)).toMatchObject({ state: 'sent', sent_reply_id: null, answer: { skipped: true } });
});

test('a linked computer back from an older backup: a pick it lost is gone with the next read, one still on its way to it stays', async () => {
  const MAC = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZZ';
  const afterBackup = async (onItsWay: (client: QueryClient) => unknown) => {
    resetMachineStates();
    rememberMachine([T], MAC);
    const client = held();
    const before = client.getQueryData<HeldThread>(inboxKeys.thread(T))!;
    const leave = new QueryObserver(client, { queryKey: inboxKeys.thread(T), queryFn: skipToken }).subscribe(() => {});
    const said = (state: string) => hearMachines(client, [{ id: MAC, self: false, state }] as never);
    said('online');
    keepSavedQuestions(client, T, [{ ...open, state: 'picked', revision: 3, answer: { ...skip, skipped: undefined, selected: ['Yes'] } } as InboxQuestion]);
    void onItsWay(client);
    await Promise.resolve();
    said('offline');
    said('online');
    putThread(client, T, { serverSession: 's', cursor: 1, thread: before.thread });
    leave();
    return drawn(client).revision;
  };
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
  const write = (state: 'queued' | 'delivered') => noteWrite({ key: 'k', state, thread: T, route: `messages/${T}/picks` });
  expect(await afterBackup(() => {})).toBe(0);
  expect(await afterBackup((client) => new MutationObserver(client, pickSaveOptions(client)).mutate({ messageId: T, key: 'q1', revision: 3, answer: skip }))).toBe(3);
  expect(await afterBackup((client) => drawCardPress(client, { messageId: T, key: 'q1', answer: skip, card: 'skip' }))).toBe(3);
  expect(await afterBackup(() => write('queued'))).toBe(3);
  expect(await afterBackup(() => (write('queued'), write('delivered')))).toBe(0);
});
