/**
 * The window's list read on a held connection (a phone back from sleep over the tailnet: the request goes out on a
 * socket that is dead but never errors). The read used to wait for good, and a refresh waiting on it swallowed every
 * pull to refresh and Inbox click after it (App.tsx `refreshInbox`), so a new thread showed only after a page reload.
 * Now a list read with nothing arriving for LIST_READ_MS fails with InboxReadTimeout, and the next read goes out anew.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { InboxReadTimeout, inboxApi, resetListReads } from './api';
import { LIST_READ_MS } from './listRead';

const saved = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
  resetListReads();
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = saved;
});

const model = (version: string) => ({ sections: [{ id: 'new', label: 'New', threads: [] }], projects: [], cursor: 7, serverSession: 'sess', list_version: version });

/** A fetch whose first `held` calls never answer (until aborted), and whose later calls answer at once. */
function heldThenAnswering(held: number) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(input));
    if (calls.length <= held) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return new Response(JSON.stringify(model(`v${calls.length}`)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

/** Let the read's promises run between timer steps. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  await settle();
}

test('a list read on a held connection fails after LIST_READ_MS instead of waiting for good', async () => {
  const calls = heldThenAnswering(1);
  let outcome: unknown = 'waiting';
  void inboxApi.list().then(
    () => (outcome = 'answered'),
    (cause: unknown) => (outcome = cause),
  );
  await advance(1);
  expect(calls.length).toBe(1);
  await advance(LIST_READ_MS - 1_000);
  expect(outcome).toBe('waiting');
  await advance(1_000);
  expect(outcome).toBeInstanceOf(InboxReadTimeout);
});

test('the read after a held one goes out anew and brings the list', async () => {
  const calls = heldThenAnswering(1);
  const first = inboxApi.list().then(
    () => 'answered',
    (cause: unknown) => cause,
  );
  await advance(LIST_READ_MS + 1);
  expect(await first).toBeInstanceOf(InboxReadTimeout);
  const second = inboxApi.list();
  await advance(1);
  expect((await second).list_version).toBe('v2');
  expect(calls.length).toBe(2);
});
