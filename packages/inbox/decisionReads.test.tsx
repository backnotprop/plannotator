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

const hasDom = typeof document !== 'undefined';
const { useDecideSitting } = (hasDom ? await import('./app/useDecideSitting') : {}) as typeof import('./app/useDecideSitting');
const { readKeptDecisions } = (hasDom ? await import('./decisions/keptRead') : {}) as typeof import('./decisions/keptRead');
const { useDecisionQueue } = (hasDom ? await import('./decisions/useDecisionQueue') : {}) as typeof import('./decisions/useDecisionQueue');

const FAR = 'ibx_01HXXXXXXXXXXXXXXXXXXXXXXX';
const settings = { decision_mode: { on: true } } as unknown as SettingsModel;
const openQueue = () => {};
const refreshList = async () => null;
const rowOf = (id: string, over: object) => ({ thread_id: id, last_at: '1', questions: { open: 1, picked: 0 }, ...over }) as unknown as InboxListRow;

let root: Root;
let realFetch: typeof fetch;
let kept: boolean[];
let queue: number;
let answer: () => Promise<{ decisions: InboxDecision[]; behind?: boolean }>;
let show: (row: InboxListRow, back?: number) => Promise<void>;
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
  function Window({ row, back }: { row: InboxListRow; back: number }) {
    const [decisions, setDecisions] = useState<InboxDecision[] | null>(null);
    const [decide, setDecide] = useState<DecideSitting | null>(null);
    const decideOpener = useRef<HTMLElement | null>(null);
    const decisionWatch = useRef(newDecisionWatch());
    watch = decisionWatch.current;
    const rows = new Map([[row.thread_id, row]]);
    const refreshDecisions = useCallback((fresh?: boolean) => readKeptDecisions(() => (kept.push(fresh === true), answer()), decisionWatch.current, setDecisions), []);
    const { decideInThread, decisionsTouched } = useDecideSitting({ settings, decisions, setDecisions, decide, setDecide, decideOpener, decisionWatch, refreshDecisions, refreshList, route: { page: 'inbox', thread: row.thread_id, file: null, ref: null }, rows, back });
    decideInThread(row.thread_id);
    touched = decisionsTouched;
    read = refreshDecisions;
    useDecisionQueue(true, false, rows, openQueue, back);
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
let read: () => Promise<boolean>;
let touched: (records: { any: boolean; threads: Set<string>; applied: Set<string>; own: Set<string> }) => boolean;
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
  answer = async () => ({ decisions: [] });
  await act(async () => void jest.advanceTimersByTime(10_000));
  await settle();
  expect([kept.length, queue]).toEqual([3, 3]);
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
