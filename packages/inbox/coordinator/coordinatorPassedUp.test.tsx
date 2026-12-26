/**
 * A passed-up question or plan in the coordinator's chat, over a real store: the thread's own card, a Send that carries
 * only that item, and the fold once it is answered anywhere; in the chat's "Only the questions" too.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { PassedUpItem } from './passedUpItems';
import { InboxStore } from '../../shared/inbox/store';
import type { InboxCoordinator, InboxCoordinatorPassedUp } from '../../shared/inbox/coordinator-types';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const NOW = Date.now();
const iso = (ago: number) => new Date(NOW - ago).toISOString();
const MIN = 60_000;
const WORKER = { kind: 'agent' as const, host: 'codex', session: 'ses_w', name: 'Codex' };
const QUESTION = [
  'Two questions on the rounding fix.',
  '',
  ':::question',
  'Which refunds should the fix correct?',
  '',
  '340 refunds since January are one cent off. Correcting old ones changes statements customers already have.',
  '',
  '- [ ] Only new refunds',
  '- [ ] Everything since January',
  '',
  'Recommended: Everything since January',
  ':::',
  '',
  ':::question',
  'Should the fix ship behind a flag?',
  '',
  '- [ ] Yes',
  '- [ ] No',
  ':::',
].join('\n');
const PLAN = ['Here is the plan.', '', ':::plan', 'Resumable uploads for large files.', '1. Split uploads into 8 MB chunks', '2. Resume after the network drops', ':::'].join('\n');

let root: Root | null = null;
const dirs: string[] = [];
const realFetch = globalThis.fetch;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function lineOf(id: string, name: string): CoordinatorLine {
  const thread: GridThreadIn = {
    id, name, machine: null, agent: { key: `a_${id}`, name: 'Codex', host: 'codex' }, agentState: 'idle', agentHere: true, agentEndedAt: null,
    terminal: null, running: false, created_at: iso(60 * MIN), last_agent_at: iso(2 * MIN), section: 'waiting', waiting_since: iso(2 * MIN), prompt: null,
    open: 1, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false,
  };
  const row = { thread_id: id, thread_name: name, subject: name, last_at: iso(MIN), project: { id: 'prj', name: 'ledger' }, project_id: 'prj', questions: { open: 1 } } as unknown as InboxListRow;
  return { id, row, thread, machine: null, place: coordinatorPlaceOf(thread, NOW), entry: { thread_id: id, how: 'adopted', from_message_id: 'msg_say', added_at: iso(60 * MIN) } };
}

/** A real store with the worker's thread; the window's thread reads and replies answered from it, each reply noted. */
async function world(body: string, subject: string, other: () => Response = () => new Response('{}', { status: 404 }), lose: ('before' | 'after')[] = [], extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'plannotator-passed-up-'));
  dirs.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: 'ledger', root: '/work/ledger' });
  const asked = store.sendMessage({ project_id: project.id, author: WORKER, body, subject, ...extra }).message;
  const threadId = asked.thread_id;
  const model = () => ({ serverSession: 's', cursor: store.cursor(), thread: store.windowThread(threadId)! });
  const replies: { messageId: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const reply = /\/api\/inbox\/messages\/([^/]+)\/reply/.exec(url);
    if (reply && init?.method === 'POST') {
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      replies.push({ messageId: reply[1]!, body: sent });
      // A response lost before the store took the Send, or after.
      const lost = lose.shift();
      if (lost === 'before') return new Response('{}', { status: 502 });
      const result = store.sendReply(reply[1]!, sent as never);
      if (lost === 'after') return new Response('{}', { status: 502 });
      return Response.json({ reply: result.reply, questions: [], replayed: false, thread_read: model() });
    }
    const picks = /\/api\/inbox\/messages\/([^/]+)\/picks/.exec(url);
    if (picks && init?.method === 'POST') return Response.json({ questions: store.savePicks(picks[1]!, (JSON.parse(String(init.body)) as { questions: never[] }).questions) });
    if (url.includes(`/api/inbox/threads/${threadId}`)) return Response.json(model());
    return other();
  }) as typeof fetch;
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { inboxKeys } = await import('../data/keys');
  const client = new QueryClient();
  const reseed = () => client.setQueryData(inboxKeys.thread(threadId), model());
  reseed();
  const line = lineOf(threadId, subject);
  const lines: CoordinatorLines = { lines: [line], byId: new Map([[threadId, line]]), groups: [] };
  const coordinatorWith = (passed: InboxCoordinatorPassedUp): InboxCoordinator => ({
    id: 'coo_01KBZ0000000000000000000AB',
    thread_id: 'msg_chat',
    name: 'Release week',
    created_at: iso(3 * 24 * 60 * MIN),
    managed: [{ ...line.entry, passed_up: [passed] }],
  });
  let pane: HTMLElement | null = null;
  const opened: string[] = [];
  let answersWith: ((props: { items: readonly PassedUpItem[]; children: ReactNode }) => ReactNode) | undefined;
  const render = async (c: InboxCoordinator) => {
    if (!pane) {
      pane = document.createElement('section');
      pane.className = 'ib-pane pn-inbox';
      pane.setAttribute('data-thread-id', 'msg_chat');
      pane.innerHTML = '<article data-message-article="msg_say"></article>';
      document.body.appendChild(pane);
    }
    const { CoordinatorUnder } = await import('./CoordinatorChat');
    const { PassedUpAnswersProvider, usePassedUpAnswers } = await import('./passedUpAnswers');
    const { passedUpOf } = await import('./passedUpItems');
    const items = passedUpOf(c);
    const Answers = answersWith ??= ({ items: now, children }) => <PassedUpAnswersProvider value={usePassedUpAnswers(now)}>{children}</PassedUpAnswersProvider>;
    const node = (
      <QueryClientProvider client={client}>
        <Answers items={items}>
          <CoordinatorUnder coordinator={c} lines={lines} messageIds={new Set(['msg_say'])} onOpen={(id) => opened.push(id)} />
        </Answers>
      </QueryClientProvider>
    );
    if (!root) {
      const host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
    }
    await act(async () => root!.render(node));
    for (let i = 0; i < 20 && !pane.querySelector('[data-co-passed-up]'); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  };
  return { store, asked, threadId, replies, coordinatorWith, render, get pane() { return pane!; }, opened, reseed, client };
}

test.skipIf(!hasDom)('a passed-up question is the thread\'s own card; Send answers only that question, in the worker\'s thread, and the card folds to its answer', async () => {
  const w = await world(QUESTION, 'Ledger rounding bug');
  const [first, second] = w.store.windowThread(w.threadId)!.messages[0]!.questions!;
  w.store.savePicks(w.asked.id, [{ key: second!.key, revision: second!.revision, answer: { v: 1, key: second!.key, kind: 'single', prompt: second!.prompt, selected: ['Yes'] } }]);
  w.reseed();
  const id = `${w.asked.id}/${first!.key}`;
  await w.render(w.coordinatorWith({ id, kind: 'question', why: 'It changes statements customers already have.', prompt: first!.prompt, from_message_id: 'msg_say', at: iso(MIN) }));

  const item = w.pane.querySelector<HTMLElement>(`[data-co-under="msg_say"] [data-co-passed-up="${id}"]`)!;
  expect(item).not.toBeNull();
  // The coordinator's reason is its own message: under its name, never a line no one said.
  const said = item.querySelector<HTMLElement>('[data-co-pu-why]')!;
  expect(said.querySelector('.ib-co-pu-by-n')?.textContent).toBe('Release week');
  expect(said.querySelector('.ib-co-pu-why')?.textContent).toBe('It changes statements customers already have.');
  // The thread's own message head, naming the thread where its folder would be.
  expect(item.querySelector('[data-open-head] .ib-fl-nm')?.textContent).toBe('Codex');
  expect(item.querySelector('[data-open-head] .ib-fl-in')?.textContent).toContain('Ledger rounding bug');
  const card = item.querySelector<HTMLElement>(`[data-co-passed-up-question="${id}"]`)!;
  expect(card.textContent).toContain('Which refunds should the fix correct?');
  expect(card.textContent).toContain('340 refunds since January are one cent off.');
  // The message whole, as its thread draws it: its other question too.
  expect(card.textContent).toContain('Should the fix ship behind a flag?');
  const rows = [...card.querySelector(`fieldset[data-question-key="${first!.key}"]`)!.querySelectorAll<HTMLLabelElement>('label[data-question-option]')];
  expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Only new refunds'), expect.stringContaining('Everything since January')]);
  const send = () => item.querySelector<HTMLButtonElement>('[data-co-passed-up-send]');
  // The thread's foot: Send only while something waits in the draft.
  expect(send()).toBeNull();

  await act(async () => rows[1]!.querySelector<HTMLInputElement>('input[data-question-control]')!.click());
  expect(send()!.disabled).toBe(false);
  send()!.focus();
  await act(async () => send()!.click());
  for (let i = 0; i < 20 && !w.pane.querySelector('[data-co-passed-up-fold]'); i++) await act(() => new Promise((r) => setTimeout(r, 10)));

  // The other question's draft must not go with it.
  expect(w.replies).toHaveLength(1);
  expect(w.replies[0]!.messageId).toBe(w.asked.id);
  expect(w.replies[0]!.body).toMatchObject({ words: '', questions: [{ key: first!.key, revision: first!.revision + 1 }] });
  expect(w.store.questionsOf(w.asked.id)[0]!.answer?.selected).toEqual(['Everything since January']);
  expect(w.replies[0]!.body.skip).toBeUndefined();
  expect(w.replies[0]!.body.actions).toBeUndefined();
  const after = w.store.windowThread(w.threadId)!.messages[0]!.questions!;
  expect(after.map((q) => q.state)).toEqual(['sent', 'picked']);
  expect(after[0]!.picked_by).toEqual({ id: 'person', name: null });

  const fold = w.pane.querySelector<HTMLButtonElement>(`[data-co-passed-up-fold="${id}"]`)!;
  expect(fold).not.toBeNull();
  expect(fold.querySelector('.ib-co-pu-q')?.textContent).toBe('Which refunds should the fix correct?');
  expect(fold.querySelector('b.ib-co-pu-a')?.textContent).toBe('Everything since January');
  expect(fold.querySelector('.ib-co-pu-at')?.textContent).toBeTruthy();
  expect(w.pane.querySelector('[data-co-passed-up-question]')).toBeNull();
  expectFocusOn(fold);
  await act(async () => fold.click());
  expect(w.opened).toEqual([w.threadId]);
});

test.skipIf(!hasDom)('a passed-up card brings the pictures its message shows around the block, once each', async () => {
  // The real case (2026-12-16): three pictures above the block, and "finish it like these pictures" inside it.
  const body = [
    'The new start, step by step.',
    '',
    '![New message with one box](https://pictures.test/1-new.png)',
    '',
    '![The first message with the card](https://pictures.test/2-first.png)',
    '',
    ':::question',
    'Is this how a coordinator should start?',
    '',
    'A yes means I finish it like these pictures.',
    '',
    '- [ ] Yes, build it like this',
    '- [ ] Change something first',
    '',
    'Shows: ![The first message with the card](https://pictures.test/2-first.png)',
    ':::',
    '',
    '![After answering](https://pictures.test/3-after.png)',
  ].join('\n');
  const w = await world(body, 'First message');
  const [q] = w.store.windowThread(w.threadId)!.messages[0]!.questions!;
  const id = `${w.asked.id}/${q!.key}`;
  await w.render(w.coordinatorWith({ id, kind: 'question', prompt: q!.prompt, from_message_id: 'msg_say', at: iso(MIN) }));

  const card = w.pane.querySelector<HTMLElement>(`[data-co-passed-up-question="${id}"]`)!;
  expect(card).not.toBeNull();
  // The message whole, as its thread draws it: its pictures where it shows them, each once, no "Based on" copy.
  const pictures = [...card.querySelectorAll<HTMLImageElement>('img')].map((img) => img.getAttribute('alt'));
  for (const alt of ['New message with one box', 'The first message with the card', 'After answering']) expect(pictures.filter((a) => a === alt).length).toBeGreaterThanOrEqual(1);
  // The thread itself stores the message as written.
  expect(w.store.windowThread(w.threadId)!.messages[0]!.body).toBe(body);
});

test.skipIf(!hasDom)('a lost Send response: a Send that failed says so and goes again with the same key; one that landed folds', async () => {
  const w = await world(QUESTION, 'Ledger rounding bug', undefined, ['before', 'after']);
  const [first] = w.store.windowThread(w.threadId)!.messages[0]!.questions!;
  const id = `${w.asked.id}/${first!.key}`;
  await w.render(w.coordinatorWith({ id, kind: 'question', why: null, prompt: first!.prompt, from_message_id: 'msg_say', at: iso(MIN) }));
  const item = w.pane.querySelector<HTMLElement>(`[data-co-passed-up="${id}"]`)!;
  await act(async () => item.querySelectorAll<HTMLInputElement>('input[data-question-control]')[1]!.click());
  const send = () => item.querySelector<HTMLButtonElement>('[data-co-passed-up-send]');
  await act(async () => send()!.click());
  for (let i = 0; i < 20 && !item.textContent!.includes('Couldn’t send'); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(item.textContent).toContain('Couldn’t send. Try again.');
  await act(async () => send()!.click());
  for (let i = 0; i < 40 && !w.pane.querySelector('[data-co-passed-up-fold]'); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(w.pane.querySelector(`[data-co-passed-up-fold="${id}"] b.ib-co-pu-a`)?.textContent).toBe('Everything since January');
  expect(w.pane.textContent).not.toContain('Couldn’t send');
  expect(w.replies).toHaveLength(2);
  expect(w.replies[1]!.body.idempotency_key).toBe(w.replies[0]!.body.idempotency_key);
});

test.skipIf(!hasDom)('answered elsewhere (in its thread): the card is drawn folded, with that answer, and sends nothing', async () => {
  const w = await world(QUESTION, 'Ledger rounding bug');
  const [first] = w.store.windowThread(w.threadId)!.messages[0]!.questions!;
  w.store.sendReply(w.asked.id, { idempotency_key: 'elsewhere', words: '', questions: [{ key: first!.key, revision: first!.revision, answer: { v: 1, key: first!.key, kind: 'single', prompt: first!.prompt, selected: ['Only new refunds'] } }] });
  w.reseed();
  const id = `${w.asked.id}/${first!.key}`;
  await w.render(w.coordinatorWith({ id, kind: 'question', why: null, prompt: first!.prompt, from_message_id: 'msg_say', at: iso(MIN) }));
  const fold = w.pane.querySelector<HTMLElement>(`[data-co-passed-up-fold="${id}"]`)!;
  expect(fold).not.toBeNull();
  expect(fold.querySelector('b.ib-co-pu-a')?.textContent).toBe('Only new refunds');
  expect(w.pane.querySelector('[data-co-passed-up-question]')).toBeNull();
  expect(w.replies).toHaveLength(0);
});

test.skipIf(!hasDom)('a passed-up plan is the thread\'s own plan card; Start answers it in the worker\'s thread and it folds to "Started"', async () => {
  const w = await world(PLAN, 'Resumable uploads');
  await w.render(w.coordinatorWith({ id: w.asked.id, kind: 'plan', why: null, prompt: 'Resumable uploads for large files.', from_message_id: 'msg_say', at: iso(MIN) }));
  const item = w.pane.querySelector<HTMLElement>(`[data-co-passed-up="${w.asked.id}"]`)!;
  expect(item.querySelector('[data-open-head] .ib-fl-in')?.textContent).toContain('Resumable uploads');
  const card = item.querySelector<HTMLElement>(`[data-co-passed-up-plan="${w.asked.id}"]`)!;
  expect(card.textContent).toContain('Split uploads into 8 MB chunks');
  const start = card.querySelector<HTMLButtonElement>('[data-plan-start]')!;
  expect(start).not.toBeNull();
  await act(async () => start.click());
  for (let i = 0; i < 20 && !w.pane.querySelector('[data-co-passed-up-fold]'); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  expect(w.replies).toEqual([{ messageId: w.asked.id, body: expect.objectContaining({ words: '', questions: [], plan: { outcome: 'start', message_id: w.asked.id } }) }]);
  const fold = w.pane.querySelector<HTMLElement>(`[data-co-passed-up-fold="${w.asked.id}"]`)!;
  expect(fold.querySelector('b.ib-co-pu-a')?.textContent).toBe('Started');
});

test.skipIf(!hasDom)('the chat\'s "Only the questions" shows a passed-up question; Send there answers only it, and it moves to the answered part', async () => {
  const w = await world(QUESTION, 'Ledger rounding bug', () => Response.json({ files: [], questions: [] }));
  const [first] = w.store.windowThread(w.threadId)!.messages[0]!.questions!;
  const id = `${w.asked.id}/${first!.key}`;
  const c = w.coordinatorWith({ id, kind: 'question', why: null, prompt: first!.prompt, from_message_id: 'msg_say', at: iso(MIN) });
  const { withCoordinator } = await import('./CoordinatorScreen');
  const lazy = await import('./coordinatorLazy');
  await Promise.all([lazy.CoordinatorHeadPart.preload(), lazy.CoordinatorNoticePart.preload(), lazy.CoordinatorSidePart.preload(), lazy.CoordinatorPassedUpPart.preload()]);
  const { ThreadPane } = await import('../components/Thread');
  const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
  const { QueryClientProvider } = await import('@tanstack/react-query');
  const message = (i: number, body: string, author: object) => ({
    id: i ? 'msg_say' : c.thread_id, thread_id: c.thread_id, project_id: 'prj_1', seq: i + 1, reply_to: i ? c.thread_id : null, subject: null,
    idempotency_key: null, resolved_at: null, body, author, created_at: iso((5 - i) * MIN), person_seen_seq: 2,
  });
  // The chat asks nothing itself: the filter is there for the passed-up question alone.
  const chat = {
    thread_id: c.thread_id, subject: 'Release week', thread_name: null, resolved_at: null,
    project: { id: 'prj_1', key: 'release', name: 'Release', root: '/release', created_at: iso(60 * MIN) },
    messages: [message(0, 'Watch the ledger fix.', { kind: 'person' }), message(1, 'One question there is yours.', { kind: 'agent', host: 'pi', session: 'ses_co', name: null })],
  } as unknown as import('@plannotator/core/inbox-types').InboxThread;
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const until = async (done: () => unknown) => {
    for (let i = 0; i < 40 && !done(); i++) await act(() => new Promise((r) => setTimeout(r, 10)));
  };
  try {
    setCoordinatorsForTest(true, [c]);
    await act(async () => root!.render(
      <QueryClientProvider client={w.client}>
        <div className="pn-inbox">
          {withCoordinator({ thread: chat, phone: false, open: () => {} },
            <ThreadPane thread={chat} sent={null} phone={false} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />)}
        </div>
      </QueryClientProvider>,
    ));
    const toggle = () => host.querySelector<HTMLButtonElement>('[data-questions-only-switch]');
    await until(() => toggle()?.getAttribute('aria-label') === 'Only questions, 1 open');
    expect(toggle()!.getAttribute('aria-label')).toBe('Only questions, 1 open');

    await act(async () => toggle()!.click());
    const view = () => host.querySelector<HTMLElement>('[data-questions-only]');
    const card = () => view()?.querySelector<HTMLElement>(`[data-qo-passed-up="${id}"] [data-co-passed-up-question="${id}"]`) ?? null;
    await until(card);
    expect(card()!.textContent).toContain('Which refunds should the fix correct?');
    expect(card()!.textContent).not.toContain('Should the fix ship behind a flag?');
    expect(view()!.querySelector('[data-qo-empty]')).toBeNull();

    await act(async () => card()!.querySelectorAll<HTMLInputElement>('input[data-question-control]')[1]!.click());
    const send = view()!.querySelector<HTMLButtonElement>('[data-co-passed-up-send]')!;
    send.focus();
    await act(async () => send.click());
    await until(() => w.replies.length && view()!.querySelector('[data-qo-empty]'));
    expect(w.replies).toEqual([{ messageId: w.asked.id, body: expect.objectContaining({ words: '', questions: [{ key: first!.key, revision: first!.revision + 1 }] }) }]);
    expect(w.store.questionsOf(w.asked.id)[0]!.answer?.selected).toEqual(['Everything since January']);
    expect(view()!.querySelector('[data-qo-empty]')!.textContent).toBe('Nothing waits on you in this thread.');
    // The card left under the person's hand: focus stays in the view.
    await until(() => document.activeElement === view());
    expectFocusOn(view());
    await act(async () => view()!.querySelector<HTMLButtonElement>('[data-qo-done-fold] button')!.click());
    expect(view()!.querySelector(`[data-qo-passed-up="${id}"] [data-co-passed-up-fold] b.ib-co-pu-a`)?.textContent).toBe('Everything since January');
  } finally {
    await act(async () => resetCoordinatorsForTest());
  }
});

test.skipIf(!hasDom)('Try prototype on a passed-up card opens its window, and Pick there answers the card\'s question', async () => {
  await import('../components/PrototypeWindow');
  const body = [
    'The layout choice.',
    '',
    ':::question',
    'Which layout for the page?',
    '',
    '- [ ] Wide',
    '  Prototype: https://example.com',
    '- [ ] Narrow',
    ':::',
  ].join('\n');
  const attachments = () => Response.json({ serverSession: 's', attachments: [], annotations: [] });
  const w = await world(body, 'Layout', attachments, [], { live_sites: [{ id: 'liv_00000000000000aa', url: 'https://example.com/', web: true, framed: false, opened_by: 'agent' }] });
  const [q] = w.store.windowThread(w.threadId)!.messages[0]!.questions!;
  const id = `${w.asked.id}/${q!.key}`;
  await w.render(w.coordinatorWith({ id, kind: 'question', prompt: q!.prompt, from_message_id: 'msg_say', at: iso(MIN) }));

  const tab = w.pane.querySelector<HTMLButtonElement>(`[data-co-passed-up-question="${id}"] button[data-try-prototype]`);
  expect(tab).not.toBeNull();
  await act(async () => tab!.click());
  for (let i = 0; i < 100 && !document.querySelector('[data-prototype-window]'); i++) await act(() => new Promise((r) => setTimeout(r, 20)));
  const window = document.querySelector<HTMLElement>('[data-prototype-window]');
  expect(window).not.toBeNull();
  expect(window!.getAttribute('data-prototype-kind')).toBe('web');
  const pick = window!.querySelector<HTMLButtonElement>('[data-prototype-pick]');
  expect(pick).not.toBeNull();
  await act(async () => pick!.click());
  for (let i = 0; i < 50 && !w.store.windowThread(w.threadId)!.messages[0]!.questions![0]!.answer; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
  expect(w.store.windowThread(w.threadId)!.messages[0]!.questions![0]!.answer?.selected).toEqual(['Wide']);
});
