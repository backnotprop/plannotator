/**
 * A pick refused because the page is older than its Inbox (an update with the window open) was gone after the reload.
 * Guards: it is kept and saved once by the next load, and never over what happened to the question meanwhile.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { InboxApiError } from '../../api';
import { rememberMachine, resetMachineRoutes } from '../../inboxUrl';
import { pickFailedWords, pickKept } from './keptPicks';
import { pickSaveOptions, saveKeptPicks, type PickSave } from './picks';

const M = 'msg_01M7KEPTKEPTKEPTKEPTKEPTKE';
const yes: QuestionAnswer = { v: 1, key: 'q1', kind: 'single', prompt: 'Ship today?', selected: ['Yes'] };
const pick: PickSave = { messageId: M, key: 'q1', revision: 2, answer: yes };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refusal = (code: string, status = 409) => () => answer(status, { error: 'nothing was saved.', code });
const saved = () => answer(200, { questions: [] });

const realFetch = globalThis.fetch;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let urls: string[];
let posts: { questions: { key: string; revision: number; answer: QuestionAnswer | null }[] }[];
let next: () => Response | Promise<Response>;

function storage(): Storage {
  const held = new Map<string, string>();
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) } as Storage;
}
beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  posts = [];
  urls = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    urls.push(String(url));
    posts.push(JSON.parse(String(init?.body)));
    return next();
  }) as unknown as typeof fetch;
});
afterEach(() => {
  resetMachineRoutes();
  globalThis.fetch = realFetch;
  if (realStorage) Object.defineProperty(globalThis, 'localStorage', realStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

const press = (save: PickSave = pick) => {
  const client = new QueryClient();
  return new MutationObserver(client, pickSaveOptions(client)).mutate(save).then(() => null, (cause: unknown) => cause);
};
const reload = () => saveKeptPicks(new QueryClient());

test('refused by a newer Inbox: kept, said so, and saved once after the reload at the revision it was made on', async () => {
  next = refusal('session_mismatch');
  const cause = await press();
  expect(cause).toBeInstanceOf(InboxApiError);
  expect(pickKept(M, 'q1')).toBe(true);
  expect(pickFailedWords(cause, M, 'q1')).not.toContain('nothing was saved');
  next = saved;
  await reload();
  expect(posts.at(-1)!.questions).toEqual([{ key: 'q1', revision: 2, answer: yes }]);
  await reload();
  expect(posts).toHaveLength(2);
});

test('the page gone, or the Inbox away, before the answer: kept', async () => {
  next = () => new Promise<Response>(() => {});
  void press();
  await Bun.sleep(5);
  expect(pickKept(M, 'q1')).toBe(true);
  next = () => Promise.reject(new TypeError('Failed to fetch'));
  await press();
  expect(pickKept(M, 'q1')).toBe(true);
});

test("a linked computer's thread: the next load sends it there before the list names its owner, and keeps it while that computer is not linked", async () => {
  const laptop = 'ibx_01M7KEPTKEPTKEPTKEPTKEPTKE';
  rememberMachine([M], laptop);
  next = refusal('session_mismatch');
  await press();
  resetMachineRoutes();
  next = refusal('machine_not_linked', 404);
  await reload();
  expect(urls.at(-1)).toContain(`/api/inbox/m/${laptop}/messages/${M}/picks`);
  expect(pickKept(M, 'q1')).toBe(true);
  resetMachineRoutes();
  next = saved;
  await reload();
  expect(urls.at(-1)).toContain(`/m/${laptop}/`);
  expect(pickKept(M)).toBe(false);
});

test('the newest answer of a question is the one kept, and one that lands leaves nothing', async () => {
  next = refusal('session_mismatch');
  await press();
  await press({ ...pick, answer: { ...yes, selected: ['No'] } });
  next = saved;
  await reload();
  expect(posts.slice(2).map((post) => post.questions[0]!.answer?.selected)).toEqual([['No']]);
  await press();
  expect(pickKept(M)).toBe(false);
});

for (const code of ['question_revision_conflict', 'question_already_sent', 'question_superseded', 'thread_resolved'])
  test(`after the reload the Inbox refuses it (${code}): let go, never saved over what is there`, async () => {
    next = refusal('session_mismatch');
    await press();
    next = refusal(code);
    await reload();
    expect(posts).toHaveLength(2);
    expect(pickKept(M)).toBe(false);
  });
