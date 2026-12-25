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
import { putList } from '../data/queries/list';
import { changeThread, heldThread, noteMissed, putThread, readMark, resetThreadReadsForTests, staleMachineThreads, staleThreads, useCurrentThread } from '../data/queries/thread';
import { hearMachines } from '../data/machineStates';
import { machineOf, rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { createStepsBus } from '../steps/useThreadSteps';

const hasDom = typeof document !== 'undefined';
const { CoordinatorWorker, WorkerHistory } = (hasDom ? await import('./CoordinatorWorker') : {}) as typeof import('./CoordinatorWorker');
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
const realTimeout = globalThis.setTimeout;
afterEach(() => {
  globalThis.setTimeout = realTimeout;
  Reflect.deleteProperty(document, 'visibilityState');
  act(() => root?.unmount());
  root = null;
  globalThis.fetch = realFetch;
  resetMachineRoutes();
  resetHeardForTests();
  resetThreadReadsForTests();
});

const THREADS = [['own', 'thr_own', null], ['linked', 'thr_far', 'ibx_01M4XXVG0ZCPSD10B1KPG7A6BA']] as const;
/** `ago`: at least 1 ms, or a read landing in the same millisecond passes for the copy it replaces (useCopy tells them apart by time). */
function start(id: string, machine: string | null, ago = 1) {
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

/** The window's waits run fifty times as fast. */
const FAST = 50;
const fastTime = () => void (globalThis.setTimeout = ((run: () => void, ms = 0) => realTimeout(run, ms / FAST)) as typeof setTimeout);
const pass = (ms: number) => act(() => new Promise((r) => realTimeout(r, ms / FAST)));
const goStale = (machine: string | null) => act(async () => (machine ? staleMachineThreads(client, machine) : staleThreads(client)));
const VIEWS = [['Decide', (id: string) => <Sitting id={id} />], ['a worker’s tab', (id: string) => <Worker id={id} visible />]] as const;

for (const [view, node] of VIEWS) for (const [name, id, machine] of THREADS) {
  test.skipIf(!hasDom)(`${name}: ${view} reads again after its reads failed before the connection was back, then stops`, async () => {
    start(id, machine);
    answer.resolve();
    await watched(node(id));
    fastTime();
    reachable = false;
    await goStale(machine);
    await pass(7_000);
    const failed = reads.length;
    // Back: marked stale again, which says nothing for a copy that already is. A linked computer's reads fail a while longer.
    await goStale(machine);
    if (machine) await pass(12_000);
    expect(reads.length - failed).toBeLessThanOrEqual(3);
    reachable = true;
    await pass(6_000);
    expect(el.textContent).toContain('New question');
    expect(el.textContent).not.toContain('Couldn');
    const landed = reads.length;
    await pass(12_000);
    expect(reads).toHaveLength(landed);
  });
}

test.skipIf(!hasDom)('the repeated reads wait while the tab is hidden, and end as Decide closes', async () => {
  start('thr_own', null);
  await watched(<Sitting id="thr_own" />);
  fastTime();
  reachable = false;
  await goStale(null);
  await pass(11_000);
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  await pass(6_000);
  const hidden = reads.length;
  await pass(20_000);
  expect(reads).toHaveLength(hidden);
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  expect(reads).toHaveLength(hidden + 1);
  await pass(500);
  await act(async () => root!.render(null));
  await pass(12_000);
  expect(reads).toHaveLength(hidden + 1);
});

test.skipIf(!hasDom)('a worker’s copy minutes old: no Working line while the list says the agent rests; at rest in both it is drawn', async () => {
  function Run() {
    return <p>{useCurrentThread('thr_own', true)?.run?.state ?? 'none'}</p>;
  }
  for (const [state, shown] of [['working', 'none'], ['stopped', 'stopped']] as const) {
    start('thr_own', null, 60_000);
    const now = Date.now;
    Date.now = () => now() - 60_000;
    putThread(client, 'thr_own', { ...(model('thr_own', 'q', 2) as object), run: { state, since: null } } as never, readMark());
    Date.now = now;
    putList(client, { serverSession: 's', cursor: 1, sections: [{ id: 'new', title: 'New', threads: [{ thread_id: 'thr_own', run: null }] }] } as never);
    await watched(<Run />);
    expect(el.textContent).toBe(shown);
  }
});

for (const [name, state, row] of [['its agent worked', 'working', false], ['its agent worked, the row open beside it', 'working', true], ['its agent rested', 'stopped', false]] as const) {
  test.skipIf(!hasDom)(`a computer that fell asleep while ${name}: hours later the worker's tab opens from the copy, with no working line`, async () => {
    function Run() {
      const held = useCurrentThread('thr_far', true);
      return <p>{held ? `drawn ${held.run?.state ?? 'no line'}` : 'none'}</p>;
    }
    start('thr_far', FAR);
    const now = Date.now;
    Date.now = () => now() - 5 * 3_600_000;
    putThread(client, 'thr_far', { ...(model('thr_far', 'q', 2) as object), run: { state, since: null } } as never, readMark());
    Date.now = now;
    putList(client, { serverSession: 's', cursor: 1, sections: [{ id: 'new', title: 'New', threads: [{ thread_id: 'thr_far', run: state === 'working' ? state : null }] }] } as never);
    if (row) await watched(<Worker id="thr_far" visible={false} />);
    await say('offline');
    const el2 = document.createElement('div');
    const other = createRoot(el2);
    await act(async () => other.render(<QueryClientProvider client={client}><Run /></QueryClientProvider>));
    expect(el2.textContent).toBe(state === 'working' ? 'drawn no line' : 'drawn stopped');
    // A record changes the copy without a read: the line stays away.
    await act(async () => changeThread(client, 'thr_far', (held) => ({ ...held, thread: { ...held.thread } })));
    await pass(1_000);
    expect(el2.textContent).toBe(state === 'working' ? 'drawn no line' : 'drawn stopped');
    await say('online');
    await act(async () => void putThread(client, 'thr_far', { ...(model('thr_far', 'q', 2) as object), run: { state, since: null } } as never, readMark()));
    await pass(1_000);
    expect(el2.textContent).toBe(`drawn ${state}`);
    await act(async () => other.unmount());
  });
}

for (const [view, node] of VIEWS) test.skipIf(!hasDom)(`${view}: reads that keep landing stale do not follow each other without end`, async () => {
  start('thr_far', THREADS[1][2]);
  answer.resolve();
  await watched(node('thr_far'));
  await pass(1_000);
  fastTime();
  const before = reads.length;
  await act(async () => {
    staleMachineThreads(client, THREADS[1][2]);
    noteMissed('thr_far', 50);
  });
  await pass(4_000);
  expect(reads.length - before).toBeLessThanOrEqual(4);
  await pass(12_000);
  expect(reads.length - before).toBeGreaterThan(4);
  expect(reads.length - before).toBeLessThanOrEqual(8);
});

for (const [name, id, machine] of THREADS) {
  test.skipIf(!hasDom)(`${name}: a worker's run line that moves while its tab's first read is out is read again`, async () => {
    start(id, machine);
    client.clear();
    const stepsBus = createStepsBus();
    const host = { stepsBus, trackLook: () => {}, refreshList: async () => null } as never;
    await watched(<CoordinatorWorker {...({ host, line: line(id), phone: false, target: null, active: true, visible: true, file: null, namedFile: null } as unknown as Parameters<typeof CoordinatorWorker>[0])} />);
    expect(reads).toHaveLength(1);
    await act(async () => stepsBus.emit({ runs: new Set(['thr_else']), steps: {} } as never));
    expect(reads).toHaveLength(1);
    await act(async () => stepsBus.emit({ runs: new Set([id]), steps: {} } as never));
    expect(reads).toHaveLength(2);
    // An older linked computer's move names none.
    await act(async () => stepsBus.emit('presence'));
    expect(reads).toHaveLength(3);
  });
}
