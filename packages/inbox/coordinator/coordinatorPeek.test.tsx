/**
 * A Threads row's peek (CoordinatorList.tsx, CoordinatorPeek.tsx), rendered on its own with a stand-in fetch. What this
 * catches: the count not opening and closing the peek (or not saying so to a screen reader), two peeks open at once,
 * Escape not closing it (or dropping focus), a done step drawn as still to do, the events out of order or without their
 * times, a button on a row with nothing to show, the hairline left over when one part is empty, and the steps read for
 * every row (or before a peek opens) instead of once when it opens; also a control with no thread in its name, a control
 * for a row with nothing but its start line, a merge drawn with a time, a steps read left open after the peek closes (or
 * never given up), a bare fill with nothing in it, focus dropped to the page when the count goes, and the row's hover
 * link lost when the pointer moves onto its count.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxStepsWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import { coordinatorPlaceOf } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { whenTime } from '../format';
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

const count = (id: string) => document.querySelector<HTMLButtonElement>(`[data-co-count="${id}"]`);
const peek = (id: string) => document.querySelector(`[data-co-peek="${id}"]`);
const li = (id: string) => document.querySelector(`[data-co-row="${id}"]`)!.closest('li')!;
const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

test.skipIf(!hasDom)('the count opens and closes the peek, one row at a time; Escape inside closes it and focus goes back to the count', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={() => {}} />);
  const toggle = count('msg_page')!;
  // Its name says which thread it opens (the visible label stays the count).
  expect(toggle.getAttribute('aria-label')).toBe('Show steps and recent activity for Pagination for the list endpoint');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.textContent).toBe('2/4');
  // Closed: no fill and no peek.
  expect(li('msg_page').hasAttribute('data-co-open')).toBe(false);
  expect(peek('msg_page')).toBeNull();

  await act(async () => toggle.click());
  await settle();
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(li('msg_page').hasAttribute('data-co-open')).toBe(true);
  expect(toggle.getAttribute('aria-controls')).toBe(peek('msg_page')!.id);

  // Opening another closes the first.
  await act(async () => count('msg_ledger')!.click());
  await settle();
  expect(peek('msg_page')).toBeNull();
  expect(peek('msg_ledger')).not.toBeNull();
  expect(document.querySelectorAll('[data-co-open]').length).toBe(1);

  // The count again closes it.
  await act(async () => count('msg_ledger')!.click());
  expect(peek('msg_ledger')).toBeNull();
  expect(document.querySelectorAll('[data-co-open]').length).toBe(0);

  // Escape from inside closes it; focus lands on the count.
  await act(async () => toggle.click());
  await settle();
  const inside = peek('msg_page')!.querySelector('li')!;
  await act(async () => inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(peek('msg_page')).toBeNull();
  expectFocusOn(toggle, 'the count, after Escape');

  // The row's own press still opens the thread, and does not open the peek.
  const opened: string[] = [];
  act(() => root!.unmount());
  root = null;
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={(t) => opened.push(t)} />);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-row="msg_page"]')!.click());
  expect(opened).toEqual(['msg_page']);
  expect(peek('msg_page')).toBeNull();
});

test.skipIf(!hasDom)('the peek: only the steps still to do, with a note after its words; then the two newest events, oldest first, each with its time; the steps read once, only on open', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const reads = watch();
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={() => {}} />);
  await settle();
  // No peek open: no row's steps are read.
  expect(reads.steps()).toEqual([]);

  await act(async () => count('msg_page')!.click());
  await settle();
  expect(reads.steps()).toHaveLength(1);
  expect(reads.steps()[0]).toContain('msg_page');
  const p = peek('msg_page')!;
  const steps = [...p.querySelectorAll('[data-co-step]')].map((s) => [s.getAttribute('data-co-step'), s.querySelector('.ib-co-pk-t')!.textContent, s.querySelector('.ib-co-pk-n')?.textContent ?? null]);
  expect(steps).toEqual([
    ['doing', 'Cover the edge pages', '7 of 12 written'],
    ['todo', 'Update the API reference', null],
  ]);
  // The row's status line is not repeated, nor the agent's last message; the two newest of the rest, in time order.
  const events = [...p.querySelectorAll('[data-co-event]')].map((e) => [e.querySelector('[data-co-who]')!.getAttribute('data-co-who'), e.querySelector('.ib-co-pk-t')!.textContent, e.querySelector('time')!.textContent]);
  expect(events).toEqual([
    ['coordinator', 'Started it', whenTime(iso(90 * MIN))],
    ['coordinator', 'Told it to cover the last page', whenTime(iso(40 * MIN))],
  ]);
  // Both parts are there: the hairline sits between them (the events list follows the steps list).
  expect(p.querySelector('.ib-co-pk-steps + .ib-co-pk-evs')).not.toBeNull();
  // Closing and nothing else: no more reads.
  await act(async () => count('msg_page')!.click());
  await settle();
  expect(reads.steps()).toHaveLength(1);
});

test.skipIf(!hasDom)('nothing to show: no button, the count stays plain text; no steps left: no steps part and so no hairline', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const done = line('msg_done', 'Flaky checkout test', { steps: { done: 4, total: 4, doing: null, at: iso(MIN) } }, { added_at: 'never' });
  const merged = line('msg_merged', 'Webhook retry backoff', { steps: { done: 5, total: 5, doing: null, at: iso(MIN) }, pulls: [{ key: 'gh:o/r#398', label: '#398', state: 'merged', added_at: null, read_at: iso(30 * MIN), checks: 'passing', review: null }] }, { added_at: 'never' });
  await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([QUIET, done, merged])} onOpen={() => {}} />);
  // No steps and no events: no control, nothing in the count's place. Every step done and no events: the count is plain text.
  expect(count('msg_quiet')).toBeNull();
  expect(document.querySelector('[data-co-row="msg_quiet"] .ib-co-steps')!.textContent).toBe('');
  expect(count('msg_done')).toBeNull();
  expect(document.querySelector('[data-co-row="msg_done"] .ib-co-steps')!.textContent).toBe('4/4');
  // Every step done, one event: the peek has its events and no steps part, so no hairline.
  globalThis.fetch = (async (_input: RequestInfo | URL) => Response.json({ on: true, steps: [{ ...STEPS[0]!, steps: STEPS[0]!.steps.map((s) => ({ ...s, status: 'done' })) }] })) as typeof fetch;
  await act(async () => count('msg_merged')!.click());
  await settle();
  const p = peek('msg_merged')!;
  expect(p.querySelector('.ib-co-pk-steps')).toBeNull();
  expect([...p.querySelectorAll('[data-co-event] .ib-co-pk-t')].map((e) => e.textContent)).toEqual(['PR #398 merged']);
  expect(p.querySelector('[data-co-who]')!.getAttribute('data-co-who')).toBe('pr');
  // A merge has no time: the only one known is when the Inbox saw it.
  expect(p.querySelector('[data-co-event] time')).toBeNull();
});

test.skipIf(!hasDom)('a row whose only event is its start line, with no step to do, has no control', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const started = line('msg_started', 'Rebuild the search index', { steps: { done: 3, total: 3, doing: null, at: iso(MIN) } });
  const fresh = line('msg_fresh', 'Fern API retries', {});
  await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [{ kind: 'started', thread_id: 'msg_fresh', text: 'Started it with Codex on Studio', at: iso(9 * MIN) }] }} lines={linesOf([started, fresh])} onOpen={() => {}} />);
  expect(count('msg_started')).toBeNull();
  expect(count('msg_fresh')).toBeNull();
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
    // Steps to do and no event: while the read is out, the peek draws nothing (no bare fill).
    await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([BARE])} onOpen={() => {}} />);
    await act(async () => count('msg_bare')!.click());
    await settle();
    expect(signals).toHaveLength(1);
    expect(peek('msg_bare')!.hasAttribute('hidden')).toBe(true);
    // Closed: the read ends.
    await act(async () => count('msg_bare')!.click());
    expect(signals[0]!.aborted).toBe(true);
    // Reopened and the list goes: that read ends too.
    await act(async () => count('msg_bare')!.click());
    await settle();
    expect(signals).toHaveLength(2);
    act(() => root!.unmount());
    root = null;
    expect(signals[1]!.aborted).toBe(true);
    // A stalled read (a linked computer asleep) is given up at the PR reads' time; the person can retry without reopening the row.
    await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([BARE])} onOpen={() => {}} />);
    await act(async () => count('msg_bare')!.click());
    await settle();
    expect(signals).toHaveLength(3);
    expect(timers.length).toBeGreaterThan(0);
    await act(async () => timers.at(-1)!());
    await settle();
    expect(signals[2]!.aborted).toBe(true);
    expect(count('msg_bare')!.getAttribute('aria-expanded')).toBe('true');
    await act(async () => peek('msg_bare')!.querySelector('button')!.click());
    await settle();
    expect(signals).toHaveLength(4);
    expect(signals[3]!.aborted).toBe(false);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test.skipIf(!hasDom)('no empty strip: a read with no step to do, and no event, closes the peek', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  globalThis.fetch = (async (_input: RequestInfo | URL) => Response.json({ on: true, steps: [{ ...STEPS[0]!, steps: STEPS[0]!.steps.map((s) => ({ ...s, status: 'done' })) }] })) as typeof fetch;
  await render(<CoordinatorList coordinator={{ ...coordinator(), activity: [] }} lines={linesOf([BARE])} onOpen={() => {}} />);
  await act(async () => count('msg_bare')!.click());
  await settle();
  expect(peek('msg_bare')).toBeNull();
  expect(li('msg_bare').hasAttribute('data-co-open')).toBe(false);
});

test.skipIf(!hasDom)('the count going away while it has focus moves focus to the row, not the page', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  const c = { ...coordinator(), activity: [] };
  await render(<CoordinatorList coordinator={c} lines={linesOf([LEDGER])} onOpen={() => {}} />);
  await act(async () => count('msg_ledger')!.focus());
  expectFocusOn(count('msg_ledger')!, 'the count');
  // Its last step done: nothing to open, so no count button.
  const allDone = { ...LEDGER, place: { ...LEDGER.place, steps: { done: 5, total: 5 } } } as CoordinatorLine;
  await rerender(<CoordinatorList coordinator={c} lines={linesOf([allDone])} onOpen={() => {}} />);
  expect(count('msg_ledger')).toBeNull();
  expectFocusOn(document.querySelector<HTMLElement>('[data-co-row="msg_ledger"]')!, 'the row, after its count went');
});

test.skipIf(!hasDom)("pointing at the count keeps the row's hover link (the count sits over the row, not inside it)", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  watch();
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={() => {}} />);
  const row = document.querySelector<HTMLElement>('[data-co-row="msg_page"]')!;
  const toggle = count('msg_page')!;
  await act(async () => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })));
  expect(row.hasAttribute('data-co-hover')).toBe(true);
  await act(async () => row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: toggle })));
  await act(async () => toggle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: row })));
  expect(row.hasAttribute('data-co-hover')).toBe(true);
  // Leaving the row's place altogether drops it.
  await act(async () => toggle.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })));
  expect(row.hasAttribute('data-co-hover')).toBe(false);
});

test.skipIf(!hasDom)('a completed worker keeps its answer under the chevron. The question opens one reusable tab without losing the disclosure', async () => {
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
    const questions = [{ message_id: 'msg_q', key: 'q-one', prompt: 'Which layout?', kind: 'single', state: 'sent', answer: { selected: ['Desktop'] } }];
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
  await act(async () => count(done.id)!.click());
  await settle();
  expect(li(done.id).querySelector('.ib-co-suggestion')?.textContent).toContain('Compare tablet sizes');
  const answer = peek(done.id)!.querySelector<HTMLButtonElement>('.ib-co-question')!;
  expect(answer.textContent).toContain('Desktop');
  expect(reads.some((r) => r.includes('/seen') || r.includes(PAGE.id))).toBe(false);
  await act(async () => answer.click());
  expect(selected.at(-1)).toEqual({ id: done.id, messageId: 'msg_q', questionKey: 'q-one' });
  const list = document.querySelector<HTMLButtonElement>('.ib-co-tabs > .ib-co-tab')!;
  await act(async () => list.click());
  expect(count(done.id)?.getAttribute('aria-expanded')).toBe('true');
  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-row="msg_done"]')!.click());
  expect(document.querySelectorAll('.ib-co-tabstrip .ib-co-tab')).toHaveLength(1);
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close Completed worker"]')!.click());
  expect(list.getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelectorAll('.ib-co-tabstrip .ib-co-tab')).toHaveLength(0);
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

test.skipIf(!hasDom)('only a waiting worker question in the decision queue opens that exact card', async () => {
  const { WorkerHistory } = await import('./CoordinatorWorker');
  const worker = line('msg_wait', 'Sign release', { open: 2, prompt: 'Which build?', section: 'waiting' });
  const questions = ['sent', 'open', 'picked'].map((state, i) => ({
    message_id: 'msg_ask', key: 'q-' + i, prompt: 'Question ' + i, kind: 'single', state,
  }));
  globalThis.fetch = (async () => Response.json({ cursor: 1, thread: {
    thread_id: worker.id, messages: [{ id: 'msg_ask', author: { kind: 'agent' }, questions }],
  } })) as unknown as typeof fetch;
  const opened: string[] = [];
  const decide = {
    watch: () => () => {},
    available: (_: string, id: string) => id !== 'msg_ask/q-1', // Waiting for the agent to re-ask.
    open: (thread: string, id: string) => { opened.push(thread, id); },
  };
  await render(<WorkerHistory line={worker} visible open={() => {}} decide={decide} />);
  await settle();
  expect(document.querySelectorAll('.ib-co-question')).toHaveLength(3);
  const buttons = document.querySelectorAll<HTMLButtonElement>('[data-co-decide]');
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0]!.click());
  expect(opened).toEqual([worker.id, 'msg_ask/q-2']);
  await rerender(<WorkerHistory line={worker} visible open={() => {}} />);
  expect(document.querySelector('[data-co-decide]')).toBeNull();
  expect(document.querySelectorAll('.ib-co-question')).toHaveLength(3);
});
