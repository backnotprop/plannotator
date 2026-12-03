/**
 * A Threads row's peek (CoordinatorList.tsx, CoordinatorPeek.tsx), rendered on its own with a stand-in fetch. What this
 * catches: the count not opening and closing the peek (or not saying so to a screen reader), two peeks open at once,
 * Escape not closing it (or dropping focus), a done step drawn as still to do, the events out of order or without their
 * times, a button on a row with nothing to show, the hairline left over when one part is empty, and the steps read for
 * every row (or before a peek opens) instead of once when it opens.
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

async function render(node: ReactNode) {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
}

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
  expect(toggle.getAttribute('aria-label')).toBe('Show steps and recent activity');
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
  // The row's status line is not repeated; the two newest of the rest, in time order.
  const events = [...p.querySelectorAll('[data-co-event]')].map((e) => [e.querySelector('[data-co-who]')!.getAttribute('data-co-who'), e.querySelector('.ib-co-pk-t')!.textContent, e.querySelector('time')!.textContent]);
  expect(events).toEqual([
    ['coordinator', 'Told it to cover the last page', whenTime(iso(40 * MIN))],
    ['agent', 'Last message', whenTime(iso(20 * MIN))],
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
});
