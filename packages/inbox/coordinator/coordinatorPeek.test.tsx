import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { expectFocusOn } from '../../../tests/helpers/focus';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';

const hasDom = typeof document !== 'undefined';
const NOW = Date.now();
const MIN = 60_000;
const iso = (ago: number) => new Date(NOW - ago).toISOString();

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = '';
  root = null;
  host = null;
  globalThis.fetch = realFetch;
});

let wrap: (node: ReactNode) => ReactNode = (node) => node;
async function render(node: ReactNode) {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient();
  wrap = (inner) => <QueryClientProvider client={client}>{inner}</QueryClientProvider>;
  await act(async () => root!.render(wrap(node)));
}
/** The same tree drawn again with new props (state kept). */
const rerender = (node: ReactNode) => act(async () => root!.render(wrap(node)));

function line(id: string, name: string, over: Partial<GridThreadIn>, entry: Partial<InboxCoordinatorThread> = {}): CoordinatorLine {
  const thread: GridThreadIn = {
    id, name, machine: null, agent: { key: `a_${id}`, name: 'Codex', host: 'codex' }, agentState: 'working', agentHere: true, agentEndedAt: null,
    terminal: null, running: true, created_at: iso(60 * MIN), last_agent_at: null, section: 'quiet', waiting_since: null, prompt: null,
    open: 0, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false, ...over,
  };
  const row = { thread_id: id, thread_name: name, subject: name, last_at: iso(MIN), project: { id: 'prj_harbor', name: 'harbor' }, project_id: 'prj_harbor', questions: { open: 0 } } as unknown as InboxListRow;
  return { id, row, thread, machine: null, place: coordinatorPlaceOf(thread, NOW), entry: { thread_id: id, how: 'started', from_message_id: null, added_at: iso(90 * MIN), ...entry } };
}

const PAGE = line('msg_page', 'Pagination for the list endpoint', { steps: { done: 2, total: 4, doing: 'Cover the edge pages', at: iso(MIN) }, last_agent_at: iso(20 * MIN) }, { status_line: { text: 'writing the cursor tests', at: iso(MIN) } });
const LEDGER = line('msg_ledger', 'Ledger rounding bug', { steps: { done: 4, total: 5, doing: 'Get the suite green', at: iso(MIN) } });
/** Steps to do and nothing known that happened (no start time either): all a peek could show is what the read brings. */
const BARE = line('msg_bare', 'Quill docs sidebar', { steps: { done: 1, total: 3, doing: 'Draw the sidebar', at: iso(MIN) } }, { added_at: 'never' });
const QUIET = line('msg_quiet', 'Rebuild the search index', {}, { added_at: 'never' });
const LINES = [PAGE, LEDGER, QUIET];
const linesOf = (lines: CoordinatorLine[]): CoordinatorLines => ({ lines, byId: new Map(lines.map((l) => [l.id, l])), groups: [{ group: 'working', lines }] });

const coordinator = (): InboxCoordinator => ({
  id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: 'Release week', created_at: iso(3 * 24 * 60 * MIN), managed: LINES.map((l) => l.entry),
  activity: [
    { kind: 'status', thread_id: 'msg_page', text: 'writing the cursor tests', at: iso(5 * MIN) },
    { kind: 'note', thread_id: 'msg_page', text: 'Told it to cover the last page', at: iso(40 * MIN) },
  ],
});

const STEPS: InboxStepsWire[] = [
  {
    id: 'stp_1', project_id: 'prj_harbor', thread_id: 'msg_page', agent: { kind: 'agent', host: 'codex', session: 'ses_1', name: null }, updated_at: iso(MIN), presence: 'working',
    steps: [
      { step: 'Read the cursor code', status: 'done', note: null, at: iso(50 * MIN) },
      { step: 'Write the cursor', status: 'done', note: null, at: iso(30 * MIN) },
      { step: 'Update the API reference', status: 'todo', note: null, at: iso(30 * MIN) },
      { step: 'Cover the edge pages', status: 'doing', note: '7 of 12 written', at: iso(10 * MIN) },
    ],
  },
];

/** Every request; a thread's steps answer STEPS (for any thread: the test counts which were asked). */
function watch() {
  const paths: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    paths.push(path);
    if (path.includes('/steps')) return Response.json({ on: true, steps: STEPS });
    return Response.json({});
  }) as typeof fetch;
  return { paths, steps: () => paths.filter((p) => p.includes('/steps')) };
}

const rowButton = (id: string) => document.querySelector<HTMLButtonElement>(`[data-co-row="${id}"]`);
const openThread = (id: string) => peek(id)!.querySelector<HTMLButtonElement>('.ib-co-open-thread')!;
const peek = (id: string) => document.querySelector(`[data-co-peek="${id}"]`);
const li = (id: string) => document.querySelector(`[data-co-row="${id}"]`)!.closest('li')!;
const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

test.skipIf(!hasDom)('one row opens at a time and Escape inside restores focus to that row', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={() => {}} />);
  const toggle = rowButton('msg_page')!;
  expect(toggle.textContent).toContain('Pagination for the list endpoint');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.textContent).toContain('2/4');
  // Closed: no fill and no peek.
  expect(li('msg_page').hasAttribute('data-co-open')).toBe(false);
  expect(peek('msg_page')).toBeNull();

  await act(async () => toggle.click());
  await settle();
  expectFocusOn(toggle, 'the expanded row');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(li('msg_page').hasAttribute('data-co-open')).toBe(true);
  expect(toggle.getAttribute('aria-controls')).toBe(peek('msg_page')!.id);

  // Opening another closes the first.
  await act(async () => rowButton('msg_ledger')!.click());
  await settle();
  expect(peek('msg_page')).toBeNull();
  expect(peek('msg_ledger')).not.toBeNull();
  expect(document.querySelectorAll('[data-co-open]').length).toBe(1);

  await act(async () => rowButton('msg_ledger')!.click());
  expect(peek('msg_ledger')).toBeNull();
  expect(document.querySelectorAll('[data-co-open]').length).toBe(0);

  await act(async () => toggle.click());
  await settle();
  const inside = openThread('msg_page');
  inside.focus();
  await act(async () => inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(peek('msg_page')).toBeNull();
  expectFocusOn(toggle, 'the row, after Escape');
});

test.skipIf(!hasDom)('the peek: only the steps still to do, with a note after its words, and nothing that happened; the steps read once, only on open', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const reads = watch();
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={() => {}} />);
  await settle();
  // No peek open: no row's steps are read.
  expect(reads.steps()).toEqual([]);

  await act(async () => rowButton('msg_page')!.click());
  await settle();
  expect(reads.steps()).toHaveLength(1);
  expect(reads.steps()[0]).toContain('msg_page');
  const p = peek('msg_page')!;
  const steps = [...p.querySelectorAll('[data-co-step]')].map((s) => [s.getAttribute('data-co-step'), s.querySelector('.ib-co-pk-t')!.textContent, s.querySelector('.ib-co-pk-n')?.textContent ?? null]);
  expect(steps).toEqual([
    ['doing', 'Cover the edge pages', '7 of 12 written'],
    ['todo', 'Update the API reference', null],
  ]);
  // Its checklist and any open question only (the owner, 2026-12-14): the coordinator's activity lines are not drawn.
  expect(p.textContent).not.toContain('Told it to cover the last page');
  expect(p.textContent).not.toContain('Started it');
  // Closing and nothing else: no more reads.
  await act(async () => rowButton('msg_page')!.click());
  await settle();
  expect(reads.steps()).toHaveLength(1);
});

test.skipIf(!hasDom)('rows without open steps show plain counts, and a peek with every step done draws no steps and no PR events', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const done = line('msg_done', 'Flaky checkout test', { steps: { done: 4, total: 4, doing: null, at: iso(MIN) } }, { added_at: 'never' });
  const merged = line('msg_merged', 'Webhook retry backoff', { steps: { done: 5, total: 5, doing: null, at: iso(MIN) }, pulls: [{ key: 'gh:o/r#398', label: '#398', state: 'merged', added_at: null, read_at: iso(30 * MIN), checks: 'passing', review: null }] }, { added_at: 'never' });
  await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([QUIET, done, merged])} onOpen={() => {}} />);
  expect(rowButton('msg_quiet')!.querySelector('.ib-co-steps')!.textContent).toBe('');
  expect(rowButton('msg_done')!.querySelector('.ib-co-steps')!.textContent).toBe('4/4');
  // Every step done: no steps part, and the merged PR is not told there.
  globalThis.fetch = (async (_input: RequestInfo | URL) => Response.json({ on: true, steps: [{ ...STEPS[0]!, steps: STEPS[0]!.steps.map((s) => ({ ...s, status: 'done' })) }] })) as typeof fetch;
  await act(async () => rowButton('msg_merged')!.click());
  await settle();
  const p = peek('msg_merged')!;
  expect(p.querySelector('.ib-co-pk-steps')).toBeNull();
  expect(p.textContent).not.toContain('PR #398 merged');
});

test.skipIf(!hasDom)('the steps read is aborted when the peek closes or the list goes, and given up after the thread PR reads time', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const { THREAD_PULLS_READ_MS } = await import('../api');
  const signals: AbortSignal[] = [];
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    signals.push(init!.signal!);
    return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
  }) as typeof fetch;
  // The read's own timer, caught so the test fires it rather than waiting.
  const realSetTimeout = globalThis.setTimeout;
  const timers: (() => void)[] = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === THREAD_PULLS_READ_MS) {
      timers.push(fn);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }
    return realSetTimeout(fn, ms, ...rest);
  }) as typeof setTimeout;
  try {
    await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([BARE])} onOpen={() => {}} />);
    await act(async () => rowButton('msg_bare')!.click());
    await settle();
    expect(signals).toHaveLength(1);
    expect(openThread('msg_bare')).not.toBeNull();
    // Closed: the read ends.
    await act(async () => rowButton('msg_bare')!.click());
    expect(signals[0]!.aborted).toBe(true);
    // Reopened and the list goes: that read ends too.
    await act(async () => rowButton('msg_bare')!.click());
    await settle();
    expect(signals).toHaveLength(2);
    act(() => root!.unmount());
    root = null;
    expect(signals[1]!.aborted).toBe(true);
    // A stalled read (a linked computer asleep) is given up at the PR reads' time; the person can retry without reopening the row.
    await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([BARE])} onOpen={() => {}} />);
    await act(async () => rowButton('msg_bare')!.click());
    await settle();
    expect(signals).toHaveLength(3);
    expect(timers.length).toBeGreaterThan(0);
    await act(async () => timers.at(-1)!());
    await settle();
    expect(signals[2]!.aborted).toBe(true);
    expect(rowButton('msg_bare')!.getAttribute('aria-expanded')).toBe('true');
    await act(async () => peek('msg_bare')!.querySelector<HTMLButtonElement>('.ib-co-retry button')!.click());
    await settle();
    expect(signals).toHaveLength(4);
    expect(signals[3]!.aborted).toBe(false);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test.skipIf(!hasDom)('a worker without steps or questions still opens in place and offers its thread', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const opened: string[] = [];
  globalThis.fetch = Object.assign(async () => Response.json({ on: true, steps: [] }), { preconnect: realFetch.preconnect });
  await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([QUIET])} onOpen={(t) => opened.push(t)} />);
  await act(async () => rowButton(QUIET.id)!.click());
  await settle();
  expect(opened).toEqual([]);
  expect(rowButton(QUIET.id)!.getAttribute('aria-expanded')).toBe('true');
  await act(async () => openThread(QUIET.id).click());
  expect(opened).toEqual([QUIET.id]);
});

test.skipIf(!hasDom)('finishing the last step keeps focus on the same row and leaves its actions available', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const c = { ...coordinator(), activity: [] };
  await render(<CoordinatorList coordinator={c} lines={linesOf([LEDGER])} onOpen={() => {}} />);
  const row = rowButton(LEDGER.id)!;
  await act(async () => { row.focus(); row.click(); });
  const allDone = { ...LEDGER, place: { ...LEDGER.place, steps: { done: 5, total: 5 } } } as CoordinatorLine;
  await rerender(<CoordinatorList coordinator={c} lines={linesOf([allDone])} onOpen={() => {}} />);
  expectFocusOn(row, 'the worker row');
  expect(row.textContent).toContain('5/5');
  expect(openThread(LEDGER.id)).not.toBeNull();
});

test.skipIf(!hasDom)("a worker's open question and its full thread share one tab; its answered question and proposed next step stay out of its drop-down", async () => {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  const { useState } = await import('react');
  const done = line('msg_done', 'Completed worker', { steps: { done: 4, total: 4, doing: null, at: iso(MIN) } },
    { status_line: { text: 'Proposed next step: Compare tablet sizes', at: iso(MIN) } });
  const c = { ...coordinator(), managed: [done.entry, PAGE.entry] };
  const chat = { thread_id: c.thread_id, messages: [] } as unknown as import('@plannotator/core/inbox-types').InboxThread;
  const reads: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    reads.push(path);
    if (path.includes('/steps')) return Response.json({ on: true, steps: [] });
    const questions = [
      { message_id: 'msg_q', key: 'q-zero', prompt: 'Which grid?', kind: 'single', state: 'sent', answer: { selected: ['Twelve columns'] } },
      { message_id: 'msg_q', key: 'q-one', prompt: 'Which layout?', kind: 'single', state: 'open', answer: null },
    ];
    return Response.json({ cursor: 1, thread: { thread_id: done.id, messages: [{ id: 'msg_q', questions, author: { kind: 'agent' } }] } });
  }) as typeof fetch;
  const selected: unknown[] = [];
  function Dock() {
    const [target, setTarget] = useState<import('./CoordinatorScreen').WorkerTarget | null>(null);
    return <CoordinatorTabs coordinator={c} thread={chat} phone={false} compact={false} visible lines={linesOf([done, PAGE])}
      target={target} show={(t) => { selected.push(t); setTarget(t); }} onBack={() => {}} onCompact={() => {}} onWorkerFocus={() => {}}
      workerFocus={false} openOutside={() => {}} />;
  }
  await render(<Dock />);
  expect(reads).toHaveLength(0);
  expect(li(done.id).querySelector('[data-co-group="needs_you"]')).toBeNull();
  await act(async () => rowButton(done.id)!.click());
  await settle();
  // The proposed next step stays the row's status line, not repeated below it; only the open question is listed.
  expect(peek(done.id)!.textContent).not.toContain('Compare tablet sizes');
  expect([...peek(done.id)!.querySelectorAll('.ib-co-question')].map((q) => q.textContent)).toEqual(['Which layout?Needs you']);
  const answer = peek(done.id)!.querySelector<HTMLButtonElement>('.ib-co-question')!;
  expect(reads.some((r) => r.includes('/seen') || r.includes(PAGE.id))).toBe(false);
  await act(async () => answer.click());
  expect(selected.at(-1)).toEqual({ id: done.id, messageId: 'msg_q', questionKey: 'q-one' });
  const list = document.querySelector<HTMLButtonElement>('.ib-co-tabs [role="tab"][data-key="threads"]')!;
  await act(async () => list.click());
  expect(rowButton(done.id)?.getAttribute('aria-expanded')).toBe('true');
  await act(async () => openThread(done.id).click());
  expect(document.querySelectorAll('.ib-co-tabs [role="tab"]:not([data-key="threads"])')).toHaveLength(1);
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Completed worker"]')!.click());
  expect(list.getAttribute('aria-selected')).toBe('true');
  expect(document.querySelectorAll('.ib-co-tabs [role="tab"]:not([data-key="threads"])')).toHaveLength(0);
});

test.skipIf(!hasDom)("a worker row's drop-down shows its checklist and its open question only, and Open thread", async () => {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  // Waiting on the person, with a proposed next step on its row and two things the coordinator did.
  const worker = line('msg_page', 'Pagination for the list endpoint', { open: 1, prompt: 'Keep the old cursor?', section: 'waiting', steps: { done: 2, total: 4, doing: 'Cover the edge pages', at: iso(MIN) } },
    { status_line: { text: 'Proposed next step: Ship the cursor behind a flag', at: iso(MIN) } });
  const c = { ...coordinator(), managed: [worker.entry] };
  const chat = { thread_id: c.thread_id, messages: [] } as unknown as import('@plannotator/core/inbox-types').InboxThread;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/steps')) return Response.json({ on: true, steps: STEPS });
    const questions = [
      { message_id: 'msg_ask', key: 'q-old', prompt: 'Which page size?', kind: 'single', state: 'sent', answer: { selected: ['50'] } },
      { message_id: 'msg_ask', key: 'q-new', prompt: 'Keep the old cursor?', kind: 'single', state: 'open', answer: null },
    ];
    return Response.json({ cursor: 1, thread: { thread_id: worker.id, messages: [{ id: 'msg_ask', questions, author: { kind: 'agent' } }] } });
  }) as typeof fetch;
  const shown: unknown[] = [];
  await render(<CoordinatorTabs coordinator={c} thread={chat} phone={false} compact={false} visible lines={linesOf([worker])} target={null}
    show={(t) => shown.push(t)} onBack={() => {}} onCompact={() => {}} onWorkerFocus={() => {}} workerFocus={false} openOutside={() => {}} />);
  await act(async () => rowButton(worker.id)!.click());
  await settle();
  const p = peek(worker.id)!;
  // Its checklist: the steps still to do.
  expect([...p.querySelectorAll('[data-co-step] .ib-co-pk-t')].map((s) => s.textContent)).toEqual(['Cover the edge pages', 'Update the API reference']);
  // Its open question, and no answered one.
  expect([...p.querySelectorAll('.ib-co-question')].map((q) => q.firstElementChild!.textContent)).toEqual(['Keep the old cursor?']);
  expect(p.textContent).not.toContain('Which page size?');
  // Nothing else: no coordinator activity, no proposed next step repeated, no reason line, no PR or start events.
  for (const gone of ['Told it to cover the last page', 'Started it', 'Proposed next step', 'Ship the cursor behind a flag', 'No questions yet']) expect(p.textContent).not.toContain(gone);
  expect(p.querySelector('[data-co-event], .ib-co-reason, .ib-co-suggestion')).toBeNull();
  // Open thread stays, and opens the worker's tab.
  await act(async () => openThread(worker.id).click());
  expect(shown.at(-1)).toEqual({ id: worker.id });
});

test.skipIf(!hasDom)('the first agent reply is tracked on sight, and uncovering a tab does not read new arrivals', async () => {
  const { useWorkerLook } = await import('./CoordinatorWorker');
  const looks: number[] = [];
  const writes: Promise<unknown>[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init: RequestInit) => {
    looks.push(JSON.parse(String(init.body)).through_seq);
    return Response.json({});
  }) as typeof fetch;
  const actions = { trackLook: (_id: string, write: Promise<unknown>) => { writes.push(write); }, refreshList: async () => {} };
  function Watch({ selected = true, active = true, reply = false }) {
    const messages = [{ author: { kind: 'user' }, seq: 1 }, ...(reply ? [{ author: { kind: 'agent' }, seq: 2 }] : [])];
    const thread = { messages } as import('@plannotator/core/inbox-types').InboxThread;
    const { through } = useWorkerLook(actions, 'msg_worker', thread, selected, active);
    return <span>{through ?? 'none'}</span>;
  }
  await render(<Watch />);
  expect(host!.textContent).toBe('0');
  await rerender(<Watch active={false} reply />);
  await rerender(<Watch reply />);
  expect(looks).toEqual([]);
  expect(host!.textContent).toBe('0');
  await rerender(<Watch selected={false} active={false} reply />);
  await rerender(<Watch reply />);
  await act(async () => { await Promise.all(writes); });
  expect(writes).toHaveLength(1);
  expect(looks).toEqual([2]);
  expect(host!.textContent).toBe('2');
});

test.skipIf(!hasDom)('each queued question opens its own card and the worker keeps one thread action across reads', async () => {
  const { WorkerHistory } = await import('./CoordinatorWorker');
  const worker = line('msg_wait', 'Sign release', { open: 3, prompt: 'Which build?', section: 'waiting' });
  const questions = ['sent', 'open', 'picked', 'open'].map((state, i) => ({
    message_id: 'msg_ask', key: 'q-' + i, prompt: 'Question ' + i, kind: 'single', state,
  }));
  const read = Promise.withResolvers<Response>();
  globalThis.fetch = Object.assign(() => read.promise, { preconnect: realFetch.preconnect });
  const opened: string[] = [];
  const decide = {
    watch: () => () => {},
    available: (_: string, id: string) => id !== 'msg_ask/q-1', // Waiting for the agent to re-ask.
    open: (thread: string, id: string) => { opened.push(thread, id); },
  };
  const threads: string[] = [];
  const open = ({ id }: { id: string }) => threads.push(id);
  await render(<WorkerHistory line={worker} visible open={open} decide={{ ...decide, available: () => false }} />);
  const thread = document.querySelector<HTMLButtonElement>('.ib-co-open-thread')!;
  thread.focus();
  await act(async () => read.resolve(Response.json({ cursor: 1, thread: {
    thread_id: worker.id, messages: [{ id: 'msg_ask', author: { kind: 'agent' }, questions }],
  } })));
  await settle();
  expectFocusOn(thread, 'open thread when history arrives');
  const prompts = document.querySelectorAll<HTMLButtonElement>('.ib-co-question');
  // The answered one ('sent') is not listed: only the three still open.
  expect([...prompts].map((p) => p.firstElementChild!.textContent)).toEqual(['Question 1', 'Question 2', 'Question 3']);
  prompts[0]!.focus();
  await rerender(<WorkerHistory line={worker} visible open={open} decide={decide} />);
  expectFocusOn(prompts[0]!, 'the same question when decisions arrive');
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-co-decide]');
  expect(buttons).toHaveLength(2);
  await act(async () => { for (const button of buttons) button.click(); });
  expect(opened).toEqual([worker.id, 'msg_ask/q-2', worker.id, 'msg_ask/q-3']);
  expect(document.querySelectorAll('.ib-co-open-thread')).toHaveLength(1);
  expect(buttons[0]!.nextElementSibling === thread).toBe(true);
  await act(async () => thread.click());
  expect(threads).toEqual([worker.id]);
  thread.focus();
  await rerender(<WorkerHistory line={worker} visible open={open} />);
  expectFocusOn(thread, 'open thread when Decision mode becomes unavailable');
  expect(document.querySelector('[data-co-decide]')).toBeNull();
  expect(document.querySelectorAll('.ib-co-question')).toHaveLength(3);
});
