/**
 * Each pane's open and reads (panes/paneReads.ts), with two panes as a second pane will have them: a read draws in the
 * pane showing its thread and nowhere else. What regresses: one pane's failure, look or "opened with" drawn in the
 * other; a pane moving on giving up the other pane's read; a read of a thread no pane shows drawing anything; an older
 * read of a pane's thread overwriting a newer one; a thread on screen dropped by a re-read's 404 (the owner,
 * 2026-11-23: what is open stays open), any 404 but the Inbox's own `thread_not_found` taken as "deleted", or a thread
 * the person deleted in this window kept.
 */
import { afterEach, describe, expect, jest, setSystemTime, test } from 'bun:test';
import { setCoordinatorsForTest, resetCoordinatorsForTest } from '../coordinator/coordinatorStore';
import type { Route } from '../app/route';
import { QueryClient } from '@tanstack/react-query';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { InboxApiError, type ThreadModel } from '../api';
import { createKeyedSignal } from '../signal';
import { focusPane, open as openIn, singlePane, split, type PaneSet } from './model';
import { createPaneReads, type PaneOpenView } from './paneReads';
import { heldThread, putSentAnswer } from '../data/queries/thread';
import { noteDeletedHere } from '../data/deletedHere';
import { setPageLinkRetry } from '../linkRetry';
import { INBOX_UNREACHABLE } from '../toastError';
import { InboxReadTimeout, type MachineView } from '../api';
import { hearMachines, resetMachineStates } from '../data/machineStates';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { THREAD_READ_QUIET_MS, THREAD_READ_RETRY_MS } from '../app/constants';

const PROJECT: InboxProject = { id: 'prj_1', key: 'billing-abcdef', name: 'billing', root: '/work/billing', created_at: '2026-10-12T09:00:00.000Z' };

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

/** Reads the test answers by hand: each call waits until the test resolves or rejects it. */
interface Pending {
  newest?: number;
  gap?: string;
  threadId: string;
  ms: number;
  signal: AbortSignal | undefined;
  answer: (thread: InboxThread, at?: { cursor: number; run?: ThreadModel['run'] }) => void;
  fail: (cause: unknown) => void;
}

function harness(start: PaneSet, route?: Route, answers: () => Promise<boolean> = async () => false) {
  let panes = start;
  const pending: Pending[] = [];
  const drawn: ReadonlyMap<string, PaneOpenView>[] = [];
  const opened: string[] = [];
  const client = new QueryClient();
  const reads = createPaneReads({
    client,
    panes: () => panes,
    route: route && { current: route },
    read: (threadId, ms, signal, options) =>
      new Promise<ThreadModel>((resolve, reject) => {
        pending.push({
          threadId, ms, signal,
          newest: options && 'newest' in options ? options.newest : undefined,
          gap: options && 'refresh' in options ? options.refresh.gap : undefined,
          answer: (thread, at) => resolve({ serverSession: 's', cursor: 1, ...at, thread }), fail: reject,
        });
      }),
    drawReady: async () => {},
    latest: () => null,
    firstList: () => ({ done: true, promise: Promise.resolve() }),
    filesSignals: createKeyedSignal(),
    drawn: (views) => void drawn.push(views),
    answers,
  });
  const stops = new Map<string, { thread: string | null; stop: () => void }>();
  /** A pane whose thread changed opens it, or closes (the window's own: usePaneOpens.test.tsx). */
  const show = (next: PaneSet) => {
    panes = next;
    for (const { id, thread } of next.panes) {
      if (stops.get(id)?.thread === thread) continue;
      stops.get(id)?.stop();
      if (!thread) reads.close(id);
      stops.set(id, { thread, stop: thread ? reads.open(id, thread, (threadId) => void opened.push(`${id}:${threadId}`)) : () => {} });
    }
  };
  const take = (threadId: string) => {
    const at = pending.findIndex((p) => p.threadId === threadId);
    expect(at).toBeGreaterThanOrEqual(0);
    return pending.splice(at, 1)[0]!;
  };
  return { reads, client, show, take, pending, drawn, opened, setPanes: (next: PaneSet) => (panes = next), stopAll: () => stops.forEach(({ stop }) => stop()) };
}

async function next(h: { pending: Pending[]; take: (id: string) => Pending }, threadId: string): Promise<Pending> {
  for (let i = 0; i < 400 && !h.pending.some((p) => p.threadId === threadId); i++) await new Promise((done) => setTimeout(done, 25));
  return h.take(threadId);
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const twoPanes = (a: string, b: string) => split(singlePane(a), 'main', { id: 'p2', thread: b }, 'right');

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

describe('two panes, one open each', () => {
  test("each read draws its look and what it opened with in its own pane, and each pane's open completes for its thread", async () => {
    const h = harness(twoPanes('thr_a', 'thr_b'));
    stop = h.stopAll;
    h.show(twoPanes('thr_a', 'thr_b'));
    h.take('thr_b').answer(threadOf('thr_b', [2, 4]));
    await settle();
    expect(h.reads.view('p2').look).toMatchObject({ threadId: 'thr_b', through: 4 });
    expect([...(h.reads.view('p2').openedWith?.ids ?? [])]).toEqual(['thr_b', 'thr_b_4']);
    expect(h.reads.view('main').look).toBeNull();
    expect(h.opened).toEqual(['p2:thr_b']);
    h.take('thr_a').answer(threadOf('thr_a', [2]));
    await settle();
    expect(h.reads.view('main').look?.threadId).toBe('thr_a');
    expect(h.reads.view('p2').look?.threadId).toBe('thr_b');
    expect(h.opened).toEqual(['p2:thr_b', 'main:thr_a']);
  });

  test('a failed read shows in its pane only; Try again counts per pane', async () => {
    const h = harness(twoPanes('thr_a', 'thr_b'));
    stop = h.stopAll;
    h.show(twoPanes('thr_a', 'thr_b'));
    h.take('thr_b').fail(new InboxApiError(404, 'thread_not_found', 'No such thread.'));
    await settle();
    expect(h.reads.view('p2').load).toMatchObject({ threadId: 'thr_b', state: 'missing' });
    expect(h.reads.view('main').load).toBeNull();
    h.reads.retry('p2');
    expect(h.reads.view('p2').retry).toBe(1);
    expect(h.reads.view('main').retry).toBe(0);
  });

  test("a read that got no answer says the Inbox's own sentence, never the browser's words, and goes to the window's retry loop", async () => {
    const handed: unknown[] = [];
    setPageLinkRetry({ failed: (cause) => void handed.push(cause), running: () => false, stop: () => {} });
    try {
      const h = harness(singlePane('thr_a'));
      stop = h.stopAll;
      h.show(singlePane('thr_a'));
      const cause = new TypeError('Load failed');
      h.take('thr_a').fail(cause);
      await settle();
      expect(h.reads.view('main').load).toMatchObject({ threadId: 'thr_a', state: 'failed', error: INBOX_UNREACHABLE });
      expect(handed).toEqual([cause]);
    } finally {
      setPageLinkRetry(null);
    }
  });

  test('a pane moving to another thread gives up only its own read; the other pane goes on', async () => {
    const h = harness(twoPanes('thr_a', 'thr_b'));
    stop = h.stopAll;
    h.show(twoPanes('thr_a', 'thr_b'));
    const a = h.take('thr_a');
    const b = h.take('thr_b');
    h.show(openIn(twoPanes('thr_a', 'thr_b'), 'thr_c', 'p2'));
    expect(b.signal?.aborted).toBe(true);
    expect(a.signal?.aborted).toBe(false);
    a.answer(threadOf('thr_a', [2]));
    await settle();
    expect(h.reads.view('main').look?.threadId).toBe('thr_a');
    expect(h.reads.view('p2').look).toBeNull();
  });

  test('a read of a thread no pane shows draws nothing, and still answers', async () => {
    const h = harness(twoPanes('thr_a', 'thr_b'));
    const read = h.reads.refreshThread('thr_z');
    h.take('thr_z').answer(threadOf('thr_z', [2]));
    expect((await read)?.thread_id).toBe('thr_z');
    expect(h.drawn).toEqual([]);
  });

  test('an older read of a pane’s thread never overwrites a newer one that landed', async () => {
    const h = harness(twoPanes('thr_a', 'thr_b'));
    const older = h.reads.refreshThread('thr_a');
    const first = h.take('thr_a');
    // A Send's own read lands first (`given`), numbered after the one still out.
    await h.reads.refreshThread('thr_a', { serverSession: 's', cursor: 2, thread: threadOf('thr_a', [2, 6]) });
    expect(h.reads.view('main').look?.through).toBe(6);
    expect(h.reads.readOf('thr_a').loaded?.messages).toHaveLength(2);
    first.answer(threadOf('thr_a', [2]));
    await older;
    expect(h.reads.readOf('thr_a').loaded?.messages).toHaveLength(2);
  });

  // A Send's answer is taken as the reply is written, before its agent works; a frame's read asked before that answer landed can be the newer one.
  const run = (state: 'starting' | 'working') => ({ state }) as unknown as ThreadModel['run'];
  const working = threadOf('thr_a', [2, 20]);
  const sendAnswer: ThreadModel = { serverSession: 's', cursor: 20, thread: threadOf('thr_a', [2, 20]), run: run('starting') };
  /** As the window does it: the Send stores its answer (data/actions/send.ts), then the pane takes it. */
  const landSend = (h: ReturnType<typeof harness>) => {
    putSentAnswer(h.client, 'thr_a', sendAnswer);
    void h.reads.refreshThread('thr_a', sendAnswer);
  };
  for (const { order, cursor } of [
    { order: ['send', 'read'], cursor: 22 },
    { order: ['send', 'read'], cursor: 20 },
    { order: ['read', 'send'], cursor: 22 },
    { order: ['read', 'send'], cursor: 20 },
  ]) {
    test(`the read a frame started and the Send's own answer, landing ${order.join(' then ')}, the read at ${cursor} and the answer at 20: the agent shows working`, async () => {
      const h = harness(singlePane('thr_a'));
      stop = h.stopAll;
      h.show(singlePane('thr_a'));
      h.take('thr_a').answer(threadOf('thr_a', [2]), { cursor: 18 });
      await settle();
      void h.reads.refreshThread('thr_a');
      for (const one of order) {
        if (one === 'send') landSend(h);
        else h.take('thr_a').answer(working, { cursor, run: run('working') });
        await settle();
      }
      expect(heldThread(h.client, 'thr_a')?.run).toMatchObject({ state: 'working' });
      expect(h.pending).toHaveLength(0);
    });
  }

  test("a read from before the Send's answer, landing after it, never takes the reply off the screen", async () => {
    const h = harness(singlePane('thr_a'));
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    h.take('thr_a').answer(threadOf('thr_a', [2]), { cursor: 18 });
    await settle();
    void h.reads.refreshThread('thr_a');
    landSend(h);
    await settle();
    h.take('thr_a').answer(threadOf('thr_a', [2]), { cursor: 19 });
    await settle();
    expect(heldThread(h.client, 'thr_a')?.thread.messages.map((m) => m.id)).toEqual(['thr_a', 'thr_a_20']);
  });

  test('closing one pane clears what it drew; the other keeps its look, and the look routes by thread', async () => {
    const h = harness(twoPanes('thr_a', 'thr_b'));
    stop = h.stopAll;
    h.show(twoPanes('thr_a', 'thr_b'));
    h.take('thr_a').answer(threadOf('thr_a', [2]));
    h.take('thr_b').answer(threadOf('thr_b', [2]));
    await settle();
    h.reads.raiseThrough('thr_b', 9);
    expect(h.reads.lookOf('thr_b')?.through).toBe(9);
    expect(h.reads.lookOf('thr_a')?.through).toBe(2);
    h.reads.close('p2');
    expect(h.reads.view('p2').look).toBeNull();
    expect(h.reads.view('main').look?.threadId).toBe('thr_a');
    // The active pane's look is what Back from snooze reads.
    h.setPanes(focusPane(twoPanes('thr_a', 'thr_b'), 'main'));
    expect(h.reads.activeLook.current?.threadId).toBe('thr_a');
  });
});

describe('a thread on screen stays on screen', () => {
  /** The pane opens `id` and its first read lands: the thread is on screen. */
  async function onScreen(id: string) {
    const h = harness(singlePane(id));
    stop = h.stopAll;
    h.show(singlePane(id));
    h.take(id).answer(threadOf(id, [2, 4]));
    await settle();
    expect(heldThread(h.client, id)?.thread.messages).toHaveLength(2);
    return h;
  }

  test('deleted elsewhere (404 thread_not_found): it stays, says it is gone, and is not read again', async () => {
    const h = await onScreen('thr_a');
    void h.reads.refreshThread('thr_a');
    h.take('thr_a').fail(new InboxApiError(404, 'thread_not_found', 'No such thread.'));
    await settle();
    expect(heldThread(h.client, 'thr_a')?.thread.messages).toHaveLength(2);
    expect(h.reads.view('main').load).toMatchObject({ state: 'failed', gone: true });
    // The answer was definite: no retry storm.
    await new Promise((done) => setTimeout(done, 1500));
    expect(h.pending.some((p) => p.threadId === 'thr_a')).toBe(false);
  });

  for (const [why, cause] of [
    ['a linked machine briefly not known (404 machine_not_linked)', new InboxApiError(404, 'machine_not_linked', 'That machine is not linked.')],
    ['a network failure', new Error('Failed to fetch')],
  ] as const) {
    test(`a re-read that answers ${why} keeps its last read, and reads again`, async () => {
      const h = await onScreen('thr_a');
      void h.reads.refreshThread('thr_a');
      h.take('thr_a').fail(cause);
      await settle();
      expect(heldThread(h.client, 'thr_a')?.thread.messages).toHaveLength(2);
      expect(h.reads.view('main').load?.state).toBe('failed');
      // Read again, as after any failure.
      await new Promise((done) => setTimeout(done, 300));
      expect(h.pending.some((p) => p.threadId === 'thr_a')).toBe(true);
      h.take('thr_a').answer(threadOf('thr_a', [2, 4, 6]));
      await settle();
      expect(heldThread(h.client, 'thr_a')?.thread.messages).toHaveLength(3);
      expect(h.reads.view('main').load).toBeNull();
    });
  }

  test('one the person deleted in this window goes as before', async () => {
    const h = await onScreen('thr_gone');
    noteDeletedHere({ thread: 'thr_gone' });
    void h.reads.refreshThread('thr_gone');
    h.take('thr_gone').fail(new InboxApiError(404, 'thread_not_found', 'No such thread.'));
    await settle();
    expect(heldThread(h.client, 'thr_gone')).toBeUndefined();
    expect(h.reads.view('main').load?.state).toBe('missing');
  });

  test('a thread never on screen: only thread_not_found is "missing"; another 404 is read again', async () => {
    const h = harness(twoPanes('thr_x', 'thr_y'));
    stop = h.stopAll;
    h.show(twoPanes('thr_x', 'thr_y'));
    h.take('thr_x').fail(new InboxApiError(404, 'machine_not_linked', 'That machine is not linked.'));
    h.take('thr_y').fail(new InboxApiError(404, 'thread_not_found', 'No such thread.'));
    await settle();
    expect(h.reads.view('main').load?.state).toBe('failed');
    expect(h.reads.view('p2').load?.state).toBe('missing');
  });
});

describe('first coordinator read', () => {
  const id = 'thr_a';
  const route = { page: 'inbox', project: null, thread: id } as const;
  const full = threadOf(id, Array.from({ length: 48 }, (_, i) => i + 1));
  const part = { ...full, messages: [full.messages[0]!, ...full.messages.slice(-24)], message_window: { start: 24, total: 48 } };
  const start = (where: Route) => {
    setCoordinatorsForTest(true, [{ id: 'desk', thread_id: id, name: 'Desk', created_at: '2026-10-12T17:00:00.000Z', managed: [] }]);
    const h = harness(singlePane(id), where);
    stop = h.stopAll;
    h.show(singlePane(id));
    return h;
  };
  afterEach(resetCoordinatorsForTest);

  test('history becomes part of the opening but an actual arrival stays new', async () => {
    const h = start(route);
    const first = h.take(id);
    expect(first.newest).toBe(24);
    first.answer(part);
    await settle();
    expect(h.reads.readOf(id).loaded?.messages).toHaveLength(25);
    const refresh = h.reads.refreshThread(id);
    const request = h.take(id);
    expect(request.newest).toBeUndefined();
    request.answer(threadOf(id, Array.from({ length: 49 }, (_, i) => i + 1)));
    await refresh;
    expect(h.reads.view('main').openedWith?.ids).toEqual(new Set(full.messages.map(m => m.id)));
  });

  test('a history press upgrades a queued refresh even when another refresh is still in flight', async () => {
    const h = start(route);
    const slice = { ...part, message_window: { ...part.message_window, gap: 'same-prefix' } };
    h.take(id).answer(slice);
    await settle();
    const running = h.reads.refreshThread(id);
    const refresh = h.take(id);
    expect(refresh.gap).toBe('same-prefix');
    expect(refresh.newest).toBeUndefined();
    const queued = h.reads.refreshThread(id);
    const history = h.reads.refreshThread(id, undefined, 'history');
    refresh.answer(slice);
    await running;
    const next = h.take(id);
    expect(next.gap).toBeUndefined();
    expect(next.newest).toBeUndefined();
    next.answer(full);
    await Promise.all([queued, history]);
    expect(h.reads.readOf(id).loaded?.messages).toHaveLength(48);
    expect(h.pending).toHaveLength(0);
  });

  test('a late slice cannot truncate a full answer delivered by a send', async () => {
    const h = start(route);
    const first = h.take(id);
    await h.reads.refreshThread(id, { serverSession: 's', cursor: 2, thread: full });
    first.answer(part);
    await settle();
    expect(h.reads.readOf(id).loaded?.messages).toHaveLength(48);
    expect(h.reads.view('main').openedWith?.ids.size).toBe(48);
  });

  test('a jump made during an opening read waits for the omitted target', async () => {
    const where: Route = { ...route };
    const h = start(where);
    const first = h.take(id);
    where.msg = full.messages[5]!.id;
    first.answer(part);
    await settle();
    expect(h.reads.readOf(id).loaded).toBeNull();
    const history = h.take(id);
    expect(history.newest).toBeUndefined();
    history.answer(full);
    await settle();
    expect(h.reads.readOf(id).loaded?.messages[5]?.id).toBe(where.msg);
  });

  test('a link to an earlier message reads full history immediately', () => {
    const h = start({ ...route, msg: full.messages[5]!.id });
    expect(h.take(id).newest).toBeUndefined();
  });
});

describe('a busy Inbox: no answer in time while its health answers', () => {
  test('an opening thread stays "opening" (no failure, no Try again), is read again, and lands', async () => {
    let healthy = true;
    const h = harness(singlePane('thr_a'), undefined, async () => healthy);
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    h.take('thr_a').fail(new InboxReadTimeout(8000));
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    await new Promise((done) => setTimeout(done, 300));
    h.take('thr_a').fail(new InboxReadTimeout(16000));
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    // The Inbox stops answering its health too: the failure is said, in today's words.
    healthy = false;
    await new Promise((done) => setTimeout(done, 1100));
    h.take('thr_a').fail(new InboxReadTimeout(32000));
    await settle();
    expect(h.reads.view('main').load).toMatchObject({ threadId: 'thr_a', state: 'failed', error: INBOX_UNREACHABLE });
    healthy = true;
    await new Promise((done) => setTimeout(done, 2100));
    h.take('thr_a').answer(threadOf('thr_a', [2]));
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    expect(h.opened).toEqual(['main:thr_a']);
  });

  test('a thread on screen keeps its last read and no failure while its re-read times out, and takes the next read', async () => {
    const h = harness(singlePane('thr_a'), undefined, async () => true);
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    h.take('thr_a').answer(threadOf('thr_a', [2, 4]));
    await settle();
    void h.reads.refreshThread('thr_a');
    h.take('thr_a').fail(new InboxReadTimeout(8000));
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    expect(heldThread(h.client, 'thr_a')?.thread.messages).toHaveLength(2);
    await new Promise((done) => setTimeout(done, 300));
    h.take('thr_a').answer(threadOf('thr_a', [2, 4, 6]));
    await settle();
    expect(heldThread(h.client, 'thr_a')?.thread.messages).toHaveLength(3);
  });

  test("an answer of the Inbox's own (a 503) is said as before, health or not", async () => {
    const h = harness(singlePane('thr_a'), undefined, async () => true);
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    h.take('thr_a').fail(new InboxApiError(503, 'machine_offline', 'MacBook cannot be reached now.'));
    await settle();
    expect(h.reads.view('main').load).toMatchObject({ state: 'failed', error: 'MacBook cannot be reached now.' });
  });

  test('one health read at a time for the window, however many reads fail together; none for a pane that closed', async () => {
    let asked = 0;
    let answer!: (ok: boolean) => void;
    const h = harness(twoPanes('thr_a', 'thr_b'), undefined, () => {
      asked += 1;
      return new Promise<boolean>((done) => (answer = done));
    });
    stop = h.stopAll;
    h.show(twoPanes('thr_a', 'thr_b'));
    h.take('thr_a').fail(new InboxReadTimeout(8000));
    h.take('thr_b').fail(new TypeError('Load failed'));
    await settle();
    expect(asked).toBe(1);
    answer(true);
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    expect(h.reads.view('p2').load).toBeNull();
    // Both panes close: their reads are given up, and a read failing after that asks nothing and is not read again.
    for (let i = 0; i < 200 && h.pending.length < 2; i++) await new Promise((done) => setTimeout(done, 25));
    expect(h.pending).toHaveLength(2);
    h.show(openIn(openIn(twoPanes('thr_a', 'thr_b'), null, 'main'), null, 'p2'));
    for (const p of h.pending.splice(0)) p.fail(new TypeError('Load failed'));
    await new Promise((done) => setTimeout(done, THREAD_READ_RETRY_MS[1] + THREAD_READ_RETRY_MS[2] + 200));
    expect(asked).toBe(1);
    expect(h.pending).toHaveLength(0);
  });

  test("a busy Inbox that never recovers: the opening line holds until the retries reach THREAD_READ_RETRY_MS's last wait, then the failure and Try again", async () => {
    let asked = 0;
    const h = harness(singlePane('thr_a'), undefined, async () => (asked += 1) > 0);
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    for (let n = 1; n < THREAD_READ_RETRY_MS.length; n++) {
      (await next(h, 'thr_a')).fail(new InboxReadTimeout(8000));
      await settle();
      expect(h.reads.view('main').load).toBeNull();
    }
    (await next(h, 'thr_a')).fail(new InboxReadTimeout(8000));
    await settle();
    expect(h.reads.view('main').load).toMatchObject({ threadId: 'thr_a', state: 'failed', error: INBOX_UNREACHABLE });
    expect(asked).toBe(THREAD_READ_RETRY_MS.length - 1);
    // Still read again on the same schedule, and it opens once an answer comes.
    (await next(h, 'thr_a')).answer(threadOf('thr_a', [2]));
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    expect(h.opened).toEqual(['main:thr_a']);
  }, 15_000);

  for (const [here, there] of [['Studio', 'Laptop'], ['Laptop', 'Studio']] as const) {
    test(`${here}'s window, a thread on ${there}: a quiet wait while ${there} counts as online and ${here}'s Inbox answers; ${there} away, the failure (its away line) as before`, async () => {
      const owner = there === 'Laptop' ? 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZY' : 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZX';
      const machines = (state: MachineView['state']) => [{ id: owner, self: false, state, name: there } as MachineView];
      try {
        const h = harness(singlePane('thr_far'), undefined, async () => true);
        stop = h.stopAll;
        rememberMachine(['thr_far'], owner);
        hearMachines(h.client, machines('online'));
        h.show(singlePane('thr_far'));
        h.take('thr_far').fail(new InboxReadTimeout(8000));
        await settle();
        expect(h.reads.view('main').load).toBeNull();
        hearMachines(h.client, machines('offline'));
        (await next(h, 'thr_far')).fail(new InboxReadTimeout(16000));
        await settle();
        expect(h.reads.view('main').load).toMatchObject({ threadId: 'thr_far', state: 'failed', error: INBOX_UNREACHABLE });
        // Its Inbox's own answer through the forward is said as it is.
        (await next(h, 'thr_far')).fail(new InboxApiError(503, 'machine_offline', `${there} cannot be reached now.`));
        await settle();
        expect(h.reads.view('main').load).toMatchObject({ state: 'failed', error: `${there} cannot be reached now.` });
      } finally {
        resetMachineRoutes();
        resetMachineStates();
      }
    });
  }
});

describe('the quiet wait is capped by time: THREAD_READ_QUIET_MS from the first failed read', () => {
  /** Fake time in 50 ms steps; each read hangs until its own timeout (`hang`) or fails at once. Returns when the line showed. */
  async function drive(h: ReturnType<typeof harness>, until: number, hang: boolean): Promise<number | null> {
    const started = new Map<Pending, number>();
    let elapsed = 0;
    let shown: number | null = null;
    for (; elapsed <= until; elapsed += 50) {
      for (const p of h.pending.filter((p) => p.threadId === 'thr_a')) {
        if (!started.has(p)) started.set(p, elapsed);
        if (!hang || elapsed - started.get(p)! >= p.ms) {
          h.pending.splice(h.pending.indexOf(p), 1);
          p.fail(hang ? new InboxReadTimeout(p.ms) : new TypeError('Load failed'));
        }
      }
      await settle();
      if (shown === null && h.reads.view('main').load) shown = elapsed;
      const before = Date.now();
      jest.advanceTimersByTime(50);
      if (Date.now() - before < 50) setSystemTime(new Date(before + 50));
      await settle();
    }
    return shown;
  }
  const fake = <T>(body: () => Promise<T>) => async () => {
    jest.useFakeTimers();
    setSystemTime(new Date('2026-12-19T10:00:00Z'));
    try {
      await body();
    } finally {
      stop?.();
      stop = null;
      jest.useRealTimers();
      setSystemTime();
    }
  };

  test('reads that hang (8, 16, 32 s each): the failure and Try again show at 30 s, not minutes; the reads go on, and an answer draws the thread', fake(async () => {
    const h = harness(singlePane('thr_a'), undefined, async () => true);
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    const shown = await drive(h, THREAD_READ_QUIET_MS + 200, true);
    expect(shown).toBeGreaterThanOrEqual(THREAD_READ_QUIET_MS);
    expect(shown).toBeLessThanOrEqual(THREAD_READ_QUIET_MS + 100);
    expect(h.reads.view('main').load).toMatchObject({ threadId: 'thr_a', state: 'failed', error: INBOX_UNREACHABLE });
    // The third read is still out (32 s): it answers, and the thread opens.
    h.take('thr_a').answer(threadOf('thr_a', [2]));
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    expect(h.opened).toEqual(['main:thr_a']);
  }));

  test('reads that drop at once: the failure shows at the fifth, after the retry waits (about 7 s), as before', fake(async () => {
    let asked = 0;
    const h = harness(singlePane('thr_a'), undefined, async () => (asked += 1) > 0);
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    const shown = await drive(h, 9_000, false);
    const waits = THREAD_READ_RETRY_MS.slice(0, -1).reduce((a, b) => a + b, 0);
    expect(shown).toBeGreaterThanOrEqual(waits);
    expect(shown).toBeLessThanOrEqual(waits + 250);
    expect(asked).toBe(THREAD_READ_RETRY_MS.length - 1);
    await drive(h, 5_000, true);
    h.take('thr_a').answer(threadOf('thr_a', [2]));
    await settle();
    expect(h.reads.view('main').load).toBeNull();
    expect(h.opened).toEqual(['main:thr_a']);
  }));

  test('the pane closes during the wait: no timer is left, and nothing is read or said later', fake(async () => {
    const h = harness(singlePane('thr_a'), undefined, async () => true);
    stop = h.stopAll;
    h.show(singlePane('thr_a'));
    await drive(h, 8_100, true);
    expect(h.reads.view('main').load).toBeNull();
    h.show(openIn(singlePane('thr_a'), null, 'main'));
    await settle();
    expect(jest.getTimerCount()).toBe(0);
    const drawn = h.drawn.length;
    await drive(h, THREAD_READ_QUIET_MS, true);
    expect(h.pending).toHaveLength(0);
    expect(h.drawn.length).toBe(drawn);
  }));
});
