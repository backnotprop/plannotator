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

test.skipIf(!hasDom)('local and linked step events update only the named worker, including an open peek at the same count', async () => {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  const { createStepsBus } = await import('../steps/useThreadSteps');
  const { dispatchInboxFrame } = await import('../eventFrames');
  const { rememberMachine, resetMachineRoutes, setSelfMachine } = await import('../inboxUrl');
  const here = 'ibx_01K0000000000000000000000S';
  const there = 'ibx_01K0000000000000000000000N';
  const stepsBus = createStepsBus();
  const host = { stepsBus } as import('../thread/slotHost').ThreadSlotHost;
  const c = coordinator();
  const reads: string[] = [];
  let next = 'Check pagination';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    // The panel's artifacts strip reads on its own (ArtifactStrip.tsx); these tests count the steps reads.
    if (String(input).includes('/artifacts?')) return Response.json({ artifacts: [] });
    reads.push(String(input));
    if (!String(input).endsWith('/steps')) return Response.json({ cursor: 1, thread: { thread_id: PAGE.id, messages: [] } });
    return Response.json({ on: true, steps: [{ ...STEPS[0], steps: [
      { step: 'Layout', status: 'done' }, { step: next, status: 'doing' }, { step: 'Removed', status: 'dropped' },
    ] }] });
  }) as typeof fetch;
  try {
    setSelfMachine(here, [{ id: here, self: true, name: 'Studio' }, { id: there, name: 'Laptop', marks: ['linked-reads'], state: 'online' }]);
    rememberMachine([LEDGER.id], there);
    await render(<CoordinatorTabs coordinator={c} thread={{ thread_id: c.thread_id, messages: [] } as unknown as import('@plannotator/core/inbox-types').InboxThread}
      host={host} phone={false} compact={false} visible lines={linesOf(LINES)} target={null} show={() => {}}
      onBack={() => {}} onCompact={() => {}} onWorkerFocus={() => {}} workerFocus={false} openOutside={() => {}} />);
    await act(async () => {
      stepsBus.emit('presence');
      stepsBus.emit('msg_elsewhere');
      stepsBus.emit(PAGE.id);
    });
    await settle();
    expect(rowButton(PAGE.id)!.textContent).toContain('1/2');
    expect(rowButton(LEDGER.id)!.textContent).toContain('4/5');
    expect(reads).toEqual(['/api/inbox/threads/msg_page/steps']);
    const record = { seq: 7, kind: 'steps', id: 'stp_1', thread_id: LEDGER.id };
    await act(async () => dispatchInboxFrame({ name: 'machine', id: null, data: JSON.stringify({ machine: there, seq: 7, live: true, record }) },
      { onRecord: () => {}, onStatus: () => {}, onSteps: stepsBus.emit }));
    await settle();
    expect(rowButton(LEDGER.id)!.textContent).toContain('1/2');
    expect(reads.slice(1)).toEqual([`/api/inbox/m/${there}/threads/msg_ledger/steps`]);
    await act(async () => rowButton(PAGE.id)!.click());
    await settle();
    expect(peek(PAGE.id)!.textContent).toContain(next);
    next = 'Verify the build';
    reads.length = 0;
    await act(async () => stepsBus.emit(PAGE.id));
    await settle();
    expect(peek(PAGE.id)!.textContent).toContain(next);
    expect(reads).toEqual(['/api/inbox/threads/msg_page/steps']);
  } finally {
    resetMachineRoutes();
  }
});

test.skipIf(!hasDom)('a crowded strip uses a unique project or the differing task while keeping full worker names', async () => {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  const a = line('msg_a', 'Check keyboard access for settings', {});
  const b = line('msg_b', 'Check keyboard access for reports', {});
  const remote = line('msg_c', 'Check keyboard access for settings', {});
  remote.machine = 'Studio';
  remote.row = { ...remote.row, project: { ...remote.row.project, id: 'prj_ferry', name: 'Ferry' } };
  const lines = linesOf([a, b, remote, QUIET]);
  const c = { ...coordinator(), managed: lines.lines.map(l => l.entry) };
  const chat = { thread_id: c.thread_id, messages: [] } as unknown as import('@plannotator/core/inbox-types').InboxThread;
  const dock = (id: string | null) => <CoordinatorTabs coordinator={c} thread={chat} phone={false} compact={false} visible lines={lines}
    target={id ? { id } : null} show={() => {}} onBack={() => {}} onCompact={() => {}} onWorkerFocus={() => {}} workerFocus={false} openOutside={() => {}} />;
  await render(dock(null));
  expect(rowButton(QUIET.id)!.querySelector('[data-name-detail]')).toBeNull();
  expect(rowButton(remote.id)!.querySelector('.ib-name-project')?.textContent).toContain('Ferry');
  expect(rowButton(remote.id)!.title).toContain(remote.row.thread_name!);
  expect(rowButton(b.id)!.querySelector('[data-name-detail]')?.textContent?.trim()).toBe('reports');
  const tab = (id: string) => document.querySelector(`.ib-co-tabs [role="tab"][data-key="${id}"]`)!;
  await rerender(dock(a.id));
  expect(tab(a.id).querySelector('[data-tab-detail]')).toBeNull();
  await rerender(dock(remote.id));
  expect(tab(remote.id).querySelector('[data-tab-detail]')?.textContent).toBe('Ferry');
  await rerender(dock(b.id));
  expect(tab(a.id).querySelector('[data-tab-detail]')?.textContent).toBe('settings');
  expect(tab(b.id).querySelector('[data-tab-detail]')?.textContent).toBe('reports');
  expect(tab(b.id).textContent).toContain(b.row.thread_name!);
  expect(document.querySelector(`[aria-label="Close ${b.row.thread_name}"]`)).not.toBeNull();
});

test.skipIf(!hasDom)('a hidden panel catches up once and a late reply cannot resurrect a cleared checklist', async () => {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  const { createStepsBus } = await import('../steps/useThreadSteps');
  const stepsBus = createStepsBus();
  const host = { stepsBus } as import('../thread/slotHost').ThreadSlotHost;
  const c = coordinator();
  const dock = (visible: boolean) => <CoordinatorTabs coordinator={c} thread={{ thread_id: c.thread_id, messages: [] } as unknown as import('@plannotator/core/inbox-types').InboxThread}
    host={host} phone compact visible={visible} lines={linesOf(LINES)} target={null} show={() => {}}
    onBack={() => {}} onCompact={() => {}} onWorkerFocus={() => {}} workerFocus={false} openOutside={() => {}} />;
  const replies: ((answer: Response) => void)[] = [];
  globalThis.fetch = Object.assign((input: RequestInfo | URL) => (String(input).includes('/artifacts?') ? Promise.resolve(Response.json({ artifacts: [] })) : new Promise<Response>((resolve) => replies.push(resolve))), { preconnect: realFetch.preconnect });
  await render(dock(false));
  await act(async () => {
    stepsBus.emit('*');
    stepsBus.emit(PAGE.id);
    stepsBus.emit(PAGE.id);
  });
  expect(replies).toHaveLength(0);
  await rerender(dock(true));
  expect(replies).toHaveLength(1);
  await act(async () => stepsBus.emit(PAGE.id));
  expect(replies).toHaveLength(2);
  await act(async () => replies[1]!(Response.json({ on: true, steps: [] })));
  await act(async () => replies[0]!(Response.json({ on: true, steps: STEPS })));
  await settle();
  expect(rowButton(PAGE.id)!.querySelector('.ib-co-steps')!.textContent).toBe('');
});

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
  // Only the checklist and open questions (the person's pick, 2026-12-14): no list of what happened.
  expect(p.querySelector('[data-co-event], .ib-co-pk-evs')).toBeNull();
  expect(p.textContent).not.toContain('Told it to cover the last page');
  expect(p.textContent).not.toContain('Started it');
  // Closing and nothing else: no more reads.
  await act(async () => rowButton('msg_page')!.click());
  await settle();
  expect(reads.steps()).toHaveLength(1);
});

test.skipIf(!hasDom)('rows without open steps show plain counts, and a finished one opens on Open thread alone', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const done = line('msg_done', 'Flaky checkout test', { steps: { done: 4, total: 4, doing: null, at: iso(MIN) } }, { added_at: 'never' });
  const merged = line('msg_merged', 'Webhook retry backoff', { steps: { done: 5, total: 5, doing: null, at: iso(MIN) }, pulls: [{ key: 'gh:o/r#398', label: '#398', state: 'merged', added_at: null, read_at: iso(30 * MIN), checks: 'passing', review: null }] }, { added_at: 'never' });
  await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([QUIET, done, merged])} onOpen={() => {}} />);
  expect(rowButton('msg_quiet')!.querySelector('.ib-co-steps')!.textContent).toBe('');
  expect(rowButton('msg_done')!.querySelector('.ib-co-steps')!.textContent).toBe('4/4');
  // Every step done and a merged PR: no steps part and no "PR merged" line, only Open thread.
  globalThis.fetch = (async (_input: RequestInfo | URL) => Response.json({ on: true, steps: [{ ...STEPS[0]!, steps: STEPS[0]!.steps.map((s) => ({ ...s, status: 'done' })) }] })) as typeof fetch;
  await act(async () => rowButton('msg_merged')!.click());
  await settle();
  const p = peek('msg_merged')!;
  expect(p.querySelector('.ib-co-pk-steps')).toBeNull();
  expect(p.querySelector('[data-co-event]')).toBeNull();
  expect(p.textContent).not.toContain('merged');
  expect(openThread('msg_merged')).not.toBeNull();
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

test.skipIf(!hasDom)('the row\'s arrow opens the thread without opening the row\'s details', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const opened: string[] = [];
  await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([QUIET])} onOpen={(t) => opened.push(t)} />);
  await act(async () => li(QUIET.id).querySelector<HTMLButtonElement>('button[title="Open thread"]')!.click());
  expect(opened).toEqual([QUIET.id]);
  expect(peek(QUIET.id)).toBeNull();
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

test.skipIf(!hasDom)('a row\'s drop-down shows only its open question, never answered ones or a proposed next step, and reuses one tab for the question and the full thread', async () => {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  const { useState } = await import('react');
  const done = line('msg_done', 'Completed worker', { steps: { done: 4, total: 4, doing: null, at: iso(MIN) } },
    { status_line: { text: 'Proposed next step: Compare tablet sizes', at: iso(MIN) } });
  const c = { ...coordinator(), managed: [done.entry, PAGE.entry] };
  const chat = { thread_id: c.thread_id, messages: [] } as unknown as import('@plannotator/core/inbox-types').InboxThread;
  const reads: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/artifacts?')) return Response.json({ artifacts: [] });
    reads.push(path);
    if (path.includes('/steps')) return Response.json({ on: true, steps: [] });
    const questions = [
      { message_id: 'msg_q', key: 'q-one', prompt: 'Which layout?', kind: 'single', state: 'sent', answer: { selected: ['Desktop'] } },
      { message_id: 'msg_q', key: 'q-two', prompt: 'Which size?', kind: 'single', state: 'superseded' },
      { message_id: 'msg_q', key: 'q-three', prompt: 'Ship it on Friday?', kind: 'single', state: 'open' },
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
  expect(li(done.id).querySelector('.ib-co-suggestion')).toBeNull();
  expect(li(done.id).querySelector('[data-co-group="needs_you"]')).toBeNull();
  await act(async () => rowButton(done.id)!.click());
  await settle();
  // Open: the one question still waiting on the person, and nothing answered, replaced or proposed.
  const p = peek(done.id)!;
  expect(p.querySelector('.ib-co-suggestion')).toBeNull();
  expect(p.textContent).not.toContain('Compare tablet sizes');
  const asked = [...p.querySelectorAll<HTMLButtonElement>('.ib-co-question')];
  expect(asked.map((q) => q.firstElementChild!.textContent)).toEqual(['Ship it on Friday?']);
  expect(p.textContent).not.toContain('Which layout?');
  expect(p.textContent).not.toContain('Desktop');
  expect(p.textContent).not.toContain('Which size?');
  expect(p.textContent).not.toContain('No questions yet');
  expect(reads.some((r) => r.includes('/seen') || r.includes(PAGE.id))).toBe(false);
  await act(async () => asked[0]!.click());
  expect(selected.at(-1)).toEqual({ id: done.id, messageId: 'msg_q', questionKey: 'q-three' });
  const list = document.querySelector<HTMLButtonElement>('.ib-co-tabs [role="tab"][data-key="threads"]')!;
  await act(async () => list.click());
  expect(rowButton(done.id)?.getAttribute('aria-expanded')).toBe('true');
  await act(async () => openThread(done.id).click());
  expect(document.querySelectorAll('.ib-co-tabs [role="tab"]:not([data-key="threads"]):not([data-key="context"])')).toHaveLength(1);
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Completed worker"]')!.click());
  expect(list.getAttribute('aria-selected')).toBe('true');
  expect(document.querySelectorAll('.ib-co-tabs [role="tab"]:not([data-key="threads"]):not([data-key="context"])')).toHaveLength(0);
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
  // The answered one ('sent') is not drawn: only the three still waiting on the person.
  const prompts = document.querySelectorAll<HTMLButtonElement>('.ib-co-question');
  expect([...prompts].map((q) => q.firstElementChild!.textContent)).toEqual(['Question 1', 'Question 2', 'Question 3']);
  prompts[1]!.focus();
  await rerender(<WorkerHistory line={worker} visible open={open} decide={decide} />);
  expectFocusOn(prompts[1]!, 'the same question when decisions arrive');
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

test.skipIf(!hasDom)("a waiting action item's words in the opened row open Decide on it; a question's own words do too, and neither does without Decision mode", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const { WorkerHistory } = await import('./CoordinatorWorker');
  const worker = line('msg_act', 'Second account', { open: 2, actions: 1, prompt: 'Sign in with the spare account', section: 'waiting' });
  const records = [
    { message_id: 'msg_ask', key: 'a-1', prompt: 'Sign in with the spare account', kind: 'action', state: 'open' },
    { message_id: 'msg_ask', key: 'q-1', prompt: 'Which account?', kind: 'single', state: 'open' },
  ];
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/steps')
    ? Response.json({ on: true, steps: [] })
    : Response.json({ cursor: 1, thread: { thread_id: worker.id, messages: [{ id: 'msg_ask', author: { kind: 'agent' }, questions: records }] } })) as typeof fetch;
  const decided: [string, string | undefined, boolean][] = [];
  const opened: unknown[] = [];
  const decide = {
    watch: () => () => {},
    available: () => true,
    open: (thread: string, id?: string, opener?: HTMLElement) => { decided.push([thread, id, opener?.isConnected === true]); },
  };
  const draw = (on: boolean) => <CoordinatorList coordinator={coordinator()} onOpen={() => {}}
    lines={{ ...linesOf([worker]), groups: [{ group: 'needs_you', lines: [worker] }] }}
    history={(l) => <WorkerHistory line={l} visible open={(t) => opened.push(t)} decide={on ? decide : undefined} />} />;
  await render(draw(true));
  await act(async () => rowButton(worker.id)!.click());
  await settle();
  const words = peek(worker.id)!.querySelector<HTMLButtonElement>('button.ib-co-reason')!;
  expect(words.textContent).toBe('Sign in with the spare account');
  await act(async () => words.click());
  await act(async () => peek(worker.id)!.querySelector<HTMLButtonElement>('.ib-co-question')!.click());
  expect(decided).toEqual([[worker.id, 'msg_ask/a-1', true], [worker.id, 'msg_ask/q-1', true]]);
  expect(opened).toEqual([]);
  // The row itself only opens and closes.
  expect(rowButton(worker.id)!.getAttribute('aria-expanded')).toBe('true');
  await rerender(draw(false));
  expect(peek(worker.id)!.querySelector('button.ib-co-reason')).toBeNull();
  expect(peek(worker.id)!.querySelector('div.ib-co-reason')!.textContent).toBe('Sign in with the spare account');
  await act(async () => peek(worker.id)!.querySelector<HTMLButtonElement>('.ib-co-question')!.click());
  expect(opened).toEqual([{ id: worker.id, messageId: 'msg_ask', questionKey: 'q-1' }]);
});

test.skipIf(!hasDom)('Done reads as Working and In review: no chevron before it, folded at first, a press on the heading opens and closes it', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const done = line('msg_done', 'Flaky checkout test', { steps: { done: 4, total: 4, doing: null, at: iso(MIN) } });
  const lines: CoordinatorLines = { lines: [PAGE, done], byId: new Map([[PAGE.id, PAGE], [done.id, done]]), groups: [{ group: 'working', lines: [PAGE] }, { group: 'done', lines: [done] }] };
  await render(<CoordinatorList coordinator={coordinator()} lines={lines} onOpen={() => {}} />);
  const working = document.querySelector('[data-co-group-of="working"] .ib-co-gh')!;
  const heading = document.querySelector('[data-co-group-of="done"] .ib-co-gh')!;
  const fold = heading.querySelector<HTMLButtonElement>('.ib-co-fold')!;
  // The same heading as Working's: its words first, then the count; the only mark is the chevron after the count.
  expect(working.textContent).toBe('Working 1');
  expect(fold.textContent).toBe('Done 1');
  expect(fold.firstChild!.nodeType).toBe(Node.TEXT_NODE);
  expect(fold.querySelectorAll('svg')).toHaveLength(1);
  expect(fold.lastElementChild!.classList.contains('ib-co-fold-ic')).toBe(true);
  expect(fold.lastElementChild!.getAttribute('aria-hidden')).toBe('true');
  // Folded at first; a press opens it and another closes it.
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  expect(rowButton(done.id)).toBeNull();
  await act(async () => fold.click());
  expect(fold.getAttribute('aria-expanded')).toBe('true');
  expect(rowButton(done.id)).not.toBeNull();
  await act(async () => fold.click());
  expect(rowButton(done.id)).toBeNull();
});

// Where a worker runs (the person, 2026-12-14): nothing for this computer, a linked computer's name, boat's badge on the
// agent's icon. What this catches: a row that says nothing of a linked computer, or marks this computer's own.
test.skipIf(!hasDom)('each row says where its agent runs: nothing here, a linked computer by name, boat by its badge alone, a cloud agent as Cloud', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const mini: CoordinatorLine = { ...LEDGER, machine: "Romulus's Mac mini" };
  const boat: CoordinatorLine = { ...QUIET, thread: { ...QUIET.thread, agent: { ...QUIET.thread.agent!, cloud: 'boat' } }, machine: "Romulus's Mac mini" };
  const routine: CoordinatorLine = { ...BARE, thread: { ...BARE.thread, agent: { ...BARE.thread.agent!, cloud: 'cloud' } }, machine: "Romulus's Mac mini" };
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf([PAGE, mini, boat, routine])} onOpen={() => {}} />);
  const places = [...host!.querySelectorAll<HTMLElement>('[data-co-row]')].map((r) => [
    r.dataset.coRow, r.querySelector('[data-agent-place]')?.textContent ?? null, r.querySelector('.ib-place [role="img"]')?.getAttribute('aria-label') ?? null,
  ]);
  expect(places).toEqual([['msg_page', null, null], ['msg_ledger', "on Romulus's Mac mini", null], ['msg_quiet', null, 'On boat'], ['msg_bare', 'in the Cloud', null]]);
  // Said to a screen reader, never drawn: the row shows icons and no word for a place.
  for (const place of host!.querySelectorAll('[data-agent-place]')) expect(place.className).toBe('ib-sr');
});

// The app and what it runs in are never drawn as words (the person's picture of the row): the tooltip and the row's name have them.
test.skipIf(!hasDom)("a row's tooltip and its screen reader name say the app and what it runs in; Oh My Pi draws its own icon", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const rex: CoordinatorLine = { ...LEDGER, machine: "Romulus's Mac mini", thread: { ...LEDGER.thread, agent: { ...LEDGER.thread.agent!, host: 'claude-code', runsIn: 'Rex · Release / checks' } } };
  const omp: CoordinatorLine = { ...QUIET, thread: { ...QUIET.thread, agent: { ...QUIET.thread.agent!, host: 'pi', app: 'oh-my-pi', runsIn: 'Herdr' } } };
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf([rex, omp])} onOpen={() => {}} />);
  const agent = (id: string) => rowButton(id)!.querySelector('.ib-co-agent')!;
  expect(agent(rex.id).querySelector('.ib-sr')!.textContent).toBe('Claude Code in Rex, Release, checks');
  expect(rowButton(rex.id)!.title).toContain("Claude Code in Rex · Release / checks · Romulus's Mac mini");
  expect(agent(omp.id).querySelector('.ib-sr')!.textContent).toBe('Oh My Pi in Herdr');
  expect(rowButton(omp.id)!.title).toContain('Oh My Pi');
  expect(agent(omp.id).querySelector('[data-mark="oh-my-pi"]')).not.toBeNull();
});

// The Conductor app runs on a computer: its badge never hides which one, and a screen reader hears Conductor once.
test.skipIf(!hasDom)("an agent in Conductor has Conductor's badge on its icon, and a linked computer keeps its name", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const agent = { host: 'claude-code', runsIn: 'Conductor', inConductor: true as const };
  const here: CoordinatorLine = { ...LEDGER, machine: null, thread: { ...LEDGER.thread, agent: { ...LEDGER.thread.agent!, ...agent } } };
  const far: CoordinatorLine = { ...QUIET, machine: "Romulus's Mac mini", thread: { ...QUIET.thread, agent: { ...QUIET.thread.agent!, ...agent } } };
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf([here, far])} onOpen={() => {}} />);
  const said = [here, far].map(({ id }) => [
    rowButton(id)!.querySelector('[data-agent-place]')?.textContent ?? null, rowButton(id)!.querySelector('.ib-place [role="img"]')?.getAttribute('aria-label') ?? null, rowButton(id)!.querySelector('.ib-co-agent .ib-sr')!.textContent,
  ]);
  expect(said).toEqual([[null, 'In Conductor', 'Claude Code'], ["on Romulus's Mac mini", 'In Conductor', 'Claude Code']]);
  expect(rowButton(far.id)!.title).toContain("Claude Code in Conductor · Romulus's Mac mini");
});

test.skipIf(!hasDom)('a Conductor cloud location takes precedence over the app and replaces the computer name', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const line: CoordinatorLine = { ...LEDGER, machine: 'Studio', thread: { ...LEDGER.thread, agent: { ...LEDGER.thread.agent!, inConductor: true, cloud: 'conductor' } } };
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf([line])} onOpen={() => {}} />);
  const button = rowButton(line.id)!;
  expect([...button.querySelectorAll('.ib-place-mark')].map((badge) => badge.getAttribute('aria-label'))).toEqual(['On Conductor']);
  expect(button.querySelector('[data-agent-place]')).toBeNull();
  expect(button.title).toContain('On Conductor');
});

test.skipIf(!hasDom)('a launched worker on a linked computer keeps the same name and tooltip with its boat icon', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const here = { ...LEDGER, machine: 'Studio' };
  const away: CoordinatorLine = { ...here, id: 'msg_away', thread: { ...here.thread, agent: { ...here.thread.agent!, cloud: 'boat', boatLaunch: true } } };
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf([here, away])} onOpen={() => {}} />);
  const [plain, boat] = host!.querySelectorAll<HTMLElement>('[data-co-row]');
  expect(boat!.textContent).toBe(plain!.textContent);
  expect(boat!.title).toBe(plain!.title);
  expect(boat!.querySelectorAll('[aria-label="On boat"]')).toHaveLength(1);
});

test.skipIf(!hasDom)('a long dock reserves its place on the first frame and keeps steps received before the rows mount', async () => {
  const { CoordinatorTabs } = await import('./CoordinatorTabs');
  const { createStepsBus } = await import('../steps/useThreadSteps');
  const stepsBus = createStepsBus();
  const lines = linesOf([LEDGER, ...Array.from({ length: 1000 }, (_, i) => line('msg_' + i, 'Worker ' + i, {}))]);
  const c = { ...coordinator(), managed: lines.lines.map(l => l.entry) };
  const reads = watch();
  const frames: FrameRequestCallback[] = [];
  const request = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  const paint = () => act(async () => { for (const callback of frames.splice(0)) callback(performance.now()); });
  try {
    await render(<CoordinatorTabs coordinator={c} thread={{ thread_id: c.thread_id, messages: [] } as unknown as import('@plannotator/core/inbox-types').InboxThread}
      host={{ stepsBus } as import('../thread/slotHost').ThreadSlotHost} phone={false} compact={false} visible lines={lines} target={null} show={() => {}}
      onBack={() => {}} onCompact={() => {}} onWorkerFocus={() => {}} workerFocus={false} openOutside={() => {}} />);
    const dock = document.querySelector('.ib-co-dock');
    expect(dock).not.toBeNull();
    expect(rowButton(LEDGER.id)).toBeNull();
    await act(async () => stepsBus.emit(LEDGER.id));
    await paint();
    await settle();
    expect(document.querySelector('.ib-co-dock')).toBe(dock);
    expect(rowButton(LEDGER.id)?.textContent).toContain('2/4');
    expect(reads.steps()).toEqual(['/api/inbox/threads/msg_ledger/steps']);
  } finally {
    globalThis.requestAnimationFrame = request;
  }
});

test.skipIf(!hasDom)('only the open worker spells out its run location, with cloud taking precedence over the original computer', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const workers = [
    { runsIn: 'the background' }, { runsIn: 'Rex' }, { runsIn: 'Conductor' }, { cloud: 'boat' as const }, {}, {},
  ].map((place, i) => ({
    ...line('worker' + i, 'Worker ' + i, { agent: { ...PAGE.thread.agent!, ...place } }),
    machine: [2, 3, 4].includes(i) ? 'Studio' : null,
  }));
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(workers)} onOpen={() => {}} />);
  const where = () => host!.querySelector('.ib-co-runs')?.textContent;
  expect(where()).toBeUndefined();
  for (const [i, worker] of workers.entries()) {
    await act(async () => rowButton(worker.id)!.click());
    expect(where()).toBe(['In the background on this computer', 'In Rex', 'In Conductor on Studio', 'On boat', 'On Studio', undefined][i]);
  }
});

test.skipIf(!hasDom)("pointing at a row's agent icon opens its card, never the row's browser title; keyboard focus on the row opens it too", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const { setInboxAgents } = await import('../agentsList');
  const { hover, openAgentCards, settle } = await import('../testing/tooltip');
  const worker = { ...LEDGER, row: { ...LEDGER.row, author: { kind: 'agent', host: 'claude-code', session: 'ses_w', name: 'Claude Code' } } as InboxListRow, thread: { ...LEDGER.thread, agent: { ...LEDGER.thread.agent!, host: 'claude-code', name: 'Claude Code' } } };
  setInboxAgents([{ agents: [{ id: worker.thread.agent.key, session: 'ses_w', host: 'claude-code', project: { id: 'prj_harbor', name: 'harbor' }, state: 'working', waiting: 0, live: true, started_at: iso(30 * MIN), last_seen_at: iso(MIN), model: 'claude-opus-5-5', effort: 'high', runs_in: { in: 'rex' } }], total: 1, ended_today: 0 }]);
  try {
    await render(<CoordinatorList coordinator={coordinator()} lines={linesOf([worker])} onOpen={() => {}} />);
    const icon = () => rowButton(worker.id)!.querySelector<HTMLElement>('.ib-co-agent')!;
    expect(icon().getAttribute('title')).toBe('');
    hover(icon());
    await settle(0);
    hover(icon());
    await settle(400);
    expect(openAgentCards()).toEqual(['Claude Code, Working']);
    const rows = Object.fromEntries([...document.querySelectorAll('[data-agent-card-row]')].map((r) => [r.getAttribute('data-agent-card-row'), r.querySelector('dd')!.textContent]));
    expect([rows.Model, rows.Thinking, rows.Runs]).toEqual(['Opus 5.5', 'High', 'In Rex on this computer']);
    act(() => root!.unmount());
    document.body.innerHTML = '';
    await render(<CoordinatorList coordinator={coordinator()} lines={linesOf([worker])} onOpen={() => {}} />);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
      rowButton(worker.id)!.focus();
    });
    await settle(50);
    expect(openAgentCards()).toEqual(['Claude Code, Working']);
  } finally {
    setInboxAgents(null);
  }
});
