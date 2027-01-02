/**
 * Decisions are read again only as a row's `decide_key` moves (decisions/model.ts `decideKeyOf`): an agent's progress in
 * an asking thread read 44 KB and 13 KB each time. What regresses: progress reads them again; or, worse, a decision
 * that moved, a read that failed, or a linked computer that answered late or came back leaves an old card on screen.
 * App's own wiring over a stubbed read. DOM-gated (DOM_TESTS=1).
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act, useCallback, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxDecision, InboxListRow } from '@plannotator/core/inbox-types';
import type { SettingsModel } from './api';
import type { DecideSitting } from './app/useDecideSitting';
import { newDecisionWatch, type DecisionWatch } from './decisions/model';
import { rememberMachine } from './inboxUrl';
import { INBOX_FIRST_ID, type InboxDef } from '../shared/inbox/inbox-set';
import { showInbox, takeInboxes } from './inboxes/current';
import type { ListModel } from './api';

const hasDom = typeof document !== 'undefined';
const { useDecideSitting } = (hasDom ? await import('./app/useDecideSitting') : {}) as typeof import('./app/useDecideSitting');
const { readKeptDecisions, rereadDecisions } = (hasDom ? await import('./decisions/keptRead') : {}) as typeof import('./decisions/keptRead');
const { useDecisionQueue } = (hasDom ? await import('./decisions/useDecisionQueue') : {}) as typeof import('./decisions/useDecisionQueue');
const { useInboxHere } = (hasDom ? await import('./inboxes/useInboxes') : {}) as typeof import('./inboxes/useInboxes');

const FAR = 'ibx_01HXXXXXXXXXXXXXXXXXXXXXXX';
let settings: SettingsModel;
const openQueue = () => {};
const refreshList = async () => null;
const rowOf = (id: string, over: object) => ({ thread_id: id, last_at: '1', questions: { open: 1, picked: 0 }, ...over }) as unknown as InboxListRow;

let root: Root;
let realFetch: typeof fetch;
let kept: boolean[];
let queue: number;
let queueBehind: boolean | undefined;
let answer: (fresh?: boolean) => Promise<{ decisions: InboxDecision[]; behind?: boolean }>;
let show: (row: InboxListRow | null, back?: number) => Promise<void>;
/** The number on the thread's "Decide these N"; null: not offered. */
let offered: number | null;
let watch: DecisionWatch;

const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

beforeEach(() => {
  if (!hasDom) return;
  jest.useFakeTimers();
  realFetch = globalThis.fetch;
  kept = [];
  queue = 0;
  answer = async () => ({ decisions: [] });
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input instanceof Request ? input.url : input).includes('queue=1')) queue += 1;
    return Response.json(await answer());
  }) as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

async function open(first: InboxListRow) {
  settings = { decision_mode: { on: true } } as unknown as SettingsModel;
  const id = first.thread_id;
  function Window({ row, back }: { row: InboxListRow | null; back: number }) {
    const [decisions, setDecisions] = useState<InboxDecision[] | null>(null);
    const [decide, setDecide] = useState<DecideSitting | null>(null);
    const decideOpener = useRef<HTMLElement | null>(null);
    const decisionWatch = useRef(newDecisionWatch());
    watch = decisionWatch.current;
    const rows = new Map(row ? [[id, row]] : []);
    const refreshDecisions = useCallback((fresh?: boolean) => readKeptDecisions((_workers, _threads, fresh) => (kept.push(fresh), answer(fresh)), decisionWatch.current, setDecisions, fresh === true), []);
    const { decideInThread, decisionsTouched } = useDecideSitting({ settings, decisions, setDecisions, decide, setDecide, decideOpener, decisionWatch, refreshDecisions, refreshList, route: { page: 'inbox', thread: id, file: null, ref: null }, rows, back });
    offered = decideInThread(id)?.count ?? null;
    touched = decisionsTouched;
    read = refreshDecisions;
    queueBehind = useDecisionQueue(true, false, rows, openQueue, back).decisionQueue?.behind;
    return null;
  }
  root = createRoot(document.createElement('div'));
  show = async (row, back = 0) => {
    act(() => root.render(<Window row={row} back={back} />));
    await settle();
  };
  await show(first);
  kept.length = 0;
  queue = 0;
}
let read: (fresh?: boolean) => Promise<boolean>;
let touched: (records: { any: boolean; threads: Set<string>; applied: Set<string>; own: Set<string> }) => boolean;
const card = (thread: string, key: string) => ({ id: `${thread}/${key}`, thread: { id: thread }, ...(thread === 'msg_far' ? { machine: FAR } : {}) }) as unknown as InboxDecision;
const recordOf = (id: string) => ({ any: false, threads: new Set([id]), applied: new Set<string>(), own: new Set<string>() });

for (const [where, id, far] of [['own', 'msg_own', false], ['linked', 'msg_far', true]] as const) {
  test.skipIf(!hasDom)(`${where} thread: its agent's progress reads no decisions; one that moved reads each once`, async () => {
    if (far) rememberMachine([id], FAR);
    await open(rowOf(id, { decide_key: 'k1' }));
    await show(rowOf(id, { decide_key: 'k1', last_at: '2' }));
    expect(touched(recordOf(id))).toBe(false);
    expect([kept, queue]).toEqual([[], 0]);
    // A linked computer's are asked fresh: it answers with what it last gave otherwise.
    await show(rowOf(id, { decide_key: 'k2', last_at: '3' }));
    expect([kept, queue]).toEqual([[far], 1]);
    await show(rowOf(id, { decide_key: '', last_at: '4', questions: { open: 0, picked: 0 } }));
    expect([kept, queue]).toEqual([[far, far], 2]);
  });
}

test.skipIf(!hasDom)('an older linked computer sends no key: any news of an asking thread reads them', async () => {
  rememberMachine(['msg_old'], FAR);
  await open(rowOf('msg_old', {}));
  await show(rowOf('msg_old', { last_at: '2' }));
  expect([kept, queue]).toEqual([[true], 1]);
});

test.skipIf(!hasDom)('a read that failed, and one a linked computer was too late for, go again by themselves until whole', async () => {
  await open(rowOf('msg_own', { decide_key: 'k1' }));
  answer = async () => { throw new Error('offline'); };
  await show(rowOf('msg_own', { decide_key: 'k2' }));
  expect([kept.length, queue]).toEqual([1, 1]);
  answer = async () => ({ decisions: [], behind: true });
  await act(async () => void jest.advanceTimersByTime(5_000));
  await settle();
  expect([kept.length, queue]).toEqual([2, 2]);
  expect(queueBehind).toBe(true);
  answer = async () => ({ decisions: [] });
  await act(async () => void jest.advanceTimersByTime(10_000));
  await settle();
  expect([kept.length, queue]).toEqual([3, 3]);
  expect(queueBehind).toBe(false);
  await act(async () => void jest.advanceTimersByTime(600_000));
  await settle();
  expect([kept.length, queue]).toEqual([3, 3]);
  // One App sends itself (a snooze moved, a reconnect) too.
  answer = async () => { throw new Error('offline'); };
  await act(async () => void (await read()));
  answer = async () => ({ decisions: [] });
  await act(async () => void jest.advanceTimersByTime(5_000));
  await settle();
  expect(kept.length).toBe(5);
});

test.skipIf(!hasDom)('a linked computer that comes back is read again: what it gave while away was its last', async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_far', { decide_key: 'k1' }));
  await show(rowOf('msg_far', { decide_key: 'k1' }), 1);
  expect([kept, queue]).toEqual([[true], 1]);
});

test.skipIf(!hasDom)('a watched thread with no row here (archived) still follows its records', async () => {
  await open(rowOf('msg_own', { decide_key: 'k1' }));
  watch.threads.add('msg_archived');
  expect(touched(recordOf('msg_archived'))).toBe(true);
});

/** As the Inbox answers: a plain read has what the linked computer last gave, at once; a fresh one asks it, and lands when `lands` is called. */
function linkedComputer() {
  const far = { now: [] as InboxDecision[], gave: [] as InboxDecision[], own: [] as InboxDecision[], lands: [] as (() => void)[] };
  answer = async (fresh) => {
    if (fresh) {
      const own = far.own;
      await new Promise<void>((done) => far.lands.push(done));
      far.gave = far.now;
      return { decisions: [...own, ...far.gave] };
    }
    return { decisions: [...far.own, ...far.gave] };
  };
  return far;
}

test.skipIf(!hasDom)("a plain read beside a linked computer's fresh one brings this computer's cards at once, and never costs the fresh answer", async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_far', { decide_key: 'k1' }));
  const far = linkedComputer();
  far.now = [card('msg_far', 'q-1')];
  await show(rowOf('msg_far', { decide_key: 'k2' }));
  expect(kept).toEqual([true]);
  watch.threads.add('msg_own');
  far.own = [card('msg_own', 'q-1')];
  await act(async () => void (await read()));
  expect([watch.counts.get('msg_own'), offered]).toEqual([1, null]);
  far.lands.shift()!();
  await settle();
  expect([watch.counts.get('msg_own'), offered]).toEqual([1, 1]);
});

test.skipIf(!hasDom)('a plain read sent beside a fresh one that lands after it does not bring the old cards back', async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_far', { decide_key: 'k1' }));
  const far = linkedComputer();
  far.now = [card('msg_far', 'q-1')];
  const plain = answer;
  let late = () => {};
  await show(rowOf('msg_far', { decide_key: 'k2' }));
  answer = async (fresh) => { const got = await plain(fresh); await new Promise<void>((done) => (late = done)); return got; };
  void read();
  await settle();
  answer = plain;
  far.lands.shift()!();
  await settle();
  late();
  await settle();
  expect(offered).toBe(1);
});

test.skipIf(!hasDom)('a plain read that lands leaves the retry a fresh one owes', async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_far', { decide_key: 'k1' }));
  answer = async () => { throw new Error('offline'); };
  await show(rowOf('msg_far', { decide_key: 'k2' }));
  answer = async () => ({ decisions: [] });
  await act(async () => void (await read()));
  expect(kept).toEqual([true, false]);
  await act(async () => void jest.advanceTimersByTime(5_000));
  await settle();
  expect(kept).toEqual([true, false, true]);
});

test.skipIf(!hasDom)('a plain read does not count as the read a linked thread owes for its new key', async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_far', { decide_key: 'k1' }));
  watch.keyOf = () => 'k2/';
  await act(async () => void (await read()));
  await show(rowOf('msg_far', { decide_key: 'k2' }));
  expect(kept).toEqual([false, true]);
});

test.skipIf(!hasDom)('a snooze that ends on a linked thread brings its questions back', async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_far', { decide_key: 'k1', snoozed: { until: '2026-12-26T09:00:00.000Z' } }));
  const far = linkedComputer();
  far.now = [card('msg_far', 'q-1')];
  await show(rowOf('msg_far', { decide_key: 'k1', snoozed: null }));
  far.lands.shift()?.();
  await settle();
  expect(offered).toBe(1);
});

for (const [where, id] of [['own', 'msg_own'], ['linked', 'msg_far']] as const) {
  test.skipIf(!hasDom)(`${where} thread that leaves the list loses its "Decide these N"`, async () => {
    if (id === 'msg_far') rememberMachine([id], FAR);
    answer = async () => ({ decisions: [card(id, 'q-1')] });
    await open(rowOf(id, { decide_key: 'k1' }));
    expect(offered).toBe(1);
    answer = async () => ({ decisions: [] });
    await show(null);
    expect(offered).toBeNull();
    expect(kept).toEqual([id === 'msg_far']);
  });
}

test.skipIf(!hasDom)("this computer's own card never waits for a linked computer that hangs", async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_own', { decide_key: 'k1' }));
  const far = linkedComputer();
  void read(true);
  far.own = [card('msg_own', 'q-1')];
  await show(rowOf('msg_own', { decide_key: 'k2' }));
  expect(offered).toBe(1);
});

test.skipIf(!hasDom)("a snooze that ends here before it does on its own computer brings its questions once it ends there", async () => {
  rememberMachine(['msg_far'], FAR);
  await open(rowOf('msg_far', { decide_key: 'k1', snoozed: { until: '2026-12-26T09:00:00.000Z' } }));
  const far = linkedComputer();
  const lands = async () => { far.lands.splice(0).forEach((land) => land()); await settle(); };
  await show(rowOf('msg_far', { decide_key: 'k1', snoozed: null }));
  await lands();
  expect(offered).toBeNull();
  far.now = [card('msg_far', 'q-1')];
  await act(async () => rereadDecisions(watch, read));
  await lands();
  expect(offered).toBe(1);
});

test.skipIf(!hasDom)('a read that lands after a later one failed leaves the retry that one owes', async () => {
  await open(rowOf('msg_own', { decide_key: 'k1' }));
  let land = () => {};
  answer = () => new Promise((done) => (land = () => done({ decisions: [] })));
  void read();
  await settle();
  answer = async () => { throw new Error('offline'); };
  await act(async () => void (await read()));
  land();
  await settle();
  answer = async () => ({ decisions: [card('msg_own', 'q-1')] });
  await act(async () => void jest.advanceTimersByTime(5_000));
  await settle();
  expect(offered).toBe(1);
});

test.skipIf(!hasDom)('decision mode off and on again asks a linked thread fresh', async () => {
  rememberMachine(['msg_far'], FAR);
  const row = rowOf('msg_far', { decide_key: 'k1' });
  await open(row);
  const far = linkedComputer();
  far.now = [card('msg_far', 'q-1')];
  settings = { decision_mode: { on: false } } as unknown as SettingsModel;
  await show(row);
  settings = { decision_mode: { on: true } } as unknown as SettingsModel;
  await show(row);
  far.lands.splice(0).forEach((land) => land());
  await settle();
  expect(offered).toBe(1);
});

test.skipIf(!hasDom)("a question in an Inbox the window is not showing reaches the notices' queue, and never the shown one's", async () => {
  const work = `box_${'0'.repeat(25)}1` as InboxDef['id'];
  const def = (id: InboxDef['id'], name: string): InboxDef => ({ id, name, colour: 'green', created_at: '' });
  takeInboxes([def(INBOX_FIRST_ID, 'Inbox'), def(work, 'Work')]);
  showInbox(INBOX_FIRST_ID);
  // As the Inbox answers: a read that names an Inbox gets that one's alone.
  const waiting = [{ inbox: INBOX_FIRST_ID as string, thread: 'msg_here' }];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const asked = new URL(String(input instanceof Request ? input.url : input), 'http://localhost').searchParams.get('inbox');
    return Response.json({ decisions: waiting.filter((q) => !asked || q.inbox === asked).map((q) => card(q.thread, 'q-1')) });
  }) as typeof fetch;
  let queues: ReturnType<typeof useDecisionQueue>;
  function Window({ list }: { list: ListModel }) {
    useInboxHere(list, null, null);
    queues = useDecisionQueue(true, false, list.sections.flatMap((section) => section.threads), openQueue);
    return null;
  }
  const listed = () => ({ sections: [{ id: 'waiting', threads: waiting.map((q) => rowOf(q.thread, { inbox: q.inbox, decide_key: 'k1' })) }] }) as unknown as ListModel;
  const threads = () => [queues.noticeQueue, queues.decisionQueue].map((queue) => queue?.items.map((item) => item.thread.id));
  root = createRoot(document.createElement('div'));
  try {
    act(() => root.render(<Window list={listed()} />));
    await settle();
    expect(threads()).toEqual([['msg_here'], ['msg_here']]);
    waiting.push({ inbox: work, thread: 'msg_work' });
    act(() => root.render(<Window list={listed()} />));
    await settle();
    expect(threads()).toEqual([['msg_here', 'msg_work'], ['msg_here']]);
    expect(queues!.decisionQueue!.count).toBe(1);
    act(() => showInbox(work));
    await settle();
    expect(threads()).toEqual([['msg_here', 'msg_work'], ['msg_work']]);
  } finally {
    act(() => { showInbox(INBOX_FIRST_ID); takeInboxes(undefined); });
  }
});
