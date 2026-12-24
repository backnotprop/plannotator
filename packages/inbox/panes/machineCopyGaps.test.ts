/**
 * A linked machine's thread drawn from its held copy (machineHeldCopy.test.ts) without ever showing an out-of-date
 * copy as current, and without what reading only "the thread a record names" could lose.
 *
 * What regresses:
 *  - a change on that machine that alters what an open thread shows and no longer reaches it: a kind of record
 *    (a message, an archive's rewrite of it, a question answered there, an annotation, a swarm, a project, a card, a
 *    routine, a kind this build does not know), or a change no record names (a launched thread's run line, an archived
 *    thread's row, a read that failed, a read older than the repo's freshness), each on a record of that machine;
 *  - the open thread of a machine that is away read more slowly than main's steady 5 s (each read makes the server
 *    redial that machine, so a slower read keeps the thread away after the machine is back), or on every record here;
 *    or not read at once when that machine is back;
 *  - a read sent before that machine went away, before a record of it naming no thread, or before a gap in this
 *    window's stream, landing as current; an older answer replacing a newer copy on screen;
 *  - a held copy drawn as current while its machine is away or not heard yet, after a gap, or past THREAD_KEEP_MS.
 */
import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { InboxListRow, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { InboxApiError, inboxApi, type InboxEvent, type ListModel, type MachineView, type ThreadModel } from '../api';
import { THREAD_KEEP_MS } from '../data/client';
import { hearMachines, resetMachineStates } from '../data/machineStates';
import { dropThread, heldThread, isThreadStale, marksKept, putThread, readMark, readThread, resetThreadReadsForTests, showableThread, staleThread, staleThreads } from '../data/queries/thread';
import { staleMachineRecord } from '../data/apply/stream';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { newRecordBatch, noteRecord } from '../openThreadReads';
import { createKeyedSignal } from '../signal';
import { singlePane } from './model';
import { createPaneReads } from './paneReads';
import { createShownReads, MACHINE_THREAD_WAIT_MS } from './shownReads';

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-10-12T09:00:00.000Z', repo: null, repo_known: true } as InboxProject;
const STUDIO = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZZ';
const machine = (state: MachineView['state']) => [{ id: STUDIO, self: false, state } as MachineView];

function threadOf(id: string, seqs: number[], extra: Partial<InboxMessageWire> = {}): InboxThread {
  const messages: InboxMessageWire[] = seqs.map((seq, i) => ({
    id: i === 0 ? id : `${id}_${seq}`,
    project_id: PROJECT.id,
    thread_id: id,
    reply_to: i === 0 ? null : id,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' },
    subject: i === 0 ? id : null,
    body: `message ${seq}`,
    created_at: `2026-10-12T17:${String(10 + seq).padStart(2, '0')}:00.000Z`,
    resolved_at: null,
    idempotency_key: null,
    seq,
    ...(i === 0 ? extra : {}),
  }));
  return { thread_id: id, project: PROJECT, subject: id, thread_name: null, resolved_at: null, messages };
}

const row = (threadId: string) => ({ thread_id: threadId, priority: null, snoozed: false, resolved_at: null }) as unknown as InboxListRow;
const listOf = (...threads: string[]) => ({ sections: [{ id: 'new', title: 'New', threads: threads.map(row) }] }) as unknown as ListModel;
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

let stops: (() => void)[] = [];
// Reads, misses and marks are module-level: start from none whatever ran before in this process.
beforeEach(resetThreadReadsForTests);
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  resetMachineRoutes();
  resetMachineStates();
  resetThreadReadsForTests();
  jest.useRealTimers();
});

/** A window with one pane; `read` answers as the test says (each read waits in `pending`). */
function window(list: ListModel, painted?: () => Promise<void>) {
  const client = new QueryClient();
  const pending: { threadId: string; answer: (cursor: number, thread: InboxThread) => void; fail: (cause: unknown) => void }[] = [];
  let pane = singlePane(null);
  const reads = createPaneReads({
    client,
    panes: () => pane,
    read: (threadId) =>
      new Promise<ThreadModel>((resolve, reject) => void pending.push({ threadId, answer: (cursor, thread) => resolve({ serverSession: 's', cursor, thread }), fail: reject })),
    drawReady: async () => {},
    painted,
    latest: () => list,
    firstList: () => ({ done: true, promise: Promise.resolve() }),
    filesSignals: createKeyedSignal(),
    drawn: () => {},
  });
  const open = (threadId: string) => {
    pane = singlePane(threadId);
    stops.push(reads.open('main', threadId, () => {}));
  };
  return { client, reads, pending, open };
}

// ---- Gap 1: every kind of change that alters what an open linked thread shows still reaches it ----

/** One pane on `thr_open` of Studio, read `loadedAgo` ms ago; every read a frame causes is counted. */
function frames(open: InboxThread, options: { listed?: boolean; failed?: boolean; loadedAgo?: number } = {}) {
  rememberMachine(['thr_open', 'thr_other'], STUDIO);
  const asked: string[] = [];
  const shown = createShownReads({
    reads: {
      shown: () => ['thr_open'],
      readOf: () => ({ load: options.failed ? { threadId: 'thr_open', state: 'failed', error: 'x' } : null, loaded: open, loadedAt: Date.now() - (options.loadedAgo ?? 0) }),
      refreshThread: async (id) => (asked.push(id), null),
      parkedThreads: () => [],
      owe: () => {},
    },
    latest: () => (options.listed === false ? listOf('thr_other') : listOf('thr_open', 'thr_other')),
    filesSignals: createKeyedSignal(),
    split: () => false,
    open: () => 'thr_open',
  });
  stops.push(shown.stop);
  const frame = async (record: InboxEvent | null) => {
    asked.length = 0;
    shown.machineFrame(STUDIO, record);
    jest.advanceTimersByTime(MACHINE_THREAD_WAIT_MS);
    await settle();
    return asked.length > 0;
  };
  return { frame };
}

const msg = (threadId: string, seq: number, extra: Record<string, unknown> = {}) => ({ seq, kind: 'message', id: `${threadId}_${seq}`, message: { id: `${threadId}_${seq}`, thread_id: threadId, ...extra } }) as unknown as InboxEvent;
/** Every record kind the link carries to `onMachine`, with what it does to the open thread (steps and PR lines go to their own readers in eventFrames.ts). */
const KINDS: [string, InboxEvent | null, boolean][] = [
  ['a new message in it', msg('thr_open', 9), true],
  ['its root rewritten: archived, unarchived, read', msg('thr_open', 9, { resolved_at: '2026-10-12T18:00:00.000Z' }), true],
  ['a question in it answered there', { seq: 9, kind: 'question', id: 'q', thread_id: 'thr_open', question: {} } as unknown as InboxEvent, true],
  ["a question from an Inbox too old to name its thread", { seq: 9, kind: 'question', id: 'q', question: {} } as unknown as InboxEvent, true],
  ['a comment on its files', { seq: 9, kind: 'annotation', id: 'a', annotation: { thread_id: 'thr_open' } } as unknown as InboxEvent, true],
  ['its swarm', { seq: 9, kind: 'swarm', id: 's', thread_id: 'thr_open' } as unknown as InboxEvent, true],
  ['a project renamed or combined', { seq: 9, kind: 'project', id: 'prj_1', project: {} } as unknown as InboxEvent, true],
  ['a card', { seq: 9, kind: 'card', id: 'c', card: {} } as unknown as InboxEvent, true],
  ['an initiative', { seq: 9, kind: 'initiative', id: 'i', initiative: {} } as unknown as InboxEvent, true],
  ['a routine', { seq: 9, kind: 'scheduled', id: 'r' } as unknown as InboxEvent, true],
  ['a kind this build does not know', { seq: 9, kind: 'from_a_newer_build', id: 'x', thread_id: 'thr_other' } as unknown as InboxEvent, true],
  ['a frame with no record it can read', null, true],
  ["a message in that machine's other thread", msg('thr_other', 9), false],
];

test('each kind of record of that machine reaches its open thread when it can change it, and only then', async () => {
  jest.useFakeTimers();
  const w = frames(threadOf('thr_open', [2]));
  for (const [what, record, reads] of KINDS) expect({ what, reads: await w.frame(record) }).toEqual({ what, reads });
});

test("a change no record names still reaches the open thread on any record of that machine: run line, archived row, a failed read, an old repo", async () => {
  jest.useFakeTimers();
  const other = msg('thr_other', 9);
  // A launched thread: its run line moves with no record.
  expect(await frames(threadOf('thr_open', [2], { launch: { id: 'lch_1' } as never })).frame(other)).toBe(true);
  // Archived: no row in the list, so its header reads the thread read's own row (live sessions, snoozes, drafts).
  expect(await frames(threadOf('thr_open', [2]), { listed: false }).frame(other)).toBe(true);
  // Its last read failed: on screen from before, read again.
  expect(await frames(threadOf('thr_open', [2]), { failed: true }).frame(other)).toBe(true);
  // Read longer ago than the repo's freshness: its links follow a changed origin.
  expect(await frames(threadOf('thr_open', [2]), { loadedAgo: 6 * 60_000 }).frame(other)).toBe(true);
  // None of those: another thread's message reads nothing.
  expect(await frames(threadOf('thr_open', [2])).frame(other)).toBe(false);
});

test('a record of that machine that cannot be applied marks the held copy of the thread it names stale, and every copy of it when it names none', () => {
  rememberMachine(['thr_a', 'thr_b'], STUDIO);
  const client = new QueryClient();
  for (const id of ['thr_a', 'thr_b']) putThread(client, id, { serverSession: 's', cursor: 4, thread: threadOf(id, [2]) }, readMark());
  staleMachineRecord(client, STUDIO, 5, { seq: 5, kind: 'swarm', id: 's', thread_id: 'thr_a' } as unknown as InboxEvent);
  expect([isThreadStale(client, 'thr_a'), isThreadStale(client, 'thr_b')]).toEqual([true, false]);
  staleMachineRecord(client, STUDIO, 6, { seq: 6, kind: 'question', id: 'q', question: {} } as unknown as InboxEvent);
  expect(isThreadStale(client, 'thr_b')).toBe(true);
});

// ---- Gap 2: a machine that is away is read every 5 s as on main, not on records here, and at once when it is back ----

/**
 * `ms` of a window whose every read of `thr_m` is refused as the forward refuses it while Studio is away, with a record
 * here (another thread's message) after every 250 ms: when each read went out, from the first one on.
 */
async function awayReadTimes(w: ReturnType<typeof window>, ms: number): Promise<number[]> {
  const shown = createShownReads({ reads: w.reads, latest: () => listOf('thr_m'), filesSignals: createKeyedSignal(), split: () => false, open: () => 'thr_m' });
  stops.push(shown.stop);
  const local = newRecordBatch();
  noteRecord(local, msg('thr_here', 3));
  const times: number[] = [];
  for (let at = 0; at <= ms; at += 250) {
    await settle();
    while (w.pending.length > 0) {
      times.push(at);
      w.pending.shift()!.fail(new InboxApiError(503, 'machine_offline', 'Studio is offline.'));
      await settle();
    }
    void shown.afterRecords(local, Promise.resolve(listOf('thr_m')));
    await settle();
    jest.advanceTimersByTime(250);
  }
  return times;
}

// Main's THREAD_READ_RETRY_MS from the first read: 250 ms, 1 s, 2 s, 4 s, then every 5 s. Each read pokes the link, so
// the server redials Studio and the thread is back within 5 s of Studio (a backoff here kept it away up to 30 s).
const STEADY_70S = [0, 250, 1_250, 3_250, 7_250, ...Array.from({ length: 12 }, (_, i) => 12_250 + i * 5_000)];

test("an open thread of a machine that is away is read again every 5 s as on main, never on records here, and at once when that machine is back", async () => {
  jest.useFakeTimers();
  rememberMachine(['thr_m'], STUDIO);
  const w = window(listOf('thr_m'));
  hearMachines(w.client, machine('offline'));
  w.open('thr_m');
  // 17 reads in 70 s, the cadence main sends.
  expect(await awayReadTimes(w, 70_000)).toEqual(STEADY_70S);
  // Seen again: read now, not at the end of the 5 s.
  jest.advanceTimersByTime(1_000);
  const back = hearMachines(w.client, machine('online'));
  expect(back).toEqual([STUDIO]);
  for (const id of back) w.reads.machineBack(id);
  await settle();
  expect(w.pending.map((p) => p.threadId)).toEqual(['thr_m']);
});

test("a thread on screen whose machine went away is read again every 5 s as on main, never on records here", async () => {
  jest.useFakeTimers();
  rememberMachine(['thr_m'], STUDIO);
  const w = window(listOf('thr_m'));
  hearMachines(w.client, machine('online'));
  w.open('thr_m');
  w.pending.shift()!.answer(3, threadOf('thr_m', [2]));
  await settle();
  hearMachines(w.client, machine('offline'));
  void w.reads.refreshThread('thr_m');
  expect(await awayReadTimes(w, 70_000)).toEqual(STEADY_70S);
});

test("records here do not read a thread of a machine that is away (each read would wait 5 s for a refusal); they do once it is online", async () => {
  rememberMachine(['thr_m'], STUDIO);
  const client = new QueryClient();
  const asked: string[] = [];
  const shown = createShownReads({
    reads: {
      shown: () => ['thr_m'],
      readOf: () => ({ load: null, loaded: threadOf('thr_m', [2]), loadedAt: Date.now() }),
      refreshThread: async (id) => (asked.push(id), null),
      parkedThreads: () => [],
      owe: () => {},
    },
    latest: () => listOf('thr_m'),
    filesSignals: createKeyedSignal(),
    split: () => false,
    open: () => 'thr_m',
  });
  const local = newRecordBatch();
  noteRecord(local, msg('thr_here', 3));
  hearMachines(client, machine('offline'));
  await shown.afterRecords(local, Promise.resolve(listOf('thr_m')));
  expect(asked).toEqual([]);
  hearMachines(client, machine('online'));
  await shown.afterRecords(local, Promise.resolve(listOf('thr_m')));
  expect(asked).toEqual(['thr_m']);
});

// ---- Gap 3: an out-of-date answer is never marked current ----

test('a read sent before that machine went away, before a record of it naming no thread, or before a gap in this stream lands stale', async () => {
  for (const mark of [
    (client: QueryClient) => void hearMachines(client, machine('offline')),
    (client: QueryClient) => staleMachineRecord(client, STUDIO, 9, { seq: 9, kind: 'project', id: 'prj_1', project: {} } as unknown as InboxEvent),
    (client: QueryClient) => staleThreads(client),
  ]) {
    rememberMachine(['thr_m'], STUDIO);
    const w = window(listOf('thr_m'));
    hearMachines(w.client, machine('online'));
    w.open('thr_m');
    mark(w.client);
    w.pending.shift()!.answer(8, threadOf('thr_m', [2, 8]));
    await settle();
    // Drawn (it is the newest read), but never again drawn from memory as current.
    expect(heldThread(w.client, 'thr_m')?.cursor).toBe(8);
    expect(isThreadStale(w.client, 'thr_m')).toBe(true);
    resetMachineStates();
  }
});

/** `inboxApi.thread` answering when the test says; `readThread` (Decision mode, the sitting card, thread refs) sends through it. */
function heldRead() {
  let answer: (model: ThreadModel) => void = () => {};
  const spy = spyOn(inboxApi, 'thread').mockImplementation(() => new Promise<ThreadModel>((done) => (answer = done)));
  stops.push(() => spy.mockRestore());
  return (cursor: number) => answer({ serverSession: 's', cursor, thread: threadOf('thr_m', [2, cursor]) });
}

test("a read Decision mode or the sitting card stores (readThread, then putThread with no mark) lands stale when sent before a break here or that machine going away", async () => {
  rememberMachine(['thr_m'], STUDIO);
  for (const mark of [(client: QueryClient) => staleThreads(client), (client: QueryClient) => void hearMachines(client, machine('offline'))]) {
    const client = new QueryClient();
    hearMachines(client, machine('online'));
    const answer = heldRead();
    // DecisionMode.tsx `readThread` then `putThread(client, threadId, model)`: the connection breaks while it is out.
    const read = readThread('thr_m', 1_000);
    mark(client);
    answer(8);
    putThread(client, 'thr_m', await read);
    expect(isThreadStale(client, 'thr_m')).toBe(true);
    expect(showableThread(client, 'thr_m')).toBeNull();
    resetMachineStates();
  }
  // Sent after the break: current, and drawn from memory while that machine is online.
  const client = new QueryClient();
  hearMachines(client, machine('online'));
  staleThreads(client);
  const answer = heldRead();
  const read = readThread('thr_m', 1_000);
  answer(9);
  putThread(client, 'thr_m', await read);
  expect(isThreadStale(client, 'thr_m')).toBe(false);
});

test("a copy read while that machine was away is not drawn when it is back, before the records it missed are replayed; a read after is", async () => {
  rememberMachine(['thr_m'], STUDIO);
  const client = new QueryClient();
  hearMachines(client, machine('online'));
  hearMachines(client, machine('offline'));
  // The forward still sends while it is away: this read succeeds, from before what it missed.
  putThread(client, 'thr_m', { serverSession: 's', cursor: 4, thread: threadOf('thr_m', [2, 4]) }, readMark());
  // Back: the server says "online" first, then replays.
  expect(hearMachines(client, machine('online'))).toEqual([STUDIO]);
  expect(showableThread(client, 'thr_m')).toBeNull();
  putThread(client, 'thr_m', { serverSession: 's', cursor: 6, thread: threadOf('thr_m', [2, 4, 6]) }, readMark());
  expect(showableThread(client, 'thr_m')?.cursor).toBe(6);
});

test('a copy whose read is not known to be current (no mark, not from readThread) is stale; one of this Inbox is stored as before', () => {
  rememberMachine(['thr_m'], STUDIO);
  const client = new QueryClient();
  putThread(client, 'thr_m', { serverSession: 's', cursor: 4, thread: threadOf('thr_m', [2, 4]) });
  expect(isThreadStale(client, 'thr_m')).toBe(true);
  putThread(client, 'thr_here', { serverSession: 's', cursor: 4, thread: threadOf('thr_here', [2, 4]) });
  expect(isThreadStale(client, 'thr_here')).toBe(false);
});

test("marking this Inbox's own threads keeps nothing; a linked machine's marks are bounded and go with their copy, and a read sent before one still lands stale", () => {
  rememberMachine(['thr_m'], STUDIO);
  const client = new QueryClient();
  const kept = marksKept();
  const before = readMark();
  for (let i = 0; i < 1_000; i += 1) staleThread(client, `thr_here_${i}`);
  expect([readMark(), marksKept()]).toEqual([before, kept]);
  // A linked thread's copy read, then marked: its mark goes with the copy, and the read sent before it is still stale.
  const sent = readMark();
  putThread(client, 'thr_m', { serverSession: 's', cursor: 4, thread: threadOf('thr_m', [2, 4]) }, sent);
  staleThread(client, 'thr_m');
  const withIt = marksKept();
  dropThread(client, 'thr_m');
  expect(marksKept()).toBe(withIt - 1);
  putThread(client, 'thr_m', { serverSession: 's', cursor: 4, thread: threadOf('thr_m', [2, 4]) }, sent);
  expect(isThreadStale(client, 'thr_m')).toBe(true);
  // Thousands of linked threads marked with no copy here: the marks kept stay bounded, and the oldest still counts.
  const ids = Array.from({ length: 2_000 }, (_, i) => `thr_far_${i}`);
  rememberMachine(ids, STUDIO);
  const early = readMark();
  for (const id of ids) staleThread(client, id);
  expect(marksKept()).toBeLessThanOrEqual(300);
  putThread(client, ids[0]!, { serverSession: 's', cursor: 4, thread: threadOf(ids[0]!, [2, 4]) }, early);
  expect(isThreadStale(client, ids[0]!)).toBe(true);
});

test('a read sent after the mark lands current', async () => {
  rememberMachine(['thr_m'], STUDIO);
  const w = window(listOf('thr_m'));
  hearMachines(w.client, machine('online'));
  staleThreads(w.client);
  w.open('thr_m');
  w.pending.shift()!.answer(8, threadOf('thr_m', [2, 8]));
  await settle();
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
});

test("an answer older than the copy on screen (that machine's cursor) never replaces it", async () => {
  rememberMachine(['thr_m'], STUDIO);
  const w = window(listOf('thr_m'));
  hearMachines(w.client, machine('online'));
  putThread(w.client, 'thr_m', { serverSession: 's', cursor: 7, thread: threadOf('thr_m', [2, 7]) }, readMark());
  w.open('thr_m');
  w.pending.shift()!.answer(5, threadOf('thr_m', [2, 5]));
  await settle();
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_7']);
});

test('a second read of a responsive linked thread waits for the first answer', async () => {
  rememberMachine(['thr_m'], STUDIO);
  const w = window(listOf('thr_m'));
  hearMachines(w.client, machine('online'));
  w.open('thr_m');
  void w.reads.refreshThread('thr_m');
  await settle();
  expect(w.pending.length).toBe(1);
  w.pending.shift()!.answer(8, threadOf('thr_m', [2, 8]));
  await settle();
  expect(w.pending.map((p) => p.threadId)).toEqual(['thr_m']);
  w.pending.shift()!.answer(9, threadOf('thr_m', [2, 8, 9]));
  await settle();
  expect(heldThread(w.client, 'thr_m')?.cursor).toBe(9);
});

test('a linked thread keeps drawing arrivals during a ten-second stall and ignores the late answer', async () => {
  jest.useFakeTimers();
  rememberMachine(['thr_m'], STUDIO);
  const list = listOf('thr_m');
  const w = window(list);
  hearMachines(w.client, machine('online'));
  w.open('thr_m');
  const held = w.pending.shift()!;
  const shown = createShownReads({ reads: w.reads, latest: () => list, filesSignals: createKeyedSignal(), split: () => false, open: () => 'thr_m' });
  stops.push(shown.stop);
  for (let seq = 1; seq <= 40; seq++) {
    shown.machineFrame(STUDIO, msg('thr_m', seq));
    jest.advanceTimersByTime(250);
    if (seq < 4) expect(w.pending).toHaveLength(0);
    else {
      expect(w.pending).toHaveLength(1);
      w.pending.shift()!.answer(seq, threadOf('thr_m', [1, seq]));
      await settle();
      expect(heldThread(w.client, 'thr_m')?.cursor).toBe(seq);
    }
  }
  held.answer(1, threadOf('thr_m', [1]));
  await settle();
  expect(heldThread(w.client, 'thr_m')?.cursor).toBe(40);
  expect(w.pending).toHaveLength(0);
});

test('a newer read that lands after the person left the thread takes the place of its older held copy (a reply carries the newest cursor read)', async () => {
  rememberMachine(['thr_m', 'thr_x'], STUDIO);
  const w = window(listOf('thr_m', 'thr_x'));
  hearMachines(w.client, machine('online'));
  putThread(w.client, 'thr_m', { serverSession: 's', cursor: 4, thread: threadOf('thr_m', [2, 4]) }, readMark());
  w.open('thr_m');
  const read = w.pending.shift()!;
  w.open('thr_x');
  read.answer(6, threadOf('thr_m', [2, 4, 6]));
  await settle();
  expect(heldThread(w.client, 'thr_m')).toMatchObject({ cursor: 6, thread: threadOf('thr_m', [2, 4, 6]) });
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
});

test("a kept copy is painted before its open's read lands on it; the read is out at once", async () => {
  rememberMachine(['thr_m'], STUDIO);
  let paint = () => {};
  const w = window(listOf('thr_m'), () => new Promise((done) => (paint = done)));
  hearMachines(w.client, machine('online'));
  putThread(w.client, 'thr_m', { serverSession: 's', cursor: 4, thread: threadOf('thr_m', [2, 4]) }, readMark());
  w.open('thr_m');
  w.pending.shift()!.answer(6, threadOf('thr_m', [2, 4, 6]));
  await settle();
  expect(heldThread(w.client, 'thr_m')?.cursor).toBe(4);
  paint();
  await settle();
  expect(heldThread(w.client, 'thr_m')?.cursor).toBe(6);
});

// ---- The guarantee: a held copy is drawn as current only while nothing could have changed it unseen ----

test('a held copy is not drawn while its machine is away or not heard yet, after a gap here, or past its time; it is while that machine is online', () => {
  rememberMachine(['thr_m'], STUDIO);
  // A fixed clock: the copy is put at `putAt` and opened `age` ms later, so its age never depends on the real clock ticking.
  const putAt = 1_800_000_000_000;
  const drawn = (setup: (client: QueryClient) => void, age = 0) => {
    const now = Date.now;
    Date.now = () => putAt;
    try {
      const w = window(listOf('thr_m'));
      putThread(w.client, 'thr_m', { serverSession: 's', cursor: 4, thread: threadOf('thr_m', [2, 4]) }, readMark());
      setup(w.client);
      Date.now = () => putAt + age;
      w.open('thr_m');
      resetMachineStates();
      return heldThread(w.client, 'thr_m') !== undefined;
    } finally {
      Date.now = now;
    }
  };
  expect(drawn((c) => void hearMachines(c, machine('online')))).toBe(true);
  expect(drawn(() => {})).toBe(false);
  expect(drawn((c) => void hearMachines(c, machine('offline')))).toBe(false);
  expect(drawn((c) => void hearMachines(c, machine('connecting')))).toBe(false);
  expect(drawn((c) => (hearMachines(c, machine('online')), staleThreads(c)))).toBe(false);
  // The age rule (showableThread): a copy exactly THREAD_KEEP_MS old is still drawn; one strictly older is not.
  expect(drawn((c) => void hearMachines(c, machine('online')), THREAD_KEEP_MS)).toBe(true);
  expect(drawn((c) => void hearMachines(c, machine('online')), THREAD_KEEP_MS + 1)).toBe(false);
});
