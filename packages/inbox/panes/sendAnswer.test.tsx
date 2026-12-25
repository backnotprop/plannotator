/**
 * A Send in a pane, as the window makes it: the Send stores its own answer (data/actions/send.ts), then the pane takes
 * it (ThreadSlot.tsx `onSentRead`), with a read of the thread landing before, after or not at all.
 *
 * What regresses: the agent's working line, or a message it wrote meanwhile, gone from the screen because the Send's
 * older answer replaced a newer read; a pane that goes on from the thread as it was before the Send.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InboxMessageWire, InboxRun, InboxThread } from '@plannotator/core/inbox-types';
import { inboxApi, InboxApiError, type ListModel, type ThreadModel } from '../api';
import { useSendReply } from '../data/actions/send';
import { heldThread } from '../data/queries/thread';
import { createKeyedSignal } from '../signal';
import { singlePane } from './model';
import type { PaneReads } from './paneReads';
import type { ShownReads } from './shownReads';
import { usePaneOpening, usePaneReads, useShownReads } from './usePaneOpens';

const hasDom = typeof document !== 'undefined';
const T = 'thr_a';
const PROJECT = { id: 'prj_1', key: 'billing-abcdef', name: 'billing', root: '/work/billing', created_at: '2026-10-12T09:00:00.000Z', repo: null, repo_known: true as const };
const LAUNCH = { id: 'lch_1' } as unknown as InboxMessageWire['launch'];

const message = (id: string, seq: number, extra: Partial<InboxMessageWire> = {}): InboxMessageWire => ({
  id, seq, project_id: PROJECT.id, thread_id: T, reply_to: id === T ? null : T, author: { kind: 'agent', host: 'pi', session: 'ses_a', name: 'Pi' },
  subject: id === T ? T : null, body: id, created_at: '2026-10-12T17:10:00.000Z', resolved_at: null, idempotency_key: null, ...extra,
});
const thread = (...messages: InboxMessageWire[]): InboxThread => ({ thread_id: T, project: PROJECT, subject: T, thread_name: null, resolved_at: null, messages });
const model = (cursor: number, t: InboxThread, state?: 'starting' | 'working'): ThreadModel => ({ serverSession: 's', cursor, thread: t, ...(state ? { run: { state } as unknown as InboxRun } : {}) });

const ROOT = message(T, 18, { launch: LAUNCH });
const REPLY = message('msg_reply', 20, { author: { kind: 'person' } });
const WROTE = message('msg_wrote', 21);
const BEFORE = model(18, thread(ROOT));
const ANSWER = model(20, thread(ROOT, REPLY), 'starting');
const WORKING = model(22, thread(ROOT, REPLY, WROTE), 'working');

let root: Root | null = null;
let restore: (() => void) | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  restore?.();
  restore = null;
});

async function mount(first?: ThreadModel) {
  const client = new QueryClient();
  const asked: { answer: (m: ThreadModel) => void; fail: (cause: unknown) => void }[] = [];
  const out = {} as { reads: PaneReads; shown: ShownReads; send: ReturnType<typeof useSendReply> };
  const list = { sections: [{ id: 'new', title: 'New', threads: [{ thread_id: T }] }] } as unknown as ListModel;
  const deps = {
    client,
    read: () => new Promise<ThreadModel>((answer, fail) => void asked.push({ answer, fail })),
    drawReady: async () => {},
    latest: () => list,
    firstList: () => ({ done: true, promise: Promise.resolve() }),
    filesSignals: createKeyedSignal(),
  };
  const panes = singlePane(T);
  function Window() {
    out.reads = usePaneReads(deps, panes);
    usePaneOpening(out.reads, panes, () => {});
    out.shown = useShownReads(out.reads, { latest: deps.latest, filesSignals: deps.filesSignals, split: true, open: () => T }, client);
    out.send = useSendReply();
    return null;
  }
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(<QueryClientProvider client={client}><Window /></QueryClientProvider>));
  const land = (step: () => unknown) => act(async () => { step(); for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  if (first) await land(() => asked.shift()!.answer(first));
  return {
    ...out, asked, land,
    held: () => heldThread(client, T),
    loaded: () => out.reads.readOf(T).loaded?.messages.map((m) => m.id),
    /** Send pressed: its answer waits until `answers`. */
    press: () => {
      let answers!: (m: ThreadModel) => void;
      const reply = new Promise<ThreadModel>((done) => (answers = done));
      const spy = spyOn(inboxApi, 'reply').mockImplementation((async () => ({ reply: REPLY, questions: [], replayed: false, thread_read: await reply })) as unknown as typeof inboxApi.reply);
      restore = () => spy.mockRestore();
      void out.send.mutateAsync({ messageId: T, input: { words: 'Go', with_thread: true } as never }).then((sent) => out.reads.refreshThread(T, sent.thread_read));
      return (m: ThreadModel) => land(() => answers(m));
    },
  };
}

describe.skipIf(!hasDom)('a Send in a pane', () => {
  test("its answer, then the read a frame started before it: the agent works, and its message shows", async () => {
    const w = await mount(BEFORE);
    const answers = w.press();
    await w.land(() => w.shown.launched(new Set([T])));
    await answers(ANSWER);
    await w.land(() => w.asked.shift()!.answer(WORKING));
    expect(w.held()?.run?.state).toBe('working');
    expect(w.loaded()).toEqual([T, 'msg_reply', 'msg_wrote']);
  });

  test('the read, then its older answer: the agent still works, and its message stays', async () => {
    const w = await mount(BEFORE);
    const answers = w.press();
    await w.land(() => w.shown.launched(new Set([T])));
    await w.land(() => w.asked.shift()!.answer(WORKING));
    await answers(ANSWER);
    expect(w.held()?.run?.state).toBe('working');
    expect(w.held()?.thread.messages.map((m) => m.id)).toEqual([T, 'msg_reply', 'msg_wrote']);
    expect(w.loaded()).toEqual([T, 'msg_reply', 'msg_wrote']);
  });

  test('its answer alone: the pane goes on from the thread with the sent reply', async () => {
    const w = await mount(BEFORE);
    await w.press()(ANSWER);
    expect(w.loaded()).toEqual([T, 'msg_reply']);
    expect(w.asked).toHaveLength(0);
  });

  test("a first reply that starts an agent: the frame that names the thread reads it, and the agent works", async () => {
    const plain = message(T, 18);
    const starts = { ...REPLY, launch: LAUNCH };
    const w = await mount(model(18, thread(plain)));
    await w.press()(model(20, thread(plain, starts), 'starting'));
    await w.land(() => w.shown.launched(new Set([T])));
    expect(w.asked).toHaveLength(1);
    await w.land(() => w.asked.shift()!.answer(model(22, thread(plain, starts), 'working')));
    expect(w.held()?.run?.state).toBe('working');
  });

  test('while the first read is still out: the pane is open with the sent reply, and that late read takes nothing away', async () => {
    const w = await mount();
    await w.press()(ANSWER);
    expect(w.loaded()).toEqual([T, 'msg_reply']);
    expect(w.reads.view('main')).toMatchObject({ load: null, look: { threadId: T }, openedWith: { threadId: T } });
    await w.land(() => w.asked.shift()!.answer(BEFORE));
    expect(w.held()?.thread.messages.map((m) => m.id)).toEqual([T, 'msg_reply']);
    expect(w.loaded()).toEqual([T, 'msg_reply']);
  });

  test('after a read that failed: the failure goes as its answer lands', async () => {
    const w = await mount();
    await w.land(() => w.asked.shift()!.fail(new InboxApiError(500, 'broken', 'It broke.')));
    expect(w.reads.view('main').load?.state).toBe('failed');
    await w.press()(ANSWER);
    expect(w.reads.view('main').load).toBeNull();
  });
});
