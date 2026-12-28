/** Read threads the window keeps to draw at once: never too many or too much, never a run line that is not so now. */
import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider, QueryObserver, type QueryClient } from '@tanstack/react-query';
import { createInboxQueryClient, THREAD_KEEP, THREAD_KEEP_BYTES, THREAD_KEEP_LOW, THREAD_KEEP_MS } from './client';
import { inboxKeys } from './keys';
import { putList } from './queries/list';
import { changeThread, heldThread, putThread, showableThread, useHeldThread } from './queries/thread';
import { trimThreads } from './queries/threadKeep';

const model = (id: string, words = 10, extra: object = {}) =>
  ({ serverSession: 's', cursor: 1, thread: { thread_id: id, project: { id: 'prj' }, subject: id, resolved_at: null, messages: [{ id, body: 'x'.repeat(words) }] }, ...extra }) as never;
const ids = (client: QueryClient) => client.getQueryCache().findAll({ queryKey: inboxKeys.threads() }).map((q) => q.queryKey[2] as string);
const put = (client: QueryClient, id: string, at: number, words?: number, extra?: object) => {
  const now = Date.now;
  Date.now = () => at;
  try {
    putThread(client, id, model(id, words, extra));
  } finally {
    Date.now = now;
  }
};
const listed = (client: QueryClient, id: string, run: string | null) => putList(client, { serverSession: 's', cursor: 1, sections: [{ id: 'new', title: 'New', threads: [{ thread_id: id, run }] }] } as never);

test('the least recently read go first, by count, by size and by age; the one on screen stays', () => {
  const t = Date.now() - 1_000;
  const many = createInboxQueryClient();
  const stop = new QueryObserver(many, { queryKey: inboxKeys.thread('t0'), enabled: false }).subscribe(() => {});
  for (let i = 0; i <= THREAD_KEEP + 2; i++) put(many, `t${i}`, t + i);
  expect(ids(many)).toHaveLength(THREAD_KEEP + 1);
  expect(['t0', 't1', 't2', 't3'].map((id) => ids(many).includes(id))).toEqual([true, false, false, true]);
  trimThreads(many, true);
  expect(ids(many)).toHaveLength(THREAD_KEEP_LOW + 1);
  expect(ids(many)).toContain('t0');
  stop();

  const big = createInboxQueryClient();
  for (let i = 0; i < 4; i++) put(big, `b${i}`, t + i, THREAD_KEEP_BYTES * 0.4);
  expect(ids(big)).toEqual(['b2', 'b3']);

  const one = createInboxQueryClient();
  put(one, 'small', t);
  put(one, 'huge', t + 1, THREAD_KEEP_BYTES + 1);
  expect(ids(one)).toEqual(['small']);

  const old = createInboxQueryClient();
  put(old, 'o', t);
  trimThreads(old, false, t + THREAD_KEEP_MS + 1);
  expect(ids(old)).toEqual([]);
});

test("a launched thread's copy is drawn only while the list's row and the copy say the same work; at rest the row hides a failure", () => {
  const client = createInboxQueryClient();
  const now = Date.now();
  put(client, 'rests', now, 10, { run: null });
  put(client, 'works', now, 10, { run: { state: 'working', since: null } });
  put(client, 'failed', now, 10, { run: { state: 'failed', since: null } });
  const drawn = (id: string, run: string | null) => (listed(client, id, run), showableThread(client, id) !== null);
  expect([drawn('rests', null), drawn('rests', 'working'), drawn('works', 'working'), drawn('works', null), drawn('failed', null)]).toEqual([false, false, true, false, false]);
});

test.skipIf(typeof document === 'undefined')("an old copy's Working line has no time and no silence until the open's read lands, also a read that changes nothing", async () => {
  const client = createInboxQueryClient();
  const run = { state: 'working', since: '2026-12-23T09:00:00.000Z', silent: true, silent_since: '2026-12-23T09:01:00.000Z' };
  put(client, 'w', Date.now() - 3_600_000, 10, { run });
  listed(client, 'w', 'working');
  const drawn: unknown[] = [];
  function Pane() {
    const line = useHeldThread('w')?.run;
    drawn.push(line && [line.since, line.silent, line.silent_since]);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<QueryClientProvider client={client}><Pane /></QueryClientProvider>));
  expect(drawn.at(-1)).toEqual([null, undefined, undefined]);
  const record = () => act(async () => {
    changeThread(client, 'w', (held) => ({ ...held, thread: { ...held.thread } }));
    await new Promise((r) => setTimeout(r, 0));
  });
  await record();
  expect(drawn.at(-1)).toEqual([null, undefined, undefined]);
  const before = heldThread(client, 'w');
  await act(async () => {
    putThread(client, 'w', model('w', 10, { run }));
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(heldThread(client, 'w')).toBe(before!);
  expect(drawn.at(-1)).toEqual([run.since, true, run.silent_since]);
  act(() => root.unmount());
});

test.skipIf(typeof document === 'undefined')('a copy not drawn as the thread opened stays so when a record changes it, until a read lands', async () => {
  const client = createInboxQueryClient();
  put(client, 'w', Date.now() - 60_000, 10, { run: { state: 'working', since: null } });
  listed(client, 'w', null);
  let drawn = false;
  function Pane() {
    drawn = useHeldThread('w') !== null;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<QueryClientProvider client={client}><Pane /></QueryClientProvider>));
  const then = (write: () => void) => act(async () => {
    write();
    await new Promise((r) => setTimeout(r, 0));
  });
  await then(() => changeThread(client, 'w', (held) => ({ ...held, thread: { ...held.thread } })));
  expect(drawn).toBe(false);
  await then(() => putThread(client, 'w', model('w', 10, { run: null })));
  expect(drawn).toBe(true);
  act(() => root.unmount());
});

test.skipIf(typeof document === 'undefined')('a big copy leaves the press its frame and is drawn in the next; a small one is drawn at once', async () => {
  const client = createInboxQueryClient();
  put(client, 'small', Date.now());
  put(client, 'big', Date.now(), 3_000_000);
  const drawn: Record<string, boolean[]> = { small: [], big: [] };
  function Pane({ id }: { id: string }) {
    drawn[id]!.push(useHeldThread(id) !== null);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Pane id="small" /><Pane id="big" /></QueryClientProvider>);
  });
  expect([drawn.small![0], drawn.big![0]]).toEqual([true, false]);
  await act(() => new Promise((r) => setTimeout(r, 100)));
  expect(drawn.big!.at(-1)).toBe(true);
  act(() => root.unmount());
});
