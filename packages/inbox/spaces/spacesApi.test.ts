/**
 * The Spaces page's requests (spacesApi.ts): the list is this computer's and each online linked computer's, a far
 * space's reads go through the forward to the computer that keeps it, and a write resent after a lost answer carries
 * the same idempotency key. What regresses: a linked computer's spaces missing or read here, an away computer waited
 * on, or a resend posting twice.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { spacesApi } = (hasDom ? await import('./spacesApi') : {}) as typeof import('./spacesApi');
const { machineOf, resetMachineRoutes, setSelfMachine } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');

const machine = (last: string) => `ibx_${'0'.repeat(25)}${last}`;
const SELF = machine('A');
const LAPTOP = machine('B');
const MINI = machine('C');
const OWN = 'pln_00000000000000000000000000000001';
const FAR = 'pln_00000000000000000000000000000002';
const row = (id: string, updated_at: string, origin_thread_id: string | null) => ({ id, title: id, kind: 'plan', stage: 'writing', seq: 3, updated_at, origin_thread_id });

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  resetMachineRoutes?.();
});

function serve(answer: (url: string, init?: RequestInit) => unknown) {
  const asked: { url: string; body?: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const body = answer(url, init);
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}

test.skipIf(!hasDom)("the list merges each online linked computer's spaces, newest first, and a far space reads where it lives", async () => {
  setSelfMachine(SELF, [
    { id: SELF, self: true, name: 'Studio' },
    { id: LAPTOP, name: 'Laptop', state: 'online', list_cursor: 1 },
    { id: MINI, name: 'Mini', state: 'offline', list_cursor: 1 },
  ]);
  const asked = serve((url) => {
    if (url === '/api/inbox/spaces') return { spaces: [row(OWN, '2026-12-14T09:00:00.000Z', null)] };
    if (url === `/api/inbox/m/${LAPTOP}/spaces`) return { spaces: [row(FAR, '2026-12-14T10:00:00.000Z', 'msg_on_laptop')] };
    return { id: FAR, seq: 3, state: {}, events: [], origin_thread_id: null };
  });
  const list = await spacesApi.list();
  expect(list.map((r) => [r.id, r.machine ?? null])).toEqual([
    [FAR, LAPTOP],
    [OWN, null],
  ]);
  // The away computer is not asked; the far space and its thread are the Laptop's.
  expect(asked.map((a) => a.url).sort()).toEqual(['/api/inbox/spaces', `/api/inbox/m/${LAPTOP}/spaces`].sort());
  expect([machineOf(FAR), machineOf('msg_on_laptop'), machineOf(OWN)]).toEqual([LAPTOP, LAPTOP, null]);
  await spacesApi.read(FAR, { since: 3 });
  expect(asked.at(-1)!.url).toBe(`/api/inbox/m/${LAPTOP}/spaces/${FAR}?since=3`);
});

test.skipIf(!hasDom)('a linked computer that refuses (too old, switched off) adds no rows and fails nothing', async () => {
  setSelfMachine(SELF, [
    { id: SELF, self: true, name: 'Studio' },
    { id: LAPTOP, name: 'Laptop', state: 'online', list_cursor: 1 },
  ]);
  serve((url) => (url === '/api/inbox/spaces' ? { spaces: [row(OWN, '2026-12-14T09:00:00.000Z', null)] } : new TypeError('device_route_not_found')));
  expect((await spacesApi.list()).map((r) => r.id)).toEqual([OWN]);
});

test.skipIf(!hasDom)('a write resent after a lost answer carries the same key; the next write a new one', async () => {
  let lose = true;
  const asked = serve(() => {
    if (lose) {
      lose = false;
      return new TypeError('Failed to fetch');
    }
    return { seq: 2, stage: 'writing', replayed: false };
  });
  const event = { type: 'message.posted', text: 'Ship it after the batch.' } as const;
  await expect(spacesApi.post(OWN, event)).rejects.toThrow();
  await spacesApi.post(OWN, event);
  await spacesApi.post(OWN, event);
  const keys = asked.map((a) => a.body?.idempotency_key);
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[0]);
});
