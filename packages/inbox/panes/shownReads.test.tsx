/**
 * The reads that follow every thread on screen (panes/shownReads.ts, mounted through usePaneOpens.ts as App mounts
 * it), with two panes as a second pane will have them: what one open thread was read for before (records, a
 * catch-up, a linked machine's frames, its held writes, a launched session, a stale copy) now reads each thread on
 * screen, and only the ones it concerns.
 *
 * What regresses: a record, frame or stale copy of the other pane's thread leaving it unread; a read of a thread
 * the records owe nothing; a read of a thread no pane shows; without the switch, any read other than main's for the
 * address's thread (another thread, a second read, a promise to wait on where main had none); a pane kept off the
 * page read on every write, or left unread once back after a read passed it by.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { inboxKeys } from '../data/keys';
import type { InboxListRow, InboxMessageWire, InboxRun, InboxThread } from '@plannotator/core/inbox-types';
import type { ListModel, ThreadModel } from '../api';
import { putThread, readMark, staleThread } from '../data/queries/thread';
import { rememberMachine, setSelfMachine } from '../inboxUrl';
import { newRecordBatch } from '../openThreadReads';
import { createKeyedSignal } from '../signal';
import { STALE_OPEN_MS } from '../threadFlights';
import { focusPane, singlePane, split, type PaneSet } from './model';
import type { PaneReads } from './paneReads';
import { MACHINE_THREAD_WAIT_MS, type ShownReads } from './shownReads';
import { usePaneOpening, usePaneReads, useShownReads } from './usePaneOpens';

const hasDom = typeof document !== 'undefined';
const MACHINE = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZZ';
const PROJECT = { id: 'prj_1', key: 'billing-abcdef', name: 'billing', root: '/work/billing', created_at: '2026-10-12T09:00:00.000Z', repo: null, repo_known: true as const };

function threadOf(id: string, extra: Partial<InboxMessageWire> = {}): InboxThread {
  const message: InboxMessageWire = {
    id,
    project_id: PROJECT.id,
    thread_id: id,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' },
    subject: id,
    body: 'message',
    created_at: '2026-10-12T17:10:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    seq: 2,
    ...extra,
  };
  return { thread_id: id, project: PROJECT, subject: id, thread_name: null, resolved_at: null, messages: [message] };
}

/** A thread the person's own start command began (inbox-own-start.ts): to its cloud agent, no `launch` on any message. */
const OWN_STARTED = threadOf('thr_b', { author: { kind: 'person' }, started_by_person: true, to: { host: 'cloud', session: 'cloud.0123456789ab' } });
const OWN_RUN: InboxRun = { state: 'starting', launch_id: 'own_0123456789abcdef', agent: 'claude-code', project: 'billing', folder: '/work/billing', since: '2026-10-12T17:10:00.000Z', again: false, stopped_by_person: false, cause: null, untrusted: false, no_retry: true, attach_command: null, own: { name: 'boxd', link: 'starting', stop_command: true } };

const row = (threadId: string) => ({ thread_id: threadId, priority: null, snoozed: false, resolved_at: null }) as unknown as InboxListRow;
const listOf = (...threads: string[]) => ({ sections: [{ id: 'new', title: 'New', threads: threads.map(row) }] }) as unknown as ListModel;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  jest.useRealTimers();
});

/** Two panes open on `a` (active) and `b`, both read; then every read the test makes is counted in `asked`. */
async function mountTwo(a: string, b: string, list: ListModel, threads: Record<string, InboxThread> = {}, runs: Record<string, InboxRun> = {}) {
  const panes = focusPane(split(singlePane(a), 'main', { id: 'p2', thread: b }, 'right'), 'main');
  const w = await mountWith(panes, true, { thread: a }, list, threads, runs);
  expect(w.asked.sort()).toEqual([a, b].sort());
  w.asked.length = 0;
  return w;
}

/** Without the switch: the one pane on the address's thread (`address.thread`, which the test moves), read. */
async function mountOne(address: { thread: string | null }, list: ListModel) {
  const w = await mountWith(singlePane(address.thread), false, address, list, {});
  w.asked.length = 0;
  return w;
}

async function mountWith(panes: PaneSet, splitOn: boolean, address: { thread: string | null }, list: ListModel, threads: Record<string, InboxThread>, runs: Record<string, InboxRun> = {}, first: Promise<void> | null = null) {
  const client = new QueryClient();
  const asked: string[] = [];
  const out: { reads: PaneReads | null; shown: ShownReads | null } = { reads: null, shown: null };
  const deps = {
    client,
    read: async (threadId: string): Promise<ThreadModel> => {
      asked.push(threadId);
      if (asked.length === 1) await first;
      return { serverSession: 's', cursor: 1, thread: threads[threadId] ?? threadOf(threadId), ...(runs[threadId] ? { run: runs[threadId] } : {}) };
    },
    drawReady: async () => {},
    latest: () => list,
    firstList: () => ({ done: true, promise: Promise.resolve() }),
    filesSignals: createKeyedSignal(),
  };
  function Window({ panes }: { panes: PaneSet }) {
    const reads = usePaneReads(deps, panes);
    usePaneOpening(reads, panes, () => {});
    out.shown = useShownReads(reads, { latest: deps.latest, filesSignals: deps.filesSignals, split: splitOn, open: () => address.thread }, client);
    out.reads = reads;
    return null;
  }
  const el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => {
    root!.render(<Window panes={panes} />);
    await flush();
  });
  return { client, asked, shown: () => out.shown!, reads: () => out.reads! };
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const settle = (step: () => unknown) =>
  act(async () => {
    step();
    await flush();
  });

describe.skipIf(!hasDom)('reads that follow every thread on screen', () => {
  test("a pause's records read the thread they name, in whichever pane; one gone from the list is read too", async () => {
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'));
    await settle(() => w.shown().afterRecords({ ...newRecordBatch(), threads: new Set(['thr_b']) }, Promise.resolve(listOf('thr_a', 'thr_b'))));
    expect(w.asked).toEqual(['thr_b']);
    w.asked.length = 0;
    await settle(() => w.shown().afterRecords(newRecordBatch(), Promise.resolve(listOf('thr_b'))));
    expect(w.asked).toEqual(['thr_a']);
  });

  test('a catch-up reads every thread on screen', async () => {
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'));
    await settle(() => w.shown().all());
    expect(w.asked.sort()).toEqual(['thr_a', 'thr_b']);
  });

  test("a linked machine's frames read its thread on screen during a burst; its held writes settling read it too", async () => {
    rememberMachine(['thr_far'], MACHINE);
    const w = await mountTwo('thr_a', 'thr_far', listOf('thr_a', 'thr_far'));
    jest.useFakeTimers();
    w.shown().machineFrame(MACHINE);
    jest.advanceTimersByTime(50);
    w.shown().machineFrame(MACHINE);
    w.shown().machineFrame('ibx_01HYYYYYYYYYYYYYYYYYYYYYYY');
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS - 50));
    expect(w.asked).toEqual(['thr_far']);
    w.asked.length = 0;
    await settle(() => w.shown().onMachines(new Set([MACHINE])));
    expect(w.asked).toEqual(['thr_far']);
  });

  test("a linked machine's record that names a thread reads only that thread on screen; one that names none reads them all", async () => {
    rememberMachine(['thr_far', 'thr_far2'], MACHINE);
    const w = await mountTwo('thr_far', 'thr_far2', listOf('thr_far', 'thr_far2'));
    jest.useFakeTimers();
    w.shown().machineFrame(MACHINE, { seq: 4, kind: 'steps', id: 'stp_1', thread_id: 'thr_far2' } as never);
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
    expect(w.asked).toEqual(['thr_far2']);
    w.asked.length = 0;
    // A thread of that machine no pane shows: nothing is read.
    w.shown().machineFrame(MACHINE, { seq: 5, kind: 'steps', id: 'stp_2', thread_id: 'thr_elsewhere' } as never);
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
    expect(w.asked).toEqual([]);
    // A project record names no thread, nor does a kind this build does not know: every thread of that machine on screen.
    for (const record of [{ seq: 6, kind: 'project', id: 'prj_1', project: {} }, { seq: 7, kind: 'from_a_newer_build', id: 'x_1', thread_id: 'thr_far' }]) {
      w.shown().machineFrame(MACHINE, record as never);
      await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
      expect(w.asked.sort()).toEqual(['thr_far', 'thr_far2']);
      w.asked.length = 0;
    }
  });

  test("main's open thread of a linked machine is not read for a record of that machine's other thread", async () => {
    rememberMachine(['thr_far', 'thr_far2'], MACHINE);
    const address = { thread: 'thr_far' as string | null };
    const w = await mountOne(address, listOf('thr_far', 'thr_far2'));
    jest.useFakeTimers();
    w.shown().machineFrame(MACHINE, { seq: 4, kind: 'swarm', id: 'swm_1', thread_id: 'thr_far2' } as never);
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
    expect(w.asked).toEqual([]);
    w.shown().machineFrame(MACHINE, { seq: 5, kind: 'swarm', id: 'swm_2', thread_id: 'thr_far' } as never);
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
    expect(w.asked).toEqual(['thr_far']);
  });

  test.each([true, false])("a linked thread whose copy has the record by then is not read for it (two panes: %p); one behind it, or a started one, is", async (two) => {
    rememberMachine(['thr_far', 'thr_far2'], MACHINE);
    const list = listOf('thr_far', 'thr_far2');
    const started = threadOf('thr_far', { launch: { id: 'lch_1' } as never });
    const mount = (threads: Record<string, InboxThread> = {}) =>
      mountWith(two ? focusPane(split(singlePane('thr_far'), 'main', { id: 'p2', thread: 'thr_far2' }, 'right'), 'main') : singlePane('thr_far'), two, { thread: 'thr_far' }, list, threads);
    const record = (seq: number) => ({ seq, kind: 'message', message: { id: `msg_${seq}`, thread_id: 'thr_far' } }) as never;
    const lands = (w: { client: QueryClient }, cursor: number, thread = threadOf('thr_far')) => putThread(w.client, 'thr_far', { serverSession: 's', cursor, thread }, readMark());
    const after = async (w: Awaited<ReturnType<typeof mountWith>>, frames: number[], cursor: number, thread?: InboxThread) => {
      jest.useFakeTimers();
      w.asked.length = 0;
      for (const seq of frames) w.shown().machineFrame(MACHINE, record(seq));
      lands(w, cursor, thread);
      await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
      jest.useRealTimers();
      return [...w.asked];
    };
    const w = await mount();
    expect(await after(w, [4, 5], 5)).toEqual([]);
    expect(await after(w, [6, 7], 6)).toEqual(['thr_far']);
    act(() => root!.unmount());
    expect(await after(await mount({ thr_far: started }), [4], 5, started)).toEqual(['thr_far']);
  });

  test("a swarm's thread is read when its computer names it, here and on a linked one that says so; an older linked one's on every move", async () => {
    rememberMachine(['thr_far'], MACHINE);
    const swarm = { on: true, ghost_id: 'thr_ghost', members: [] };
    const w = await mountTwo('thr_a', 'thr_far', listOf('thr_a', 'thr_far'), { thr_a: { ...threadOf('thr_a'), swarm }, thr_far: { ...threadOf('thr_far'), swarm } });
    const linked = (marks: string[]) => setSelfMachine(null, [{ id: MACHINE, name: 'Studio', self: false, state: 'online', marks }] as never);
    try {
      linked([]);
      await settle(() => w.shown().launched(new Set()));
      expect(w.asked).toEqual(['thr_far']);
      linked(['swarm-moves']);
      w.asked.length = 0;
      await settle(() => w.shown().launched(new Set()));
      expect(w.asked).toEqual([]);
      await settle(() => w.shown().launched(new Set(['thr_a'])));
      expect(w.asked).toEqual(['thr_a']);
      w.asked.length = 0;
      jest.useFakeTimers();
      w.shown().machineFrame(MACHINE, { seq: 4, kind: 'swarm', id: 'msg_1', thread_id: 'thr_far', quiet: true } as never);
      await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
      expect(w.asked).toEqual([]);
      // As its members move: a record with no number of its own, read whatever the copy's cursor.
      putThread(w.client, 'thr_far', { serverSession: 's', cursor: 9, thread: { ...threadOf('thr_far'), swarm } }, readMark());
      w.shown().machineFrame(MACHINE, { kind: 'swarm', id: 'thr_far', thread_id: 'thr_far' } as never);
      await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
      expect(w.asked).toEqual(['thr_far']);
    } finally {
      setSelfMachine(null, []);
    }
  });

  test('the live sessions moving read the launched thread on screen, not the other', async () => {
    const launched = threadOf('thr_b', { launch: { id: 'lch_1' } as never });
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'), { thr_b: launched });
    await settle(() => w.shown().launched());
    expect(w.asked).toEqual(['thr_b']);
  });

  test('a named thread is read before its copy has the launch, a linked one too: the frame can come before the answer of the Send that started the agent', async () => {
    rememberMachine(['thr_far'], MACHINE);
    const w = await mountTwo('thr_a', 'thr_far', listOf('thr_a', 'thr_far'));
    await settle(() => w.shown().launched(new Set(['thr_a'])));
    expect(w.asked).toEqual(['thr_a']);
    await settle(() => w.shown().launched(new Set(['thr_far'])));
    expect(w.asked).toEqual(['thr_a', 'thr_far']);
    // One that names none, or others, says nothing of a thread with no agent started in it.
    await settle(() => w.shown().launched());
    await settle(() => w.shown().launched(new Set(['thr_else'])));
    expect(w.asked).toEqual(['thr_a', 'thr_far']);
  });

  test('a started thread named while its first read is out is read again once that lands: the read may be from before the move', async () => {
    const launched = threadOf('thr_b', { launch: { id: 'lch_1' } as never });
    let land = () => {};
    const w = await mountWith(singlePane('thr_b'), true, { thread: 'thr_b' }, listOf('thr_a', 'thr_b'), { thr_b: launched }, {}, new Promise<void>((done) => (land = done)));
    expect(w.asked).toEqual(['thr_b']);
    await settle(() => w.shown().launched(new Set(['thr_a'])));
    await settle(() => land());
    expect(w.asked).toEqual(['thr_b']);

    const again = await mountWith(singlePane('thr_b'), true, { thread: 'thr_b' }, listOf('thr_a', 'thr_b'), { thr_b: launched }, {}, new Promise<void>((done) => (land = done)));
    await settle(() => again.shown().launched(new Set(['thr_b'])));
    await settle(() => land());
    expect(again.asked).toEqual(['thr_b', 'thr_b']);

    // A frame that names none: an older linked computer's move came in the same one.
    const unnamed = await mountWith(singlePane('thr_b'), true, { thread: 'thr_b' }, listOf('thr_a', 'thr_b'), { thr_b: launched }, {}, new Promise<void>((done) => (land = done)));
    await settle(() => unnamed.shown().launched());
    await settle(() => land());
    expect(unnamed.asked).toEqual(['thr_b', 'thr_b']);
  });

  test("a linked computer's started thread is read for any record of that computer, though this one names its own moves", async () => {
    rememberMachine(['thr_far'], MACHINE);
    const launched = (id: string) => threadOf(id, { launch: { id: `lch_${id}` } as never });
    const w = await mountTwo('thr_a', 'thr_far', listOf('thr_a', 'thr_far'), { thr_a: launched('thr_a'), thr_far: launched('thr_far') });
    await settle(() => w.shown().launched(new Set()));
    expect(w.asked).toEqual([]);
    jest.useFakeTimers();
    w.shown().machineFrame(MACHINE, { seq: 4, kind: 'message', message: { id: 'msg_x', thread_id: 'thr_elsewhere' } } as never);
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
    expect(w.asked).toEqual(['thr_far']);
  });

  test("the live sessions moving read the swarm's thread on screen (its members' states), not the other", async () => {
    const swarm: InboxThread = { ...threadOf('thr_a'), swarm: { on: true, ghost_id: null, members: [{ session: 'ses_far', host: 'pi', name: 'Pi', machine_name: 'Laptop', joined: true, state: 'idle' }] } };
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'), { thr_a: swarm });
    await settle(() => w.shown().launched());
    expect(w.asked).toEqual(['thr_a']);
  });

  // PR #4830's e2e: "Starting on boxd…" stayed after its agent connected; the thread was read before it called in.
  test("an own start's thread (run.own, no launch on any message) is read again when the live sessions move, not the other", async () => {
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'), { thr_b: OWN_STARTED }, { thr_b: OWN_RUN });
    await settle(() => w.shown().launched());
    expect(w.asked).toEqual(['thr_b']);
  });

  test("without the switch, an own start's open thread is read again when the live sessions move", async () => {
    const w = await mountWith(singlePane('thr_b'), false, { thread: 'thr_b' }, listOf('thr_b'), { thr_b: OWN_STARTED }, { thr_b: OWN_RUN });
    w.asked.length = 0;
    await settle(() => w.shown().launched());
    expect(w.asked).toEqual(['thr_b']);
  });

  test('a thread whose reply started (or resumed) the session is a launched one too: its run line is read again', async () => {
    const base = threadOf('thr_b');
    const replyLaunched = { ...base, messages: [...base.messages, { ...base.messages[0]!, id: 'msg_reply', reply_to: 'thr_b', author: { kind: 'person' as const }, launch: { id: 'lch_2' } as never }] };
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'), { thr_b: replyLaunched });
    await settle(() => w.shown().launched());
    expect(w.asked).toEqual(['thr_b']);
  });

  test('a stale copy of either thread on screen is read after the wait; one no pane shows is not', async () => {
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'));
    putThread(w.client, 'thr_z', { serverSession: 's', cursor: 1, thread: threadOf('thr_z') });
    for (const id of ['thr_a', 'thr_b']) new QueryObserver(w.client, { queryKey: inboxKeys.thread(id), enabled: false }).subscribe(() => {});
    jest.useFakeTimers();
    staleThread(w.client, 'thr_z');
    staleThread(w.client, 'thr_b');
    staleThread(w.client, 'thr_a');
    await settle(() => jest.advanceTimersByTime(STALE_OPEN_MS));
    expect(w.asked.sort()).toEqual(['thr_a', 'thr_b']);
  });

  // Review of #3528 (finding 5): every write read every pane kept off the page again.
  test('a pane kept off the page reads nothing; back on the page it reads once, only when something passed it by', async () => {
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'));
    const off = new Set(['p2'] as PaneSet['active'][]);
    // Nothing passed it by: back without a read.
    await settle(() => w.reads().park(off));
    await settle(() => w.reads().park(new Set()));
    expect(w.asked).toEqual([]);
    await settle(() => w.reads().park(off));
    expect(w.shown().shown()).toEqual(['thr_a']);
    await settle(() => w.shown().afterRecords({ ...newRecordBatch(), threads: new Set(['thr_b']) }, Promise.resolve(listOf('thr_a', 'thr_b'))));
    await settle(() => w.shown().all());
    await settle(() => w.shown().launched());
    expect(w.asked).toEqual(['thr_a']);
    w.asked.length = 0;
    jest.useFakeTimers();
    staleThread(w.client, 'thr_b');
    await settle(() => jest.advanceTimersByTime(STALE_OPEN_MS));
    expect(w.asked).toEqual([]);
    // Back: one read, however many passed it by.
    await settle(() => w.reads().park(new Set()));
    expect(w.asked).toEqual(['thr_b']);
    w.asked.length = 0;
    // Off and back again with nothing new: none.
    await settle(() => w.reads().park(off));
    await settle(() => w.reads().park(new Set()));
    expect(w.asked).toEqual([]);
  });

  // Re-check 2 of #3528: a pane off the page whose thread was deleted elsewhere came back still showing it.
  test('a pane kept off the page whose thread the list stops listing reads it once back; still listed, it does not', async () => {
    const w = await mountTwo('thr_a', 'thr_b', listOf('thr_a', 'thr_b'));
    const off = new Set(['p2'] as PaneSet['active'][]);
    await settle(() => w.reads().park(off));
    await settle(() => w.shown().afterRecords(newRecordBatch(), Promise.resolve(listOf('thr_a', 'thr_b'))));
    await settle(() => w.reads().park(new Set()));
    expect(w.asked).toEqual([]);
    await settle(() => w.reads().park(off));
    await settle(() => w.shown().afterRecords(newRecordBatch(), Promise.resolve(listOf('thr_a'))));
    expect(w.asked).toEqual([]);
    await settle(() => w.reads().park(new Set()));
    expect(w.asked).toEqual(['thr_b']);
  });
});

// Without the switch every read here is main's (App.tsx before panes: `routeRef.current.thread` read inline, one
// machine timer, `watchStaleOpen`). These pin main's behaviour where a per-thread path would differ.
describe.skipIf(!hasDom)('without the switch, the open thread is read as main read it', () => {
  test('nothing open: a catch-up reads nothing and gives nothing to wait for; one open: its own read', async () => {
    const address = { thread: null as string | null };
    const w = await mountOne(address, listOf('thr_a'));
    expect(w.shown().all()).toBeNull();
    address.thread = 'thr_a';
    let reading: unknown = null;
    await settle(() => (reading = w.shown().all()));
    expect(w.asked).toEqual(['thr_a']);
    expect(Array.isArray(await reading)).toBe(false);
  });

  test("a linked machine's frames share one timer: the latest frame's open thread is read, once, as main did", async () => {
    rememberMachine(['thr_far', 'thr_far2'], MACHINE);
    const address = { thread: 'thr_far' as string | null };
    const w = await mountOne(address, listOf('thr_far', 'thr_far2', 'thr_a'));
    jest.useFakeTimers();
    w.shown().machineFrame(MACHINE);
    jest.advanceTimersByTime(50);
    address.thread = 'thr_far2';
    w.shown().machineFrame(MACHINE);
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS - 50));
    expect(w.asked).toEqual(['thr_far2']);
    w.asked.length = 0;
    // A frame of the open thread's machine, then the person opens a local thread: main's timer still reads it.
    w.shown().machineFrame(MACHINE);
    address.thread = 'thr_a';
    w.shown().machineFrame(MACHINE);
    await settle(() => jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS));
    expect(w.asked).toEqual(['thr_far2']);
  });

  test("records and a gone row read the address's thread; a stale copy is read once (main's watch alone)", async () => {
    const address = { thread: 'thr_a' as string | null };
    const w = await mountOne(address, listOf('thr_a'));
    await settle(() => w.shown().afterRecords({ ...newRecordBatch(), threads: new Set(['thr_a']) }, Promise.resolve(listOf('thr_a'))));
    expect(w.asked).toEqual(['thr_a']);
    w.asked.length = 0;
    await settle(() => w.shown().afterRecords(newRecordBatch(), Promise.resolve(listOf())));
    expect(w.asked).toEqual(['thr_a']);
    w.asked.length = 0;
    new QueryObserver(w.client, { queryKey: inboxKeys.thread('thr_a'), enabled: false }).subscribe(() => {});
    jest.useFakeTimers();
    staleThread(w.client, 'thr_a');
    await settle(() => jest.advanceTimersByTime(STALE_OPEN_MS));
    expect(w.asked).toEqual(['thr_a']);
    // A run of pick saves that ends after the person moved on reads for the thread open now, as main did.
    address.thread = 'thr_b';
    expect(w.shown().ownOpen('thr_a')).toBe('thr_b');
  });
});
