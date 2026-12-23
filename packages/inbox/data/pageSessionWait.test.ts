/**
 * A press made before the window's first list read lands. What regresses: it goes out without the page session, so the
 * server counts the person's press (a New card, a Board move) as an agent's.
 */
import { afterEach, expect, test } from 'bun:test';
import { apiPost, resetPageSessionForTests, setPageSession, waitPageSessionOn } from '../api';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetPageSessionForTests();
});

test('a press before the first list read waits for it and carries the page session', async () => {
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  let land = () => {};
  waitPageSessionOn(new Promise<void>((done) => (land = done)));
  const press = apiPost('/api/inbox/cards/crd_1', { op: 'move', column: 'todo' });
  await new Promise((r) => setTimeout(r, 20));
  expect(sent).toEqual([]);
  setPageSession('srv_page_1');
  land();
  await press;
  expect(sent).toEqual([{ op: 'move', column: 'todo', serverSession: 'srv_page_1' }]);
});
