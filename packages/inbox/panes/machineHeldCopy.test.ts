/**
 * A linked machine's thread opens from the copy the window holds, as this Inbox's own do (panes/paneReads.ts), while
 * that copy is current: its records are applied in place as this Inbox's own are; one that cannot be marks the copy it
 * names stale (every copy of that machine when it names none), and so does that machine going away (data/apply/stream.ts
 * `staleMachineRecord`, `staleMachineThreads`). A stale copy is never drawn; the read that follows replaces it.
 *
 * What regresses: a current copy of a linked machine's thread dropped on open (a blank pane until its read lands
 * across the link); a copy a record of that machine made out of date drawn as current; a record naming no thread,
 * or that machine away, leaving its copies current; another machine's or this Inbox's own copies made stale by it;
 * a read that was on its way before a record landing as current.
 */
import { afterEach, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { InboxListRow, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxEvent, ListModel, MachineView, ThreadModel } from '../api';
import { hearMachines, resetMachineStates } from '../data/machineStates';
import { heldThread, isThreadStale, putThread, readMark, resetThreadReadsForTests } from '../data/queries/thread';
import { drawNow } from '../data/apply/drawGap';
import { staleMachineRecord, staleMachineThreads } from '../data/apply/stream';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { createKeyedSignal } from '../signal';
import { singlePane } from './model';
import { createPaneReads } from './paneReads';

const PROJECT: InboxProject = { id: 'prj_1', key: 'billing-abcdef', name: 'billing', root: '/work/billing', created_at: '2026-10-12T09:00:00.000Z' };
const MAC = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZZ';
const STUDIO = 'ibx_01HYYYYYYYYYYYYYYYYYYYYYYY';

function threadOf(id: string, seqs: number[]): InboxThread {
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
  }));
  return { thread_id: id, project: PROJECT, subject: id, thread_name: null, resolved_at: null, messages };
}

const row = (threadId: string) => ({ thread_id: threadId, priority: null, snoozed: false, resolved_at: null }) as unknown as InboxListRow;
const listOf = (...threads: string[]) => ({ sections: [{ id: 'new', title: 'New', threads: threads.map(row) }] }) as unknown as ListModel;
const message = (threadId: string, seq: number) => ({ kind: 'message', first: true, message: { ...threadOf(threadId, [2, seq]).messages[1]!, seq: undefined } }) as unknown as InboxEvent;
const swarm = (threadId: string) => ({ kind: 'swarm', id: 's', thread_id: threadId }) as unknown as InboxEvent;
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  resetMachineRoutes();
  resetMachineStates();
  resetThreadReadsForTests();
});

/** The window holding a copy of each thread (read at `cursor`), on `list`; `open` opens one in the one pane. */
function window(list: ListModel, held: Record<string, number>) {
  const client = new QueryClient();
  for (const [threadId, cursor] of Object.entries(held)) putThread(client, threadId, { serverSession: 's', cursor, thread: threadOf(threadId, [2, cursor]) }, readMark());
  const pending: { threadId: string; answer: (cursor: number, thread: InboxThread) => void }[] = [];
  let pane = singlePane(null);
  const reads = createPaneReads({
    client,
    panes: () => pane,
    read: (threadId) => new Promise<ThreadModel>((resolve) => void pending.push({ threadId, answer: (cursor, thread) => resolve({ serverSession: 's', cursor, thread }) })),
    drawReady: async () => {},
    latest: () => list,
    firstList: () => ({ done: true, promise: Promise.resolve() }),
    filesSignals: createKeyedSignal(),
    drawn: () => {},
  });
  const open = (threadId: string) => {
    pane = singlePane(threadId);
    stop = reads.open('main', threadId, () => {});
  };
  return { client, reads, pending, open };
}

test("a linked machine's current copy draws at once on open, as this Inbox's own does, and the read that follows replaces it", async () => {
  rememberMachine(['thr_m'], MAC);
  hearMachines(new QueryClient(), [{ id: MAC, self: false, state: 'online' } as MachineView]);
  const w = window(listOf('thr_m'), { thr_m: 4 });
  w.open('thr_m');
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_4']);
  expect(w.reads.view('main').load).toBeNull();
  expect(w.pending.map((p) => p.threadId)).toEqual(['thr_m']);
  w.pending.shift()!.answer(5, threadOf('thr_m', [2, 4, 5]));
  await settle();
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_4', 'thr_m_5']);
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
});

test("a new message of that machine goes into its thread's held copy, which stays current and draws with it on open", async () => {
  rememberMachine(['thr_m', 'thr_m2'], MAC);
  hearMachines(new QueryClient(), [{ id: MAC, self: false, state: 'online' } as MachineView]);
  const w = window(listOf('thr_m', 'thr_m2'), { thr_m: 4, thr_m2: 4 });
  staleMachineRecord(w.client, MAC, 6, message('thr_m', 6));
  staleMachineRecord(w.client, MAC, 7, { kind: 'card', id: 'c', card: {} } as unknown as InboxEvent);
  await new Promise((done) => setTimeout(done, 50));
  expect(['thr_m', 'thr_m2'].map((id) => isThreadStale(w.client, id))).toEqual([false, false]);
  w.open('thr_m');
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_4', 'thr_m_6']);
});

test("a record of that machine that cannot be applied marks its thread's copy stale: never drawn on open, read instead", async () => {
  rememberMachine(['thr_m', 'thr_m2'], MAC);
  rememberMachine(['thr_s'], STUDIO);
  const w = window(listOf('thr_m', 'thr_m2', 'thr_s', 'thr_own'), { thr_m: 4, thr_m2: 4, thr_s: 4, thr_own: 4 });
  staleMachineRecord(w.client, MAC, 6, swarm('thr_m'));
  expect(['thr_m', 'thr_m2', 'thr_s', 'thr_own'].map((id) => isThreadStale(w.client, id))).toEqual([true, false, false, false]);
  w.open('thr_m');
  expect(heldThread(w.client, 'thr_m')).toBeUndefined();
  w.pending.shift()!.answer(6, threadOf('thr_m', [2, 4, 6]));
  await settle();
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_4', 'thr_m_6']);
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
});

test("a record naming no thread, or that machine away, marks every copy of that machine stale, and only that machine's", () => {
  rememberMachine(['thr_m', 'thr_m2'], MAC);
  rememberMachine(['thr_s'], STUDIO);
  const ids = ['thr_m', 'thr_m2', 'thr_s', 'thr_own'];
  const named = window(listOf(...ids), { thr_m: 4, thr_m2: 4, thr_s: 4, thr_own: 4 });
  staleMachineRecord(named.client, MAC, 7, { kind: 'project', seq: 7, project: {} } as unknown as InboxEvent);
  expect(ids.map((id) => isThreadStale(named.client, id))).toEqual([true, true, false, false]);
  const unknown = window(listOf(...ids), { thr_m: 4, thr_m2: 4, thr_s: 4, thr_own: 4 });
  staleMachineRecord(unknown.client, MAC, 7, null);
  expect(ids.map((id) => isThreadStale(unknown.client, id))).toEqual([true, true, false, false]);
  const away = window(listOf(...ids), { thr_m: 4, thr_m2: 4, thr_s: 4, thr_own: 4 });
  staleMachineThreads(away.client, MAC);
  expect(ids.map((id) => isThreadStale(away.client, id))).toEqual([true, true, false, false]);
  away.open('thr_m2');
  expect(heldThread(away.client, 'thr_m2')).toBeUndefined();
});

test('a read that was on its way before a record of that machine lands stale, so the next open does not draw it', async () => {
  rememberMachine(['thr_m'], MAC);
  const w = window(listOf('thr_m'), {});
  w.open('thr_m');
  staleMachineRecord(w.client, MAC, 9, message('thr_m', 9));
  // That machine answered as of its cursor 8: from before the record.
  w.pending.shift()!.answer(8, threadOf('thr_m', [2, 8]));
  await settle();
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_8']);
  expect(isThreadStale(w.client, 'thr_m')).toBe(true);
});

test('a read on its way that answers with the record is current, and so is a copy that already has it', async () => {
  rememberMachine(['thr_m'], MAC);
  const w = window(listOf('thr_m'), {});
  w.open('thr_m');
  staleMachineRecord(w.client, MAC, 9, message('thr_m', 9));
  w.pending.shift()!.answer(9, threadOf('thr_m', [2, 9]));
  await settle();
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
  staleMachineRecord(w.client, MAC, 9, message('thr_m', 9));
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
  // That machine going away meanwhile still counts, whatever the answer's cursor.
  const read = w.reads.refreshThread('thr_m');
  staleMachineThreads(w.client, MAC);
  w.pending.shift()!.answer(12, threadOf('thr_m', [2, 9]));
  await read;
  expect(isThreadStale(w.client, 'thr_m')).toBe(true);
});

test("that machine's data put back from a backup: its numbers start lower, and its records still reach the copy and a read is current", async () => {
  rememberMachine(['thr_m'], MAC);
  const w = window(listOf('thr_m'), { thr_m: 5000 });
  const said = (state: MachineView['state']) => hearMachines(w.client, [{ id: MAC, self: false, state } as MachineView]);
  said('online');
  // Noted and never read before the restore.
  staleMachineRecord(w.client, MAC, 5001, message('thr_m', 5001));
  staleMachineRecord(w.client, MAC, 5002, swarm('thr_m'));
  said('offline');
  said('online');
  const readAt = async (cursor: number) => {
    const read = w.reads.refreshThread('thr_m');
    w.pending.shift()!.answer(cursor, threadOf('thr_m', [2, cursor]));
    await read;
  };
  w.open('thr_m');
  w.pending.shift()!.answer(4200, threadOf('thr_m', [2, 4200]));
  await settle();
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
  staleMachineRecord(w.client, MAC, 4201, message('thr_m', 4201));
  await settle();
  drawNow();
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_4200', 'thr_m_4201']);
  await readAt(4201);
  expect(isThreadStale(w.client, 'thr_m')).toBe(false);
  expect(heldThread(w.client, 'thr_m')?.thread.messages.map((m) => m.id)).toEqual(['thr_m', 'thr_m_4201']);
});

test("after a Send the delivery's own read is waited for; the thread is read again only when that lacks the reply", async () => {
  rememberMachine(['thr_m'], MAC);
  const w = window(listOf('thr_m'), { thr_m: 4 });
  w.open('thr_m');
  w.pending.shift()!.answer(4, threadOf('thr_m', [2, 4]));
  await settle();
  void w.reads.refreshThread('thr_m');
  let shown = false;
  void w.reads.readReply('thr_m', 'thr_m_5').then(() => (shown = true));
  await settle();
  expect([shown, w.pending.length]).toEqual([false, 1]);
  w.pending.shift()!.answer(5, threadOf('thr_m', [2, 4, 5]));
  await settle();
  expect([shown, w.pending.length]).toEqual([true, 0]);
  void w.reads.refreshThread('thr_m');
  const next = w.reads.readReply('thr_m', 'thr_m_6');
  w.pending.shift()!.answer(5, threadOf('thr_m', [2, 4, 5]));
  await settle();
  w.pending.shift()!.answer(6, threadOf('thr_m', [2, 4, 5, 6]));
  await next;
  expect(heldThread(w.client, 'thr_m')?.thread.messages.at(-1)?.id).toBe('thr_m_6');
});
