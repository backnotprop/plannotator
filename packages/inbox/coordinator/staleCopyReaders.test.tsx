/**
 * A copy read, put away, and overtaken while the news stream was down: a worker beside the coordinator and Decide never
 * draw it as current, for a thread of this Inbox and of a linked one. They read, and draw what the read brings.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { createInboxQueryClient } from '../data/client';
import { staleMachineRecord } from '../data/apply/stream';
import { hearFrom, noteMachine, resetHeardForTests } from '../data/heard';
import { heldThread, putThread, readMark, resetThreadReadsForTests, staleMachineThreads, staleThreads } from '../data/queries/thread';
import { hearMachines } from '../data/machineStates';
import { machineOf, rememberMachine, resetMachineRoutes } from '../inboxUrl';

const hasDom = typeof document !== 'undefined';
const { WorkerHistory } = (hasDom ? await import('./CoordinatorWorker') : {}) as typeof import('./CoordinatorWorker');
const { useSittingThread } = (hasDom ? await import('../decisions/sittingThread') : {}) as typeof import('../decisions/sittingThread');

const model = (id: string, prompt: string, cursor: number) =>
  ({ serverSession: 's', cursor, thread: { thread_id: id, project: { id: 'prj' }, subject: id, resolved_at: null, messages: [{ id: 'msg_ask', body: 'x', author: { kind: 'agent' }, questions: [{ message_id: 'msg_ask', key: 'q', prompt, kind: 'single', state: 'open' }] }] } }) as never;

const realFetch = globalThis.fetch;
let root: Root | null = null;
let client: QueryClient;
let reads: string[] = [];
let answer = Promise.withResolvers<void>();
let up = true;
let reachable = true;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  globalThis.fetch = realFetch;
  resetMachineRoutes();
  resetHeardForTests();
  resetThreadReadsForTests();
});

const THREADS = [['own', 'thr_own', null], ['linked', 'thr_far', 'ibx_01M4XXVG0ZCPSD10B1KPG7A6BA']] as const;
function start(id: string, machine: string | null, ago = 0) {
  reads = [];
  up = true;
  reachable = true;
  answer = Promise.withResolvers<void>();
  client = createInboxQueryClient();
  hearFrom(() => up);
  if (machine) {
    rememberMachine([id], machine);
    expect(machineOf(id)).toBe(machine);
    noteMachine({ id: machine, state: 'online' });
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/threads/')) reads.push(String(input));
    if (!reachable) return Response.json({ error: 'asleep', code: 'machine_offline' }, { status: 503 });
    await answer.promise;
    return Response.json(model(id, 'New question', 9));
  }) as typeof fetch;
  const now = Date.now;
  Date.now = () => now() - ago;
  putThread(client, id, model(id, 'Old question', 1), readMark());
  Date.now = now;
  root = createRoot(document.createElement('div'));
}
/** The stream drops, the thread moves on unheard, the stream is back and marks what it may have missed. */
const missNews = (machine: string | null) => act(async () => {
  up = false;
  if (machine) staleMachineThreads(client, machine);
  else staleThreads(client);
  up = true;
});
let el: HTMLElement;
const draw = async (node: ReactNode) => {
  el ??= document.createElement('div');
  await act(async () => root!.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
};
const settle = () => act(async () => {
  answer.resolve();
  await new Promise((r) => setTimeout(r, 20));
});
const seen: string[] = [];
const watched = (node: ReactNode) => {
  const host = document.createElement('div');
  root!.unmount();
  root = createRoot(host);
  el = host;
  return draw(node);
};
const line = (id: string) => ({ id, row: { last_at: '2026-12-24T10:00:00.000Z' }, thread: { id }, place: { group: 'needs_you', why: null }, entry: {} }) as never;
const Worker = ({ id, visible }: { id: string; visible: boolean }) => <WorkerHistory line={line(id)} visible={visible} open={() => {}} />;
function Sitting({ id }: { id: string }) {
  const prompt = useSittingThread(id).held?.thread.messages[0]!.questions![0]!.prompt ?? 'none';
  seen.push(prompt);
  return <p>{prompt}</p>;
}

for (const [name, id, machine] of THREADS) {
  test.skipIf(!hasDom)(`${name}: a worker's tab opened again after news was missed shows no old question`, async () => {
    start(id, machine);
    await missNews(machine);
    await watched(<Worker id={id} visible />);
    expect(reads).toHaveLength(1);
    expect(el.textContent).toContain('Loading');
    expect(el.textContent).not.toContain('Old question');
    await settle();
    expect(el.textContent).toContain('New question');
  });

  test.skipIf(!hasDom)(`${name}: a worker's tab kept while hidden shows no old question when it is back`, async () => {
    start(id, machine);
    await watched(<Worker id={id} visible={false} />);
    expect(el.textContent).toContain('Old question');
    await missNews(machine);
    expect(heldThread(client, id)).toBeDefined();
    await draw(<Worker id={id} visible />);
    expect(el.textContent).not.toContain('Old question');
    await settle();
    expect(el.textContent).toContain('New question');
  });

  test.skipIf(!hasDom)(`${name}: Decide reads a thread whose hours-old copy missed news, and one that misses it while open`, async () => {
    start(id, machine, 5 * 3_600_000);
    await missNews(machine);
    seen.length = 0;
    await watched(<Sitting id={id} />);
    expect(reads).toHaveLength(1);
    await settle();
    expect(seen).not.toContain('Old question');
    expect(el.textContent).toBe('New question');
    await missNews(machine);
    await settle();
    expect(reads).toHaveLength(2);
  });
}

test.skipIf(!hasDom)('while the stream is down a copy nothing marked yet is not drawn either; a current one is, with no read by Decide', async () => {
  start('thr_own', null);
  up = false;
  seen.length = 0;
  await watched(<Sitting id="thr_own" />);
  expect(seen).toEqual(['none']);
  expect(reads).toHaveLength(1);
  await settle();
  expect(el.textContent).toBe('New question');

  start('thr_own', null);
  await watched(<Sitting id="thr_own" />);
  expect(el.textContent).toBe('Old question');
  expect(reads).toHaveLength(0);
});

const FAR = THREADS[1][2];
const say = (state: string, list_cursor = 1) => act(async () => {
  reachable = state === 'online';
  hearMachines(client, [{ id: FAR, state, self: false, list_cursor }] as never);
});

for (const [name, view] of [['Decide', <Sitting id="thr_far" />], ['a worker’s tab', <Worker id="thr_far" visible />]] as const) {
  test.skipIf(!hasDom)(`a computer asleep: ${name} draws the copy that was current as it went, hours later too, and reads again as it is back`, async () => {
    start('thr_far', FAR, 5 * 3_600_000);
    await say('connecting');
    await say('offline');
    await say('offline');
    await watched(view);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(el.textContent).toContain('Old question');
    const before = reads.length;
    await say('online', 9);
    expect(reads.length).toBeGreaterThan(before);
    await settle();
    expect(el.textContent).toContain('New question');
    expect(el.textContent).not.toContain('Old question');
  });
}

for (const [name, miss] of [
  ['missed news while it was online', async () => { await missNews(FAR); await say('offline'); }],
  ['is behind its last number', () => say('offline', 9)],
  ['was too old to talk to first', async () => { await say('needs_update'); await say('offline'); }],
  ['hears of news since', async () => { await say('offline'); staleMachineRecord(client, FAR, 9, { kind: 'question', id: 'q', thread_id: 'thr_far', question: {} } as never); }],
] as const) {
  test.skipIf(!hasDom)(`a computer asleep: a copy that ${name} is not drawn`, async () => {
    start('thr_far', FAR);
    await miss();
    seen.length = 0;
    await watched(<Sitting id="thr_far" />);
    expect(seen).toEqual(['none']);
  });
}

test.skipIf(!hasDom)('back online with news missed: the copy left from before is not drawn until a read lands', async () => {
  start('thr_far', FAR);
  await say('offline');
  await say('online', 9);
  seen.length = 0;
  await watched(<Sitting id="thr_far" />);
  expect(seen).toEqual(['none']);
  await settle();
  expect(el.textContent).toBe('New question');
});
