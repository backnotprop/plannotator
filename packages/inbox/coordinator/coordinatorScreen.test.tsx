/**
 * The coordinator screen's pieces (packages/inbox/coordinator/), rendered on their own, no server: the record is set as
 * a read would leave it and the window's writes answered by a stand-in fetch. What this catches: the list's groups out
 * of order or miscounted, a quiet second line on a thread that neither needs the person nor is stuck, the hover link
 * not stepping both sides, the page's instructions not editable in place (or focus lost on the way), and the
 * coordinator's point not scrolling and filling a fresh row (or moving a stale one).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator, InboxCoordinatorThread } from '../../shared/inbox/coordinator-types';
import { panelGroups } from './useCoordinatorLines';
import { coordinatorPlaceOf, type CoordinatorGroupIn } from '../../shared/inbox/coordinator-groups';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { ASK_DETAILS_READ_KEYS } from '../../shared/inbox/coordinator-asks';
import { expectFocusOn } from '../../../tests/helpers/focus';
import { hover, openTooltips, settle, tooltipOf, unhover } from '../testing/tooltip';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { CoordinatorArtifacts } from './CoordinatorArtifacts';

const hasDom = typeof document !== 'undefined';
const NOW = Date.now();
const iso = (ago: number) => new Date(NOW - ago).toISOString();
const MIN = 60_000;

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

let provide: (node: ReactNode) => ReactNode = (node) => node;
async function render(node: ReactNode) {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const client = new QueryClient();
  provide = (inner) => <QueryClientProvider client={client}>{inner}</QueryClientProvider>;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(provide(node)));
}
const rerender = (node: ReactNode) => act(async () => root!.render(provide(node)));

function line(id: string, name: string, over: Partial<GridThreadIn>, entry: Partial<InboxCoordinatorThread> = {}, stuck?: CoordinatorGroupIn['stuck']): CoordinatorLine {
  const thread: GridThreadIn = {
    id, name, machine: null, agent: { key: `a_${id}`, name: 'Claude Code', host: 'claude-code' }, agentState: 'working', agentHere: true, agentEndedAt: null,
    terminal: null, running: false, created_at: iso(60 * MIN), last_agent_at: iso(2 * MIN), section: 'quiet', waiting_since: null, prompt: null,
    open: 0, actions: 0, sent: null, session_ended: false, pulls: [], rowPull: null, steps: null, seen: null, nudge: null, hidden: false, ...over,
  };
  const row = { thread_id: id, thread_name: name, subject: name, last_at: iso(MIN), project: { id: 'prj_fern', name: 'fern-api' }, project_id: 'prj_fern', questions: { open: 0 } } as unknown as InboxListRow;
  return { id, row, thread, machine: null, place: coordinatorPlaceOf(thread, NOW, { stuck }), entry: { thread_id: id, how: 'started', from_message_id: 'msg_say', added_at: iso(60 * MIN), ...entry } };
}

const LINES = [
  line('msg_retry', 'Retry policy for the API client', { open: 1, prompt: 'Retry on 429, or return the error?' }, { status_line: { text: 'waiting on you 2 h', at: iso(MIN) } }),
  line('msg_ledger', 'Ledger rounding bug', { pulls: [{ key: 'gh:o/r#9', label: '#9', state: 'open', added_at: iso(30 * MIN), read_at: null, checks: 'failing', review: null }] }, { status_line: { text: 'tests red since 08:50', at: iso(MIN) } }, { why: 'Failed' }),
  line('msg_export', 'Export times out', { running: true, steps: { done: 2, total: 6, doing: null, at: iso(MIN) } }),
  line('msg_flaky', 'Flaky checkout test', { agentState: 'ended', pulls: [{ key: 'gh:o/r#3', label: '#3', state: 'merged', added_at: iso(50 * MIN), read_at: iso(10 * MIN), checks: 'passing', review: null }] }),
  line('msg_page', 'Pagination', { agentState: 'idle', last_agent_at: iso(30 * MIN) }),
];
const linesOf = (lines: CoordinatorLine[]): CoordinatorLines => {
  return { lines, byId: new Map(lines.map((l) => [l.id, l])), groups: panelGroups(lines) };
};

const coordinator = (over: Partial<InboxCoordinator> = {}): InboxCoordinator => ({
  id: 'coo_01KBZ0000000000000000000AB', thread_id: 'msg_chat', name: 'Coordinator', created_at: iso(3 * 24 * 60 * MIN),
  managed: LINES.map((l) => l.entry), ...over,
});

/** The coordinator's writes, answered as the route answers: the coordinator after the change. An earlier test's window
 *  traffic (a run line's steps watch) can land here, and is not a coordinator write. */
function answerWrites(after: (body: Record<string, unknown>, path: string) => InboxCoordinator) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (init?.method === 'POST' && path.startsWith('/api/inbox/coordinators/')) sent.push({ path, body });
    return Response.json({ serverSession: 's', ok: true, coordinator: after(body, path) });
  }) as typeof fetch;
  return sent;
}

test.skipIf(!hasDom)('Asks follows worker groups and keeps completed links and separate requests for one source', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const jumped: string[] = [];
  const worker = line('msg_worker', 'Worker', {});
  const askedAt = new Map([['msg_01KBZ0000000000000000000A1', iso(60 * MIN)], ['msg_01KC00000000000000000000A2', iso(5 * MIN)]]);
  const show = (asks?: InboxCoordinator['asks']) => <CoordinatorList coordinator={coordinator({ managed: [worker.entry], asks })}
    lines={linesOf([worker])} onOpen={() => { throw new Error('opened a worker'); }} onJumpToAsk={(id) => jumped.push(id)} askedAt={askedAt} />;
  await render(show());
  expect(document.querySelector('[aria-label="Goals & asks"]')).toBeNull();
  const asks: InboxCoordinator['asks'] = [
    { key: 'test', name: 'Test', state: 'in-progress', message_id: 'msg_01KBZ0000000000000000000A1' },
    { key: 'hold', name: 'Hold', state: 'open', message_id: 'msg_01KBZ0000000000000000000A1' },
    { key: 'verify', name: 'Verify', state: 'complete', message_id: 'msg_01KC00000000000000000000A2' },
  ];
  await rerender(show(asks));
  const panel = document.querySelector('[aria-label="Goals & asks"]')!;
  expect(panel.previousElementSibling?.hasAttribute('data-co-group-of')).toBe(true);
  const rows = () => [...panel.querySelectorAll<HTMLButtonElement>('button[data-co-ask]')];
  // The person's order: not started, then in progress, shipped under them though its message is newer.
  expect(rows().map((r) => r.dataset.coAsk)).toEqual(['hold', 'test', 'verify']);
  // Each reads as a worker row (the person, 2026-12-14): its name on one line, the full name on hover, and no state word
  // on screen (the icon says it; a screen reader still hears it).
  expect(rows().map((r) => r.querySelector('.ib-co-askrow-name')!.textContent)).toEqual(['Hold', 'Test', 'Verify']);
  expect(rows().map((r) => [...r.children].filter((c) => !c.classList.contains('ib-sr')).map((c) => c.textContent).join(''))).toEqual(['Hold', 'Test', 'Verify']);
  expect(rows().map((r) => r.querySelector('.ib-sr')!.textContent)).toEqual([', Not started', ', In progress', ', Shipped']);
  expect(panel.querySelector('.ib-co-ask-status, [data-co-ask] .ib-ic')).toBeNull();
  // Its heading is Working's: a fold button with no chevron before it, open at first, folding on a press.
  const fold = panel.querySelector<HTMLButtonElement>('.ib-co-gh > .ib-co-fold')!;
  expect(fold.textContent).toBe('Goals & asks 1/3 done');
  expect(fold.firstChild!.nodeType).toBe(Node.TEXT_NODE);
  expect(fold.getAttribute('aria-expanded')).toBe('true');
  await act(async () => fold.click());
  expect(rows()).toHaveLength(0);
  await act(async () => fold.click());
  expect(rows()).toHaveLength(3);
  for (const row of rows()) await act(async () => row.click());
  expect(jumped).toEqual(['msg_01KBZ0000000000000000000A1', 'msg_01KBZ0000000000000000000A1', 'msg_01KC00000000000000000000A2']);
  await rerender(show(asks.map((a) => a.key === 'test' ? { ...a, state: 'complete' } : a)));
  // One that finishes moves down to its place among the done ones, newest first there too; one that starts stays put.
  expect(rows().map((r) => r.dataset.coAsk)).toEqual(['hold', 'verify', 'test']);
  await rerender(show(asks.map((a) => a.key === 'hold' ? { ...a, state: 'in-progress' } : a)));
  expect(rows().map((r) => r.dataset.coAsk)).toEqual(['test', 'hold', 'verify']);
});

test.skipIf(!hasDom)('a goal says Stuck only when every known worker is stuck', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const stale = line('msg_stale', 'No response', { agentState: 'idle', created_at: iso(300 * MIN), last_agent_at: iso(250 * MIN) }, {}, { why: null });
  // A linked computer on an older version may omit the worker's pull requests.
  const linked = { ...LINES[1]!, machine: 'Studio', machineId: 'ibx_studio', thread: { ...LINES[1]!.thread } };
  Reflect.deleteProperty(linked.thread, 'pulls');
  const live = LINES[2]!;
  const c = coordinator({ managed: [stale.entry, linked.entry, live.entry], asks: [
    { key: 'blocked', name: 'Both blocked', state: 'open', message_id: 'msg_a', threads: [stale.id, linked.id] },
    { key: 'partial', name: 'One moving', state: 'in-progress', message_id: 'msg_b', threads: [stale.id, live.id] },
    { key: 'unknown', name: 'Not loaded', state: 'open', message_id: 'msg_c', threads: [stale.id, 'msg_missing'] },
    { key: 'empty', name: 'Chat only', state: 'open', message_id: 'msg_d' },
    { key: 'done', name: 'Already done', state: 'complete', message_id: 'msg_e', threads: [stale.id] },
  ] });
  const show = (other: CoordinatorLine) => <CoordinatorList coordinator={c} lines={linesOf([stale, other, live])} onOpen={() => {}} onJumpToAsk={() => {}} />;
  await render(show(linked));
  const stuck = () => [...host!.querySelectorAll<HTMLElement>('[data-co-ask]:has(.ib-co-ask-stuck)')].map(row => row.dataset.coAsk);
  expect(stuck()).toEqual(['blocked']);
  // One in Quiet counts nowhere, so it no longer makes its goal stuck.
  await rerender(show({ ...linked, entry: { ...linked.entry, quiet_at: iso(MIN) } }));
  expect(stuck()).toEqual([]);
  await rerender(show(linked));
  expect(stuck()).toEqual(['blocked']);
  // Recovery on the other computer clears it without a change to the coordinator record.
  await rerender(show(line(linked.id, 'Fixed', { running: true })));
  expect(stuck()).toEqual([]);
});

test.skipIf(!hasDom)('an ask names its workers, and pointing at or focusing an ask or a worker changes no other row', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const one = line('msg_one', 'Reply box', {}), two = line('msg_two', 'Threads panel', {}), idle = line('msg_idle', 'Audit', {});
  const merged = LINES[3]!;
  const asks: InboxCoordinator['asks'] = [
    { key: 'box', name: 'Reply box on the phone', state: 'in-progress', message_id: 'msg_01KC00000000000000000000A3', threads: ['msg_one'] },
    { key: 'both', name: 'Add account works', state: 'in-progress', message_id: 'msg_01KC00000000000000000000A2', threads: ['msg_one', 'msg_two'] },
    { key: 'icon', name: 'Change the icon', state: 'complete', message_id: 'msg_01KC00000000000000000000A1' },
    { key: 'flaky', name: 'Fix the flaky test', state: 'complete', message_id: 'msg_01KC00000000000000000000A0', threads: [merged.id] },
  ];
  await render(<CoordinatorList coordinator={coordinator({ managed: [one.entry, two.entry, idle.entry, merged.entry], asks })}
    lines={linesOf([one, two, idle, merged])} onOpen={() => {}} onJumpToAsk={() => {}} />);
  const side = document.querySelector<HTMLElement>('[data-coordinator-list]')!;
  const row = (id: string) => side.querySelector<HTMLButtonElement>(`[data-co-row="${id}"]`)!;
  const ask = (key: string) => side.querySelector<HTMLButtonElement>(`[data-co-ask="${key}"]`)!;
  /** The panel itself and every row but this one, as drawn; a goal's own tip may still be closing. */
  const others = (el: HTMLElement) => [side.cloneNode(false) as HTMLElement, ...side.querySelectorAll<HTMLElement>('[data-co-row], [data-co-ask]')].filter((one) => one !== el).map((one) => one.outerHTML.replace(' data-popup-open=""', ''));
  expect(await tooltipOf(ask('both'))).toContain('Add account works · Reply box, Threads panel');
  unhover(ask('both'));
  expect(ask('icon').querySelector('.ib-co-agent .ib-mk, .ib-co-agent svg')).toBeNull();
  // The person, 2026-12-15: "the whole hover interaction needs to go"; nothing stays lit once the mouse is gone.
  for (const el of [row('msg_one'), row('msg_idle'), ask('both'), ask('icon'), ask('flaky')]) {
    const before = others(el);
    await act(async () => el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(others(el)).toEqual(before);
    await act(async () => el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })));
    await act(async () => el.focus());
    expect(others(el)).toEqual(before);
    await act(async () => el.blur());
  }
});

test.skipIf(!hasDom)("an ask's details show on hover and to a screen reader: read once, again when they change, and a read that failed again at the next look", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const reads: string[] = [];
  let details: Record<string, { text: string; at: string }> | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    reads.push(String(input));
    return details ? Response.json({ serverSession: 's', details }) : Response.json({ error: 'That computer cannot be reached now.', code: 'machine_offline' }, { status: 503 });
  }) as typeof fetch;
  const ID = 'coo_01KBZ0000000000000000000DT';
  const show = (at?: string) => <CoordinatorList coordinator={coordinator({ id: ID, managed: [], asks: [
    { key: 'mac', name: 'Clean Mac install', state: 'open', message_id: 'msg_01KC00000000000000000000A2', ...(at ? { details_at: at } : {}) },
    // None, or an older linked computer that does not say: its name alone, and nothing is asked.
    { key: 'old', name: 'Older ask', state: 'open', message_id: 'msg_01KC00000000000000000000A1' },
  ] })} lines={linesOf([])} onOpen={() => {}} onJumpToAsk={() => {}} />;
  const ask = (key: string) => document.querySelector<HTMLButtonElement>(`[data-co-ask="${key}"]`)!;
  const heard = (key: string) => document.getElementById(ask(key).getAttribute('aria-describedby') ?? '-')?.textContent ?? null;
  await render(show(iso(5 * MIN)));
  // Its whole name shows on the row, so there is nothing to add.
  hover(ask('old'));
  await settle(400);
  expect(openTooltips()).toHaveLength(0);
  unhover(ask('old'));
  await settle(200);
  expect(reads).toEqual([]);

  expect(await tooltipOf(ask('mac'))).toBe('Clean Mac install');
  expect(heard('mac')).toBeNull();
  unhover(ask('mac'));
  await settle(200);
  details = { mac: { text: 'Wants: a clean Mac.\nLeft: the dialog.', at: iso(5 * MIN) } };
  hover(ask('mac'));
  await settle();
  expect(openTooltips()).toEqual(['Clean Mac installWants: a clean Mac.\nLeft: the dialog.']);
  expect(heard('mac')).toBe('Wants: a clean Mac.\nLeft: the dialog.');
  expect(reads).toEqual(Array(2).fill(`/api/inbox/coordinators/${ID}/asks?keys=mac`));
  // The row itself says only what it said: no words of the details, no mark.
  expect(ask('mac').textContent).toBe('Clean Mac install, Not started');

  unhover(ask('mac'));
  await act(async () => ask('mac').focus());
  expect(reads).toHaveLength(2);
  details = { mac: { text: 'Left: nothing.', at: iso(MIN) } };
  await rerender(show(iso(MIN)));
  await act(async () => ask('old').focus());
  await act(async () => ask('mac').focus());
  await settle(50);
  expect([reads.length, heard('mac')]).toEqual([3, 'Left: nothing.']);
  // Cleared: none, at once.
  await rerender(show());
  expect(heard('mac')).toBeNull();
});

test.skipIf(!hasDom)("asks' details are read ahead for the rows near view, together, and a text that changed while its read was out is read again", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const realObserver = globalThis.IntersectionObserver;
  const observers: { root: Element | Document | null; near: (rows: Element[]) => void; rows: Set<Element> }[] = [];
  globalThis.IntersectionObserver = class {
    rows = new Set<Element>();
    constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void, options?: IntersectionObserverInit) {
      observers.push({ root: options?.root ?? null, rows: this.rows, near: (rows) => callback(rows.map((target) => ({ target, isIntersecting: true }))) });
    }
    observe(el: Element) { this.rows.add(el); }
    unobserve(el: Element) { this.rows.delete(el); }
    disconnect() { this.rows.clear(); }
  } as unknown as typeof IntersectionObserver;
  try {
    const reads: { keys: string[]; answer: (at: string) => void }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const keys = new URL(String(input), 'http://x').searchParams.get('keys')!.split(',');
      return new Promise<Response>((done) => reads.push({ keys, answer: (at) => done(Response.json({ serverSession: 's', details: Object.fromEntries(keys.map((key) => [key, { text: `${key} at ${at}`, at }])) })) }));
    }) as typeof fetch;
    const asks = Array.from({ length: 60 }, (_, i) => ({ key: `a${i}`, name: `Ask ${i}`, state: 'open' as const, message_id: 'msg_01KC00000000000000000000A2', ...(i < 55 ? { details_at: 'T1' } : {}) }));
    const show = (list = asks) => <CoordinatorList coordinator={coordinator({ id: 'coo_01KBZ0000000000000000000NR', managed: [], asks: list })} lines={linesOf([])} onOpen={() => {}} onJumpToAsk={() => {}} />;
    await render(show());
    const ask = (key: string) => document.querySelector<HTMLButtonElement>(`[data-co-ask="${key}"]`)!;
    const heard = (key: string) => document.getElementById(ask(key).getAttribute('aria-describedby') ?? '-')?.textContent ?? null;
    // One observer, on the panel that scrolls, and only the asks that have details.
    expect(observers.map((o) => [o.root === document.querySelector('.ib-co-scroll'), o.rows.size])).toEqual([[true, 55]]);
    expect(reads).toEqual([]);
    await act(async () => observers[0]!.near([...observers[0]!.rows]));
    await settle(20);
    expect(reads.map((r) => r.keys.length)).toEqual([50, 5]);
    expect(Math.max(...reads.map((r) => r.keys.length))).toBeLessThanOrEqual(ASK_DETAILS_READ_KEYS);
    // a0 changes while its read is out: the older answer never stands for the newer text.
    await rerender(show(asks.map((a) => (a.key === 'a0' ? { ...a, details_at: 'T2' } : a))));
    await act(async () => observers[0]!.near([ask('a0')]));
    await settle(20);
    expect(reads[2]!.keys).toEqual(['a0']);
    await act(async () => { reads[2]!.answer('T2'); reads[0]!.answer('T1'); reads[1]!.answer('T1'); });
    await settle(20);
    expect([heard('a0'), heard('a1'), heard('a54'), heard('a55')]).toEqual(['a0 at T2', 'a1 at T1', 'a54 at T1', null]);
    // Read once: near view again asks for nothing.
    await act(async () => observers[0]!.near([ask('a0'), ask('a1')]));
    await settle(20);
    expect(reads).toHaveLength(3);
  } finally {
    globalThis.IntersectionObserver = realObserver;
  }
});

test.skipIf(!hasDom)('the list: groups in order with counts; reasons in the accessible name and open details; project and time in the tooltip', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  await render(<CoordinatorList coordinator={coordinator()} lines={linesOf(LINES)} onOpen={() => {}} />);
  const groups = [...document.querySelectorAll('[data-co-group-of]')].map((g) => [g.getAttribute('data-co-group-of'), g.querySelector('.ib-co-gh')!.textContent]);
  expect(groups).toEqual([['needs_you', 'Needs you 1'], ['stuck', 'Stuck 1'], ['working', 'Working 2'], ['done', 'Done 1']]);
  const row = (id: string) => document.querySelector(`[data-co-row="${id}"]`)!;
  expect(row('msg_retry').querySelector(':scope > .ib-sr')?.textContent).toBe('Retry on 429, or return the error?');
  expect(row('msg_ledger').querySelector(':scope > .ib-sr')?.textContent).toBe('Failed');
  expect(row('msg_export').querySelector(':scope > .ib-sr')).toBeNull();
  expect(document.querySelector('.ib-co-reason')).toBeNull();
  await act(async () => (row('msg_ledger') as HTMLButtonElement).click());
  expect(document.querySelector('.ib-co-reason')?.textContent).toBe('Failed');
  expect(row('msg_ledger').textContent).toContain('Failed');
  expect(row('msg_export').querySelector('.ib-co-steps')?.textContent).toBe('2/6');
  expect(row('msg_retry').querySelector('.ib-co-status')?.textContent).toBe('waiting on you 2 h');
  // Needs you wears the Inbox's animated question bubble; working its live ring.
  expect(row('msg_retry').querySelector('[data-co-mark="question"] .ib-rxm')).not.toBeNull();
  expect(row('msg_export').querySelector('[data-co-mark="working"] .ib-co-ring')).not.toBeNull();
  expect(row('msg_retry').getAttribute('title')).toStartWith('fern-api · ');
  expect(document.querySelector('[data-coordinator-list] h2')?.textContent).toBe('Threads');
});

test.skipIf(!hasDom)('a thread whose agent is at rest but still waits on background work it started: what and how long in its details; a needs-you reason wins', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const waiting_on = { what: 'Run the boat tests', since: iso(8 * MIN + 5_000), more: 0 };
  const waiting = line('msg_wait', 'Boat tests', { agentState: 'idle' });
  waiting.row = { ...waiting.row, waiting_on };
  const asks = line('msg_ask', 'Retry policy', { open: 1, prompt: 'Retry on 429?' });
  asks.row = { ...asks.row, waiting_on };
  await render(<CoordinatorList coordinator={coordinator({ managed: [waiting.entry, asks.entry] })} lines={linesOf([waiting, asks])} onOpen={() => {}} />);
  const row = (id: string) => document.querySelector(`[data-co-row="${id}"]`)!;
  expect(row('msg_wait').querySelector('[data-co-waiting]')?.textContent).toBe('Waiting on Run the boat tests · 8 min');
  expect(row('msg_ask').querySelector(':scope > .ib-sr')?.textContent).toBe('Retry on 429?');
  expect(row('msg_ask').querySelector('[data-co-waiting]')).toBeNull();
  await act(async () => (row('msg_wait') as HTMLButtonElement).click());
  expect(document.querySelector('.ib-co-reason')?.textContent).toContain('Run the boat tests');
});

test.skipIf(!hasDom)('the list holding no thread says what will show there; one thread held, and the line goes', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const empty = () => document.querySelector('[data-coordinator-list] [data-co-empty]');
  await render(<CoordinatorList coordinator={coordinator({ managed: [] })} lines={linesOf([])} onOpen={() => {}} />);
  expect(empty()?.textContent).toBe('Threads this coordinator starts or takes on show here.');
  // A thread let go of is not held: the line stays.
  const released = { ...LINES[0]!.entry, released_at: iso(MIN) };
  await rerender(<CoordinatorList coordinator={coordinator({ managed: [released] })} lines={linesOf([])} onOpen={() => {}} />);
  expect(empty()).not.toBeNull();
  // Held, even while the list's read of it has not come (no line drawn yet): no empty words.
  const adopted = line('msg_adopt', 'Docs build', {}, { how: 'adopted', from_message_id: null });
  await rerender(<CoordinatorList coordinator={coordinator({ managed: [adopted.entry] })} lines={linesOf([])} onOpen={() => {}} />);
  expect(empty()).toBeNull();
  await rerender(<CoordinatorList coordinator={coordinator({ managed: [adopted.entry] })} lines={linesOf([adopted])} onOpen={() => {}} />);
  expect(empty()).toBeNull();
  expect(document.querySelector('[data-co-row="msg_adopt"]')).not.toBeNull();
});

test.skipIf(!hasDom)('a thread\'s line in the chat and its row in the list: pointing at or focusing one leaves the other as it is', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const { CoordinatorUnder } = await import('./CoordinatorChat');
  const pane = document.createElement('section');
  pane.className = 'ib-pane';
  pane.setAttribute('data-thread-id', 'msg_chat');
  pane.innerHTML = '<article data-message-article="msg_say"></article>';
  document.body.appendChild(pane);
  const c = coordinator();
  const lines = linesOf(LINES);
  await render(
    <>
      <CoordinatorUnder coordinator={c} lines={lines} messageIds={new Set(['msg_say'])} onOpen={() => {}} />
      <CoordinatorList coordinator={c} lines={lines} onOpen={() => {}} />
    </>,
  );
  const listRowSteps = () => document.querySelector('[data-co-row="msg_export"] .ib-co-steps')?.textContent;
  expect(listRowSteps()).toBe('2/6');
  const chatLine = pane.querySelector<HTMLElement>('[data-co-line="msg_ledger"]')!;
  const listRow = document.querySelector<HTMLElement>('[data-co-row="msg_ledger"]')!;
  expect(chatLine).not.toBeNull();
  // The linked row already carries the count. Leave space for the name and state in chat.
  expect(pane.querySelector('[data-co-line="msg_export"]')?.textContent).not.toContain(listRowSteps()!);
  // Neither side changes the other, under the pointer or under keyboard focus.
  for (const [from, to] of [[chatLine, listRow], [listRow, chatLine]] as const) {
    const before = to.outerHTML;
    await act(async () => from.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(to.outerHTML).toBe(before);
    await act(async () => from.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })));
    await act(async () => from.focus());
    expect(to.outerHTML).toBe(before);
    await act(async () => from.blur());
  }
});

test.skipIf(!hasDom)('the page: Edit opens the instructions in place with focus there; Save sends them and focus comes back to Edit; Cancel keeps the old words', async () => {
  const { CoordinatorPage } = await import('./CoordinatorPage');
  const { setCoordinatorsForTest, useCoordinators } = await import('./coordinatorStore');
  const before = coordinator({ instructions: { text: 'Propose before you start anything in ledger.', at: iso(MIN) } });
  setCoordinatorsForTest(true, [before]);
  const sent = answerWrites((body) => ({ ...before, instructions: { text: String(body.instructions), at: iso(0) } }));
  function Live() {
    const live = useCoordinators().live[0];
    return live ? <CoordinatorPage coordinator={live} name="Coordinator" agent="claude-code" lines={linesOf(LINES)} onOpen={() => {}} /> : null;
  }
  await render(<Live />);
  expect(document.querySelector('.ib-co-instr')?.textContent).toBe('Propose before you start anything in ledger.');
  const edit = () => document.querySelector<HTMLButtonElement>('[data-co-edit]')!;
  await act(async () => edit().click());
  const area = document.querySelector<HTMLTextAreaElement>('textarea.ib-co-area')!;
  expectFocusOn(area, 'the instructions being edited');
  expect(area.value).toBe('Propose before you start anything in ledger.');
  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-cancel]')!.click());
  expect(document.querySelector('textarea')).toBeNull();
  expect(sent).toEqual([]);
  expectFocusOn(edit(), 'Edit, after Cancel');

  await act(async () => edit().click());
  const typed = document.querySelector<HTMLTextAreaElement>('textarea.ib-co-area')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(typed, 'At most two threads at a time.');
    typed.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLButtonElement>('[data-co-save]')!.click());
  expect(sent).toEqual([{ path: '/api/inbox/coordinators/coo_01KBZ0000000000000000000AB/instructions', body: expect.objectContaining({ instructions: 'At most two threads at a time.' }) }]);
  expect(document.querySelector('.ib-co-instr')?.textContent).toBe('At most two threads at a time.');
  expectFocusOn(edit(), 'Edit, after Save');
});

test.skipIf(!hasDom)('the page: How it runs picks the agent, workers, starting preference and projects; no limit on open threads', async () => {
  const { CoordinatorPage } = await import('./CoordinatorPage');
  await render(<CoordinatorPage coordinator={coordinator({ settings: { starts_with: 'codex', looks_after: 'all', opens: [] } })} name="Coordinator" agent="claude-code" lines={linesOf(LINES)} onOpen={() => {}} />);
  const runs = document.querySelector('[aria-labelledby="ib-co-runs-h"]')!;
  const picks = [...runs.querySelectorAll('.ib-co-pick')].map((p) => p.getAttribute('aria-label')!.split(':')[0]);
  expect(picks).toEqual(['Agent', 'Worker agents', 'Starts new threads with', 'Looks after']);
});

test.skipIf(!hasDom)('the coordinator points at a thread: a fresh point scrolls its row into view and fills it briefly; a stale one does nothing', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const scrolled: string[] = [];
  const realScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.getAttribute('data-co-row') ?? '?');
  };
  try {
    const stale = coordinator({ pointed: { thread_id: 'msg_flaky', at: iso(60_000) } });
    await render(<CoordinatorList coordinator={stale} lines={linesOf(LINES)} onOpen={() => {}} />);
    expect(scrolled).toEqual([]);
    expect(document.querySelector('[data-co-point]')).toBeNull();

    const fresh = coordinator({ pointed: { thread_id: 'msg_flaky', at: new Date(Date.now() - 2_000).toISOString() } });
    await rerender(<CoordinatorList coordinator={fresh} lines={linesOf(LINES)} onOpen={() => {}} />);
    expect(scrolled).toEqual(['msg_flaky']);
    expect(document.querySelector('[data-co-row="msg_flaky"]')?.getAttribute('data-co-point')).toMatch(/^[ab]$/);
    expect(document.querySelectorAll('[data-co-point]').length).toBe(1);
    // Then it returns to normal.
    await act(async () => new Promise((done) => setTimeout(done, 1_700)));
    expect(document.querySelector('[data-co-point]')).toBeNull();
  } finally {
    HTMLElement.prototype.scrollIntoView = realScroll;
  }
});

test("the list's steps: while a coordinator screen shows, the list reads ask for Grid's fields (where steps come), and stop once no screen shows", async () => {
  const { gridAskedByCoordinator } = await import('../grid/gridOn');
  const { listGridAsked } = await import('../listAsked');
  expect(listGridAsked()).toBe(false);
  gridAskedByCoordinator(true);
  expect(listGridAsked()).toBe(true);
  // A remount overlaps its unmount: the ask holds until the last screen goes.
  gridAskedByCoordinator(true);
  gridAskedByCoordinator(false);
  expect(listGridAsked()).toBe(true);
  gridAskedByCoordinator(false);
  expect(listGridAsked()).toBe(false);
});

for (const phone of [false, true]) {
  test.skipIf(!hasDom)(`Goals open beside chat and can reveal a folded original message from ${phone ? 'the phone Threads screen' : 'Artifacts'}`, async () => {
    const { withCoordinator } = await import('./CoordinatorScreen');
    const { CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } = await import('./coordinatorLazy');
    await Promise.all([CoordinatorHeadPart.preload(), CoordinatorNoticePart.preload(), CoordinatorSidePart.preload()]);
    const { ThreadPane } = await import('../components/Thread');
    const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
    const { useState } = await import('react');
    const c = coordinator({ managed: [], asks: [{ key: 'mac', name: 'Clean install', state: 'open', message_id: 'msg_2' }] });
    const thread = {
      thread_id: c.thread_id, subject: 'Release checks', thread_name: null, resolved_at: null,
      project: { id: 'prj_1', key: 'release', name: 'Release', root: '/release', created_at: iso(MIN) },
      messages: Array.from({ length: 8 }, (_, i) => ({
        id: i ? 'msg_' + i : c.thread_id, thread_id: c.thread_id, project_id: 'prj_1', seq: i + 1,
        reply_to: i ? c.thread_id : null, subject: null, idempotency_key: null, resolved_at: null,
        body: i === 2 ? 'Try a clean install on a Mac.' : 'Message ' + i,
        author: i % 2 ? { kind: 'agent', host: 'codex', session: 'ses_a', name: null } : { kind: 'person' },
        created_at: iso((10 - i) * MIN), person_seen_seq: 8,
      })),
    } as import('@plannotator/core/inbox-types').InboxThread;
    globalThis.fetch = Object.assign(async () => Response.json({ files: [], questions: [] }), { preconnect: realFetch.preconnect });
    const frame = () => act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
    function Chat() {
      const [artifacts, setArtifacts] = useState(!phone);
      return withCoordinator({ thread, phone, open: () => {} },
        <ThreadPane thread={thread} sent={null} phone={phone} artifacts={artifacts} onArtifacts={setArtifacts}
          onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
    }
    try {
      setCoordinatorsForTest(true, [c]);
      // The window warms the coordinator's Artifacts view once it settles (lazyParts.tsx `pressPart`).
      await CoordinatorArtifacts.part.preload();
      await render(<div className="pn-inbox"><Chat /></div>);
      if (phone) await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-phone-toggle]')!.click());
      else {
        expect(host!.querySelector('[data-co-artifacts]')).not.toBeNull();
        // A computer's header has no Threads button. One toggle puts the panel away and brings it back, as the sidebar's
        // does (the person, 2026-12-20); the panel's content leaves once the close settles.
        expect(host!.querySelector('.ib-co-show')).toBeNull();
        const content = () => host!.querySelector<HTMLElement>('.ib-co-dockin')!;
        const toggle = () => host!.querySelector<HTMLButtonElement>('[data-co-panel-toggle]')!;
        expect(host!.querySelectorAll('[data-co-panel-toggle]')).toHaveLength(1);
        expect(content().hidden).toBe(false);
        await act(async () => toggle().click());
        expect(toggle().getAttribute('aria-label')).toBe('Show panel');
        // The sidebar's spring runs on the clock (half a second), not on a count of frames.
        for (let i = 0; i < 60 && !content().hidden; i++) await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
        expect(content().hidden).toBe(true);
        expect(host!.querySelectorAll('[data-co-panel-toggle]')).toHaveLength(1);
        await act(async () => toggle().click());
        expect(toggle().getAttribute('aria-label')).toBe('Hide panel');
        for (let i = 0; i < 4 && content().hidden; i++) await frame();
        expect(content().hidden).toBe(false);
      }
      const fold = host!.querySelector<HTMLButtonElement>('.ib-co-asks .ib-co-fold')!;
      await act(async () => fold.click());
      expect(host!.querySelector('[data-co-ask="mac"]')).toBeNull();
      // The bar above the threads has no Goals (the person, 2026-12-15); the list folds by its own heading. On a computer it
      // ends with Hide panel (the person, 2026-12-18); Full screen waits for a thread to show.
      expect(host!.querySelector('.ib-co-tabs [data-co-jump-asks], .ib-co-tabs [data-co-wide-toggle]')).toBeNull();
      expect(!!host!.querySelector('[data-co-panel-toggle]')).toBe(!phone);
      await act(async () => fold.click());
      const original = () => host!.querySelector<HTMLElement>('[data-message-id="msg_2"]');
      expect(original()).toBeNull();
      await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-ask="mac"]')!.click());
      const goal = host!.querySelector<HTMLElement>('[data-goal="mac"]')!;
      expect(goal.textContent).toContain('Try a clean install');
      expect(original()).toBeNull();
      await act(async () => goal.querySelector<HTMLButtonElement>('[data-goal-source]')!.click());
      for (let i = 0; i < 12 && !original()?.closest('.ib-q-target'); i++) await frame();
      expect(host!.querySelector('[data-artifacts-view]')).toBeNull();
      if (phone) expect(host!.querySelector('.ib-co-dock')!.hasAttribute('hidden')).toBe(true);
      expect(original()?.textContent).toContain('Try a clean install');
      expectFocusOn(original()!.closest<HTMLElement>('[data-message-article]')!, 'the message the person originally wrote');
    } finally {
      await act(async () => resetCoordinatorsForTest());
    }
  });
}

test.skipIf(!hasDom)('a quiet worker resurfaces above both folds for a question, and an archived worker opens from Done', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const opened: string[] = [];
  globalThis.fetch = Object.assign(async () => Response.json({ on: true, steps: [] }), { preconnect: realFetch.preconnect });
  const waiting = line('msg_wait', 'Build number', {}, { quiet_at: iso(2 * MIN) });
  const archived = line('msg_last', 'Windows upgrade', {});
  archived.place = { ...archived.place, group: 'done', mark: 'archived' };
  const list = (target: CoordinatorLine) => <CoordinatorList coordinator={coordinator({ managed: [target.entry, archived.entry] })}
    lines={linesOf([target, archived])} onOpen={(id) => opened.push(id)} />;
  await render(list(waiting));
  const header = (group: string) => host!.querySelector<HTMLButtonElement>(`[data-co-group-of="${group}"] button`)!;
  expect(header('quiet').getAttribute('aria-expanded')).toBe('false');
  expect(header('done').getAttribute('aria-expanded')).toBe('false');
  expect(host!.querySelector('[data-co-row]')).toBeNull();
  await act(async () => header('done').click());
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-row="msg_last"]')!.click());
  expect(opened).toEqual([]);
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-co-peek="msg_last"] .ib-co-open-thread')!.click());
  expect(opened).toEqual(['msg_last']);
  const ask = line(waiting.id, 'Build number', { open: 1, prompt: 'Which build?' }, waiting.entry);
  await rerender(list(ask));
  expect(host!.querySelector('[data-co-group-of="needs_you"]')?.textContent).toContain('Which build?');
  expect(header('quiet')).toBeNull();
  await rerender(list(waiting));
  expect(header('quiet').getAttribute('aria-expanded')).toBe('false');
  expect(header('done').getAttribute('aria-expanded')).toBe('true');
});

for (const phone of [false, true]) {
  test.skipIf(!hasDom)(`the coordinator's open: ${phone ? 'a phone stays in the chat with "… is open · View"' : 'a desktop opens it in a tab at once'}`, async () => {
    const { withCoordinator } = await import('./CoordinatorScreen');
    const { CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } = await import('./coordinatorLazy');
    await Promise.all([CoordinatorHeadPart.preload(), CoordinatorNoticePart.preload(), CoordinatorSidePart.preload()]);
    const { ThreadPane } = await import('../components/Thread');
    const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
    const { useState } = await import('react');
    type Ref = import('../components/ReferencedFilePane').OpenFileRef;
    const opened = { what: { kind: 'path' as const, path: '/work/site/design/landing.png', message_id: 'msg_chat' }, name: 'landing.png', at: new Date(Date.now() - (phone ? 1_000 : 2_000)).toISOString() };
    const c = coordinator({ managed: [], opened });
    const thread = {
      thread_id: c.thread_id, subject: 'Release checks', thread_name: null, resolved_at: null,
      project: { id: 'prj_1', key: 'release', name: 'Release', root: '/release', created_at: iso(MIN) },
      messages: [{ id: c.thread_id, thread_id: c.thread_id, project_id: 'prj_1', seq: 1, reply_to: null, subject: null, idempotency_key: null, resolved_at: null, body: 'What does the landing page look like?', author: { kind: 'person' }, created_at: iso(MIN), person_seen_seq: 1 }],
    } as unknown as import('@plannotator/core/inbox-types').InboxThread;
    globalThis.fetch = Object.assign(async () => Response.json({ files: [], questions: [] }), { preconnect: realFetch.preconnect });
    const asked: (Ref | null)[] = [];
    function Chat() {
      const [ref, setRef] = useState<Ref | null>(null);
      return withCoordinator({ thread, phone, open: () => {} },
        <ThreadPane thread={thread} sent={null} phone={phone} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}}
          namedFile={ref} onOpenNamedFile={(next) => { asked.push(next); setRef(next); }} />);
    }
    const tab = () => [...host!.querySelectorAll<HTMLElement>('.ib-co-tabs [role="tab"]')].find((t) => t.textContent?.includes('landing.png'));
    const line = () => host!.querySelector<HTMLElement>('[data-co-opened]');
    try {
      setCoordinatorsForTest(true, [c]);
      await render(<div className="pn-inbox"><Chat /></div>);
      if (phone) {
        expect(asked).toEqual([]);
        expect(line()?.textContent).toBe('landing.png is open · View');
        await act(async () => line()!.querySelector('button')!.click());
        expect(line()).toBeNull();
      }
      expect(asked).toEqual([{ path: '/work/site/design/landing.png', messageId: 'msg_chat' }]);
      expect(tab()?.getAttribute('aria-selected')).toBe('true');
      expect(host!.querySelector('.ib-co-dock')!.getAttribute('data-co-file')).toBe('chat');
      // The viewer is a part of its own: drawn once it has loaded.
      const viewer = () => host!.querySelector('.ib-co-dock [role="tabpanel"]:not([hidden]) .ib-refview');
      for (let i = 0; i < 100 && !viewer(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(viewer()).not.toBeNull();
      // Leaving the chat and coming back with the same `at` still on the record: nothing opens twice.
      await rerender(<div className="pn-inbox" />);
      await rerender(<div className="pn-inbox"><Chat /></div>);
      expect(asked.length).toBe(1);
      expect(tab()?.getAttribute('aria-selected')).toBe('false');
      await act(async () => { tab()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); });
      expect(tab()).toBeUndefined();
      await rerender(<div className="pn-inbox" />);
      await rerender(<div className="pn-inbox"><Chat /></div>);
      expect(tab()).toBeUndefined();
      expect(asked.length).toBe(1);
    } finally {
      await act(async () => resetCoordinatorsForTest());
    }
  });
}

test.skipIf(!hasDom)('the page: where it starts agents shows once boat or Conductor is linked, read from what is linked alone', async () => {
  const { CoordinatorPage } = await import('./CoordinatorPage');
  const { setCloudAgentsSwitch } = await import('../cloud/cloudAgentsOn');
  // Off (the switch `cloud-agents`), nothing is asked and nothing shows, whatever is linked.
  for (const [on, linked] of [[false, [{ provider: 'boat', account: 'dana-reyes' }]], [true, []], [true, [{ provider: 'boat', account: 'dana-reyes' }]]] as const) {
    setCloudAgentsSwitch(on);
    const asked: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        if (/^\/api\/inbox\/(settings|coordinators)/.test(String(input))) return Response.json({ coordinators: [] });
        asked.push(String(input));
        return Response.json({ linked });
      },
      { preconnect: realFetch.preconnect },
    );
    await render(<CoordinatorPage coordinator={coordinator()} name="Coordinator" agent="claude-code" lines={linesOf(LINES)} onOpen={() => {}} />);
    await act(async () => new Promise<void>((r) => setTimeout(r, 0)));
    expect(asked).toEqual(on ? ['/api/inbox/cloud-accounts/linked'] : []);
    const section = document.querySelector('[data-co-where]');
    if (!on || linked.length === 0) expect(section).toBeNull();
    else expect([...section!.querySelectorAll('[data-co-where-account]')].map((row) => row.textContent)).toEqual(['boatLinked · dana-reyes', 'ConductorLink in Settings → Cloud agents']);
    act(() => root?.unmount());
    root = null;
  }
  setCloudAgentsSwitch(false);
});

test.skipIf(!hasDom)('the page: the rules this coordinator saved, from any session of its chat, with Edit and Delete; another agent\'s are not its, and none draws nothing', async () => {
  const { CoordinatorPage } = await import('./CoordinatorPage');
  const { rulesEvents } = await import('./coordinatorEvents');
  const by = (text: string, session: string, ago: number) => ({ text, session, host: 'claude-code', at: iso(ago) });
  let saved = [by('Saved by another agent.', 'ses_other', 9 * MIN)];
  let refuse = false;
  let answer: Promise<void> = Promise.resolve();
  const posted: unknown[] = [];
  const model = () => ({ prompts: { rules: { shared: saved.map((rule) => rule.text).join('\n'), runtimes: {}, saved_by: saved } } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.startsWith('/api/inbox/coordinators')) return Response.json({ coordinators: [] });
    if (!path.startsWith('/api/inbox/settings')) return Response.json({ linked: [] });
    if (init?.method === 'POST') {
      const { inbox } = (JSON.parse(String(init.body)) as { prompts: { inbox: { remove_rule?: string; replace_rule?: { from: string; to: string } } } }).prompts;
      posted.push(inbox);
      await answer;
      if (refuse) return Response.json({ error: 'config.json could not be saved.' }, { status: 500 });
      saved = saved.filter((rule) => rule.text !== inbox.remove_rule).map((rule) => (rule.text === inbox.replace_rule?.from ? { ...rule, text: inbox.replace_rule.to } : rule));
    }
    return Response.json(model());
  }) as typeof fetch;
  const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));
  await render(<CoordinatorPage coordinator={coordinator({ chat_agent: { session: 'ses_now', host: 'claude-code' }, chat_sessions: ['ses_now', 'ses_before'] })} name="Coordinator" agent="claude-code" lines={linesOf(LINES)} onOpen={() => {}} />);
  await settle();
  const section = () => document.querySelector('[data-co-learned]');
  expect(section()).toBeNull();

  // It saves two while the page is open: drawn by themselves, newest first.
  saved = [...saved, by('Keep long test runs off this Mac.', 'ses_before', 5 * MIN), by('Codex reviews can run here.', 'ses_now', MIN)];
  await act(async () => rulesEvents.emit());
  await settle();
  const rules = () => [...section()!.querySelectorAll('.ib-co-rulet')].map((el) => el.textContent);
  expect(rules()).toEqual(['Codex reviews can run here.', 'Keep long test runs off this Mac.']);

  const edit = (rule: string) => section()!.querySelector<HTMLButtonElement>(`[aria-label="Edit the rule: ${rule}"]`)!;
  const type = (words: string) => act(async () => {
    const area = section()!.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, words);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => edit('Codex reviews can run here.').click());
  expectFocusOn(section()!.querySelector('textarea')!, 'the rule being edited');
  await type('Codex reviews run in the cloud.');
  // Refused: the words stay in the field, and the list is as it was.
  refuse = true;
  await act(async () => section()!.querySelector<HTMLButtonElement>('[data-co-rule-save]')!.click());
  await settle();
  expect(section()!.querySelector('textarea')!.value).toBe('Codex reviews run in the cloud.');
  expect(section()!.querySelector('[role="alert"]')!.textContent).toBe('The rule was not saved.');
  refuse = false;
  await act(async () => section()!.querySelector<HTMLButtonElement>('[data-co-rule-save]')!.click());
  await settle();
  expect(posted.at(-1)).toEqual({ replace_rule: { from: 'Codex reviews can run here.', to: 'Codex reviews run in the cloud.' } });
  expect(rules()).toEqual(['Codex reviews run in the cloud.', 'Keep long test runs off this Mac.']);
  expectFocusOn(edit('Codex reviews run in the cloud.'), 'Edit, after Save');

  // Saved as the Inbox keeps it (a joined emoji's joiner goes): no error over a rule that was saved. The words are held
  // while the save is out, and a field the person went to meanwhile keeps focus.
  await act(async () => edit('Codex reviews run in the cloud.').click());
  await type('Codex reviews: ask 👩\u200d💻 first.');
  let land = () => {};
  answer = new Promise((resolve) => (land = resolve));
  await act(async () => section()!.querySelector<HTMLButtonElement>('[data-co-rule-save]')!.click());
  expect(section()!.querySelector('textarea')!.readOnly).toBe(true);
  await act(async () => document.querySelector<HTMLElement>('[data-co-stop]')!.focus());
  await act(async () => land());
  await settle();
  expect(rules()).toEqual(['Codex reviews: ask 👩💻 first.', 'Keep long test runs off this Mac.']);
  expect(section()!.querySelector('[role="alert"]')).toBeNull();
  expectFocusOn(document.querySelector<HTMLElement>('[data-co-stop]')!, 'where the person went during the save');
  await act(async () => document.querySelector<HTMLElement>('[data-co-stop]')!.blur());

  for (const rule of ['Codex reviews: ask 👩💻 first.', 'Keep long test runs off this Mac.']) {
    await act(async () => section()!.querySelector<HTMLButtonElement>(`[aria-label="Delete the rule: ${rule}"]`)!.click());
    await settle();
    expect(posted.at(-1)).toEqual({ remove_rule: rule });
  }
  expect(section()).toBeNull();
  expectFocusOn(document.querySelector<HTMLElement>('[data-co-back]')!, 'Back, after the last rule went');
});

test.skipIf(!hasDom)('a mention opens a tab in the owning chat, then navigates normally after release', async () => {
  const { withCoordinator } = await import('./CoordinatorScreen');
  const { CoordinatorHeadPart, CoordinatorNoticePart, CoordinatorSidePart } = await import('./coordinatorLazy');
  await Promise.all([CoordinatorHeadPart.preload(), CoordinatorNoticePart.preload(), CoordinatorSidePart.preload()]);
  const { ThreadPane } = await import('../components/Thread');
  const { useInboxLinkClicks } = await import('../app/useInboxLinkClicks');
  const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
  const id = 'msg_01K7AAAAAAAAAAAAAAAAAAAAAA';
  const c = coordinator({ managed: [line(id, 'Compute Ops', {}).entry] });
  const thread = {
    thread_id: c.thread_id, subject: 'Release checks', thread_name: null, resolved_at: null,
    project: { id: 'prj_1', key: 'release', name: 'Release', root: '/release', created_at: iso(MIN) },
    messages: [{ id: c.thread_id, thread_id: c.thread_id, project_id: 'prj_1', seq: 1, reply_to: null, subject: null, idempotency_key: null, resolved_at: null,
      body: `Check [the estimate](#thread=${id}).`, author: { kind: 'agent', host: 'codex', session: 'lead' }, created_at: iso(MIN), person_seen_seq: 1 }],
  } as unknown as import('@plannotator/core/inbox-types').InboxThread;
  globalThis.fetch = Object.assign(async () => Response.json({ files: [], questions: [] }), { preconnect: realFetch.preconnect });
  const visited: string[] = [];
  function Chat() {
    useInboxLinkClicks((href) => () => { visited.push(href); });
    return withCoordinator({ thread, phone: false, open: () => {} },
      <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  }
  const tab = () => host!.querySelector(`[role="tab"][data-key="${id}"]`);
  const click = () => act(async () => host!.querySelector<HTMLAnchorElement>('.ib-body .ib-tref')!.click());
  const { happyDOM } = window as unknown as { happyDOM: { setURL(url: string): void } };
  const before = location.href;
  try {
    happyDOM.setURL('http://localhost:4000/');
    setCoordinatorsForTest(true, [c]);
    await render(<div className="pn-inbox"><Chat /></div>);
    await click();
    expect(tab()?.getAttribute('aria-selected')).toBe('true');
    expect(visited).toEqual([]);
    await act(async () => setCoordinatorsForTest(true, [{ ...c, managed: [{ ...c.managed[0]!, released_at: iso(0) }] }]));
    expect(tab()).toBeNull();
    await click();
    expect(visited).toEqual([`#thread=${id}`]);
  } finally {
    happyDOM.setURL(before);
    await act(async () => resetCoordinatorsForTest());
  }
});

const typeRules = (words: string) => act(async () => {
  const text = document.querySelector<HTMLTextAreaElement>('.ib-wc-instructions textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, words);
  text.dispatchEvent(new Event('input', { bubbles: true }));
});

test.skipIf(!hasDom)('first message: untouched it gives Send nothing to save; changed, it saves just that, and is kept when the chat is left', async () => {
  const { WelcomeMessage } = await import('./WelcomeMessage');
  const { pendingWelcome } = await import('./welcomeValue');
  const c = coordinator({ welcome: 'pending' });
  const sent = answerWrites(() => ({ ...c, welcome: 'done' }));
  const view = (key: string) => <WelcomeMessage key={key} coordinator={c} host="pi" name="Harbor" goal="sent" />;
  await render(view('first'));
  // A chat on a computer that is away: an untouched card must not stand in the way of a reply.
  expect(pendingWelcome.get(c.thread_id)).toBeUndefined();
  await typeRules('Write in German.');
  await rerender(<i />);
  expect(pendingWelcome.get(c.thread_id)).toBeUndefined();
  await rerender(view('again'));
  expect(pendingWelcome.get(c.thread_id)?.words).toBe('Write in German.');
  await act(async () => { await pendingWelcome.get(c.thread_id)!.save(); });
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toMatchObject({ settings: {}, welcome: 'done', with_message: true, instructions: 'Write in German.' });
  expect(pendingWelcome.get(c.thread_id)).toBeUndefined();
});

test.skipIf(!hasDom)('first message: its face is the one the header shows: a picked Tot, else the chat agent\'s', async () => {
  const { WelcomeMessage } = await import('./WelcomeMessage');
  const shown = () => document.querySelector('.ib-wc-hello img')?.getAttribute('data-co-tot');
  await render(<WelcomeMessage coordinator={coordinator({ welcome: 'pending', tot: 'detective' })} host="pi" name="Harbor" goal="sent" />);
  expect(shown()).toBe('detective');
  await rerender(<WelcomeMessage coordinator={coordinator({ welcome: 'pending', chat_agent: { session: 's1', host: 'codex' } as never })} host="pi" name="Harbor" goal="sent" />);
  expect(shown()).toBe('codex');
});

test.skipIf(!hasDom)('first message: answered, it is one line whose Change opens it again', async () => {
  const { WelcomeMessage } = await import('./WelcomeMessage');
  const { pendingWelcome } = await import('./welcomeValue');
  const c = coordinator({ welcome: 'done', instructions: { text: 'Ask before spending.', at: iso(MIN) } });
  answerWrites(() => c);
  await render(<WelcomeMessage coordinator={c} host="pi" name="Harbor" goal="sent" />);
  expect(document.querySelector('.ib-wc-instructions')).toBeNull();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-welcome-open]')!.click());
  expect(document.querySelector<HTMLTextAreaElement>('.ib-wc-instructions textarea')!.value).toBe('Ask before spending.');
  await typeRules('');
  expect(pendingWelcome.get(c.thread_id)?.words).toBeTruthy();
});

test('first message: every change on the card has words to send, and no change has none', async () => {
  const { welcomeWords } = await import('./welcomeValue');
  const worker = (agent: string, name: string, machine: string, computer: string) => ({ agent, name, machine, computer });
  const ready = [worker('pi', 'Pi', 'studio', 'Studio'), worker('pi', 'Pi', 'laptop', 'Laptop'), worker('codex', 'Codex', 'studio', 'Studio')];
  expect(welcomeWords({}, { workers: ready.map(({ agent, machine }) => ({ agent, machine })) }, ready)).toBeNull();
  expect(welcomeWords({}, { workers: [{ agent: 'pi', machine: 'laptop' }, { agent: 'codex', machine: 'studio' }] }, ready)).toBe('Use Pi on Laptop and Codex.');
  for (const next of [{ workers: [] }, { cloud: { providers: [], rule: '' } }, { cloud: { providers: ['boat' as const], rule: 'Long tests only.' } }]) expect(welcomeWords({}, next, ready)).toBeTruthy();
});

test.skipIf(!hasDom)('welcome: empty, five and twelve workers fit one group, with individual choices by computer and a fix for sign-in', async () => {
  const { CoordinatorWelcome } = await import('./CoordinatorWelcome');
  const agents = ['pi', 'codex', 'claude-code', 'opencode', 'mistral-vibe', 'muse'].map((agent) => ({ agent, name: agent }));
  const here = { machine: 'studio', name: 'Studio', home: null, projects: [], workers: agents };
  const there = { ...here, name: 'Laptop', machine: 'laptop' };
  let value: import('./welcomeValue').WelcomeValue = {};
  const view = (computers: import('./coordinatorComputers').Computers) => (
    <CoordinatorWelcome computers={computers} value={value} onChange={(next) => { value = next; }} />
  );
  await render(view([{ ...here, workers: [] }]));
  expect(document.querySelector('[data-connect-prompt]')).not.toBeNull();
  await rerender(view([{ ...here, workers: [...agents.slice(0, 4), { agent: 'muse', name: 'Muse', code: 'signed_out' }] }]));
  const group = () => document.querySelector<HTMLButtonElement>('.ib-wc-group [role=checkbox]')!;
  expect(group().getAttribute('aria-checked')).toBe('true');
  await act(async () => document.querySelector<HTMLButtonElement>('.ib-wc-group .ib-wc-link')!.click());
  expect(document.querySelectorAll('.ib-wc-list [aria-checked=true]')).toHaveLength(4);
  expect(document.querySelector('.ib-wc-problem .ib-wc-hint')?.textContent).toContain('Studio');
  await act(async () => document.querySelector<HTMLButtonElement>('.ib-wc-done')!.click());
  await rerender(view([here, there]));
  expect(document.querySelectorAll('[role=checkbox]')).toHaveLength(1);
  await act(async () => document.querySelector<HTMLButtonElement>('.ib-wc-group .ib-wc-link')!.click());
  expect(document.querySelectorAll('.ib-wc-list [aria-checked=true]')).toHaveLength(12);
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="pi on Laptop"]')!.click());
  await act(async () => document.querySelector<HTMLButtonElement>('.ib-wc-done')!.click());
  expect(value.workers).toHaveLength(11);
  expect(value.workers).toContainEqual({ agent: 'pi', machine: 'studio' });
  expect(value.workers).not.toContainEqual({ agent: 'pi', machine: 'laptop' });
  await rerender(view([here, there]));
  expect(group().getAttribute('aria-checked')).toBe('mixed');
  await act(async () => group().click());
  expect(value.workers).toHaveLength(12);
});

test.skipIf(!hasDom)('welcome: cloud off makes no request, an unlinked account offers setup and a rule follows only checked providers', async () => {
  const { CoordinatorWelcome } = await import('./CoordinatorWelcome');
  const { setCloudAgentsSwitch } = await import('../cloud/cloudAgentsOn');
  let linked: { provider: string }[] = [];
  let requests = 0;
  globalThis.fetch = Object.assign(async () => { requests++; return Response.json({ linked }); }, { preconnect: realFetch.preconnect });
  let value: import('./welcomeValue').WelcomeValue = {};
  const view = (key: string) => (
    <CoordinatorWelcome key={key} computers={[{ name: 'Studio', machine: 'studio', home: null, workers: [], projects: [] }]}
      value={value} onChange={(next) => { value = next; }} />
  );
  try {
    setCloudAgentsSwitch(false);
    await render(view('empty'));
    expect(requests).toBe(0);
    expect(document.querySelector('.ib-wc')?.textContent).not.toContain('boat');
    await act(async () => setCloudAgentsSwitch(true));
    expect(document.querySelector('.ib-wc-hint .ib-wc-link')!.getAttribute('href')).toBe('#settings/cloud-agents');
    linked = [{ provider: 'boat' }, { provider: 'conductor' }];
    await rerender(view('linked'));
    expect(document.querySelectorAll('.ib-wc-providers [aria-checked=true]')).toHaveLength(2);
    const rule = document.querySelector<HTMLInputElement>('.ib-wc-rule input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(rule, 'Only for long tests.');
      rule.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await rerender(view('linked'));
    await act(async () => document.querySelector<HTMLButtonElement>('.ib-wc-providers button')!.click());
    expect(value.cloud).toEqual({ providers: ['conductor'], rule: 'Only for long tests.' });
    await act(async () => setCloudAgentsSwitch(false));
    expect(document.querySelector('.ib-wc-cloud')).toBeNull();
  } finally {
    setCloudAgentsSwitch(false);
  }
});

test.skipIf(!hasDom)("a waiting thread's card in the chat says its question, opens Decide on it, and is the next one once that is answered", async () => {
  const { CoordinatorUnder } = await import('./CoordinatorChat');
  const { PassedUpAnswersProvider } = await import('./passedUpAnswers');
  const pane = document.createElement('section');
  pane.className = 'ib-pane';
  pane.setAttribute('data-thread-id', 'msg_chat');
  pane.innerHTML = '<article data-message-article="msg_say"></article>';
  document.body.appendChild(pane);
  const holds = { message_id: 'msg_ask', key: 'q-1', position: 0, prompt: 'May it go on staging tonight?', stopped: null, holds_up: ['the demo', 'release notes'] };
  const stops = { message_id: 'msg_ask', key: 'q-2', position: 1, prompt: 'Which account pays for it?', stopped: 'I cannot sign in', holds_up: [] };
  const worker = (waits: (typeof holds | typeof stops)[], section: string) => {
    const l = line('msg_worker', 'Staging', { open: waits.length, prompt: waits[0]?.prompt ?? null, section });
    return { ...l, row: { ...l.row, section, questions: { open: waits.length, holds_up: [] }, waits } as unknown as InboxListRow };
  };
  const decided: [string, string, boolean][] = [];
  const opened: string[] = [];
  const decide = (available: boolean) => ({ watch: () => () => {}, available: () => available, open: (thread: string, id: string, opener: HTMLElement) => void decided.push([thread, id, opener.isConnected]) });
  const draw = (l: CoordinatorLine, available = true, passed: string[] = []) => {
    const entry = { ...l.entry, passed_up: passed.map((id) => ({ id, kind: 'question', prompt: 'x', why: 'y', from_message_id: 'msg_say', at: iso(MIN), now: { state: 'waiting' } })) } as unknown as InboxCoordinatorThread;
    return (
      <PassedUpAnswersProvider value={{ stays: () => false, saving: () => false } as never}>
        <CoordinatorUnder coordinator={coordinator({ managed: [entry] })} lines={linesOf([{ ...l, entry }])} messageIds={new Set(['msg_say'])} onOpen={(id) => opened.push(id)} decide={decide(available)} />
      </PassedUpAnswersProvider>
    );
  };
  const cards = () => [...pane.querySelectorAll<HTMLButtonElement>('[data-co-wait]')];
  globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
  // Two wait: one card, for the one that stops the agent.
  await render(draw(worker([holds, stops], 'stopped')));
  expect(cards().map((c) => [c.dataset.coWait, c.dataset.kind])).toEqual([['msg_ask/q-2', 'stop']]);
  expect(cards()[0]!.textContent).toContain(stops.prompt);
  await act(async () => cards()[0]!.click());
  expect(decided).toEqual([['msg_worker', 'msg_ask/q-2', true]]);
  // Answered: the other one's, then none.
  await rerender(draw(worker([holds], 'holding')));
  expect(cards().map((c) => [c.dataset.coWait, c.dataset.kind])).toEqual([['msg_ask/q-1', 'hold']]);
  expect(cards()[0]!.textContent).toContain('The demo, Release notes');
  // Nothing to decide here (Decision mode off, an older linked Inbox): the press opens the thread.
  await rerender(draw(worker([holds], 'holding'), false));
  await act(async () => cards()[0]!.click());
  expect(opened).toEqual(['msg_worker']);
  expect(decided).toHaveLength(1);
  // Its whole card is under the same message: no second one.
  await rerender(draw(worker([holds], 'holding'), true, ['msg_ask/q-1']));
  expect(cards()).toHaveLength(0);
  await rerender(draw(worker([], 'quiet')));
  expect(cards()).toHaveLength(0);
});

test.skipIf(!hasDom)('Review switches the sent picture without losing feedback, and words take precedence over shipping', async () => {
  const { ReviewItem } = await import('./ReviewItem');
  const { useState } = await import('react');
  const pictures = ['Before', 'After'].map(label => ({
    label, file: { id: label, kind: 'video', name: label } as import('@plannotator/core/inbox-types').InboxAttachmentState,
  }));
  let sent = '';
  function Example() {
    const [draft, set] = useState<import('./ReviewItem').ReviewDraft>({ words: '', marks: [] });
    return <ReviewItem item={{ id: 'new', title: 'A wider card', status: 'Ready', words: 'Use the width', summary: '', pictures, start: 1, waiting: true, ships: true }}
      draft={draft} change={patch => set(old => ({ ...old, ...patch }))} pending={false} thread={() => {}} send={() => { sent = draft.words; }} />;
  }
  await render(<Example />);
  const send = host!.querySelector<HTMLButtonElement>('.ib-look-go')!;
  expect(send.textContent).toBe('Ship it');
  expect(host!.querySelector('textarea')).toBeNull();
  act(() => host!.querySelector<HTMLButtonElement>('.ib-look-controls button.ib-co-btn:not([aria-pressed])')!.click());
  const field = host!.querySelector('textarea')!;
  expect(host!.querySelector<HTMLButtonElement>('.ib-look-foot .ib-look-go')!.disabled).toBe(true);
  expect(host!.querySelector('video')!.src).toContain('/After/video?version=sent');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Keep the margin');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => host!.querySelector<HTMLButtonElement>('.ib-goal-switch button')!.click());
  expect(host!.querySelector('video')!.src).toContain('/Before/video?version=sent');
  expect(host!.querySelector('.ib-look-status .ib-look-go')).toBeNull();
  act(() => host!.querySelector<HTMLButtonElement>('.ib-look-foot .ib-look-go')!.click());
  expect(sent).toBe('Keep the margin');
});
