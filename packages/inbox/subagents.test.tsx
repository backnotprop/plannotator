/**
 * A thread's Claude Code subagents on screen (parts/Subagents.tsx, data/subagents.ts): nothing asked while the switch is
 * off; one line that opens to rows; a row's steps read only while it is open; a frame for another thread reads nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxSubagentView } from '@plannotator/core/inbox-subagents';
import type { InboxCoordinator } from '../shared/inbox/coordinator-types';
import { activities, newestAction } from './parts/sharedActivity';
import type { CoordinatorLine } from './coordinator/useCoordinatorLines';

const hasDom = typeof document !== 'undefined';
const { Subagents, nestedSubagents, handoffs } = (hasDom ? await import('./parts/Subagents') : {}) as typeof import('./parts/Subagents');
const { CoordinatorList } = (hasDom ? await import('./coordinator/CoordinatorList') : {}) as typeof import('./coordinator/CoordinatorList');
const { usePanelSubagents } = (hasDom ? await import('./coordinator/panelSubagents') : {}) as typeof import('./coordinator/panelSubagents');
const { useThreadSubagents, setSubagentsSwitch, takeSubagentsFrame } = (hasDom ? await import('./data/subagents') : {}) as typeof import('./data/subagents');

const one = (id: string, state: InboxSubagentView['state'], more: Partial<InboxSubagentView> = {}): InboxSubagentView => ({ key: `s1.${id}`, session: 's1', id, name: `Job ${id}`, state, started_at: 1_000, ...(state === 'working' || state === 'paused' ? {} : { ended_at: 61_000 }), steps: 1, ...more });

const originalFetch = globalThis.fetch;
let draws = 0;
let jumped: string[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;
let asked: string[] = [];
let answer: InboxSubagentView[] = [];
let openStep: object = {};
/** Finished ones the Inbox names only when asked for every one. */
let older: InboxSubagentView[] = [];
let work: object | null = null;
beforeEach(() => {
  if (!hasDom) return;
  asked = [];
  answer = [];
  older = [];
  work = null;
  openStep = { n: 1, label: 'Read sync.ts', at: 1_500, end: 2_000 };
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    const { searchParams } = new URL(url, 'http://inbox');
    const open = searchParams.get('open');
    const every = searchParams.has('every');
    return Response.json({ subagents: every ? [...answer, ...older] : answer, more_finished: every ? 0 : older.length, now: 61_000 + asked.length, open: open ? { launch_id: open, turn_at: 1_000, heard_at: 2_000, count: 1, steps: [openStep] } : null, work: open ? work : null });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  setSubagentsSwitch(false);
  globalThis.fetch = originalFetch;
});

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
function Summary() {
  const held = useThreadSubagents('msg_A', null, { rows: false, every: true, open: null });
  return held?.subagents.length ? <Subagents threadId="msg_A" all={held.subagents} onJump={id => jumped.push(id)} /> : null;
}
async function show() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Profiler id="subagents" onRender={() => draws++}><Summary /></Profiler>));
  await settle();
  return host;
}
const press = async (el: Element) => {
  act(() => (el as HTMLElement).click());
  await settle();
};

test.if(hasDom)('off, nothing is asked and nothing is drawn', async () => {
  answer = [one('a1', 'working')];
  const el = await show();
  expect([asked.length, el.childElementCount]).toEqual([0, 0]);
});

test.if(hasDom)('one line, then rows, then one row’s steps; another thread’s frame reads nothing', async () => {
  setSubagentsSwitch(true);
  answer = [one('a1', 'working', { doing: { label: 'Ran bun test', detail: '12 pass' } }), one('a2', 'paused'), ...Array.from({ length: 8 }, (_, n) => one(`d${n}`, 'done'))];
  const el = await show();
  expect(el.querySelector('.ib-sub-sum')!.getAttribute('aria-label')).toBe('1 subagent working · 1 paused · 8 finished');
  expect(el.querySelectorAll('[data-subagent]').length).toBe(0);
  await press(el.querySelector('.ib-sub-sum')!);
  expect(el.querySelector('[data-subagent]')?.getAttribute('data-subagent')).toBe('a2');
  expect(el.querySelector('input[type="search"]')).not.toBeNull();
  expect(el.querySelector('[data-subagent="a1"]')!.textContent).not.toContain('Ran bun test');
  expect(el.querySelectorAll('[data-subagent]').length).toBe(10);

  expect(asked.some((url) => url.includes('open='))).toBe(false);
  await press(el.querySelector('[data-subagent="a1"] .ib-co-row')!);
  expect(asked.at(-1)).toContain('open=s1.a1');
  expect(el.querySelector('[data-subagent="a1"] .ib-sub-now')!.textContent).toContain('Ran bun test · 12 pass');
  expect(el.querySelector('[data-subagent="a1"] .ib-rsl-list')!.textContent).toContain('Read sync.ts');

  const before = asked.length;
  act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_B' })));
  await settle();
  expect(asked.length).toBe(before);
  act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_A' })));
  await settle();
  expect(asked.slice(before).filter(url => url.includes('open='))).toHaveLength(1);
});

test.if(hasDom)('a hundred at work: the same answer draws nothing, and a step only the open row’s', async () => {
  setSubagentsSwitch(true);
  const crew = (label: string) => Array.from({ length: 100 }, (_, n) => one(`a${n}`, 'paused', { doing: { label }, steps: label.length }));
  const frame = async () => {
    act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_A' })));
    await settle();
  };
  answer = crew('Read a.ts');
  const el = await show();
  const reads = asked.length;
  draws = 0;
  for (let n = 0; n < 5; n++) await frame();
  answer = crew('Ran bun test');
  await frame();
  expect([asked.length - reads, draws]).toEqual([6, 0]);
  // Open, the rows say nothing of a step, so it still draws nothing.
  await press(el.querySelector('.ib-sub-sum')!);
  draws = 0;
  answer = crew('Read b.ts');
  await frame();
  expect(draws).toBe(0);
  answer = [...crew('Ran bun test').slice(1), one('a0', 'done')];
  await frame();
  expect(draws).toBe(1);
  expect(el.querySelector('.ib-sub-sum')!.getAttribute('aria-label')).toBe('99 subagents paused · 1 finished');
});

test.if(hasDom)('a paused one’s last step reads as cut off, not as going on now', async () => {
  setSubagentsSwitch(true);
  answer = [one('a1', 'paused')];
  openStep = { n: 1, label: 'Ran bun test', at: 1_500 };
  const el = await show();
  await press(el.querySelector('.ib-sub-sum')!);
  await press(el.querySelector('.ib-co-row')!);
  expect(el.querySelector('.ib-rsl-list')!.textContent).toBe('Ran bun test1 s');
  expect(el.querySelector('.ib-sub-now')!.textContent).toBe('Paused');
});

test.if(hasDom)('its own checklist, question and files on its row; a question keeps a finished one in sight and goes to its message', async () => {
  setSubagentsSwitch(true);
  jumped = [];
  answer = [one('a1', 'working', { checklist: { done: 1, total: 2, doing: 'Release it' } }), ...Array.from({ length: 8 }, (_, n) => one(`d${n}`, 'done', n === 7 ? { asked: 'msg_Q' } : {}))];
  work = {
    checklist: [{ step: 'Read the lock', status: 'done', note: null, at: '2026-12-15T10:00:00Z' }, { step: 'Release it', status: 'doing', note: null, at: '2026-12-15T10:01:00Z' }],
    sent: [{ message_id: 'msg_F', at: '2026-12-15T10:02:00Z', words: 'The trace is attached.', files: 2 }],
  };
  const el = await show();
  expect(el.querySelector('.ib-sub-sum')!.getAttribute('aria-label')).toBe('1 subagent working · 8 finished · 1 waiting on you');
  await press(el.querySelector('.ib-sub-sum')!);
  expect(el.querySelector('[data-subagent="a1"] .ib-co-steps')!.textContent).toBe('1/2');
  await press(el.querySelector('[data-subagent="d7"] .ib-co-row')!);
  await press(el.querySelector('[data-subagent="d7"] .ib-sub-asked')!);
  await press(el.querySelector('.ib-sub-sum')!);
  await press(el.querySelector('[data-subagent="a1"] .ib-co-row')!);
  expect([...el.querySelectorAll('[data-step-status]')].map((row) => row.getAttribute('data-step-status'))).toEqual(['done', 'doing']);
  expect(el.querySelector('.ib-sub-sent')!.textContent).toBe('The trace is attached.2 files');
  await press(el.querySelector('.ib-sub-sent')!);
  expect(jumped).toEqual(['msg_Q', 'msg_F']);
});

test.if(hasDom)('a subagent’s own subagents follow it, and a loop of parents loses none', () => {
  const rows = nestedSubagents([one('a', 'working'), one('b', 'working'), one('c', 'working', { parent: 's1.a' }), one('x', 'done', { parent: 's1.y' }), one('y', 'done', { parent: 's1.x' })]);
  expect(rows.map(({ id }) => id)).toEqual(['a', 'c', 'b', 'x', 'y']);
});

test.if(hasDom)('a coordinator’s subagents are workers of its panel: in the threads’ groups, in their counts, and every finished one within reach', async () => {
  setSubagentsSwitch(true);
  const thread = (id: string, group: string, at: number) =>
    ({ id, entry: { thread_id: id, status_line: null }, row: { thread_id: id, subject: `Thread ${id}`, author: { kind: 'agent', host: 'claude-code', session: id, name: null }, last_at: '2026-12-15T10:00:00Z' }, thread: { agent: null }, place: { group, mark: group, why: null, steps: null, pr: null, at }, machine: null }) as unknown as CoordinatorLine;
  const threads = [thread('msg_W', 'working', 5_000), thread('msg_S', 'stuck', 5_000)];
  const lines = { lines: threads, groups: [], byId: new Map() };
  const coordinator = { id: 'c', name: 'Ops', thread_id: 'msg_A', managed: threads.map((t) => t.entry), asks: [] } as unknown as InboxCoordinator;
  answer = [one('a1', 'working', { started_at: 9_000 }), one('a2', 'working', { parent: 's1.a1' }), one('a3', 'paused', { started_at: 9_000 }), ...Array.from({ length: 50 }, (_, n) => one(`d${n}`, 'done', { ended_at: 90_000 - n }))];
  older = Array.from({ length: 70 }, (_, n) => one(`e${n}`, 'done', { ended_at: 60_000 - n }));
  older.push(one('old-failure', 'failed'));
  const visits: string[] = [];
  const Panel = () => <CoordinatorList coordinator={coordinator} lines={lines} subagents={usePanelSubagents(coordinator, true)} onOpen={() => {}}
    onJumpToAsk={(_, key) => visits.push(`goal ${key}`)} onJumpToMessage={id => visits.push(`message ${id}`)} />;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Panel />));
  await settle();
  const groups = () => [...host!.querySelectorAll('.ib-co-group')].map((group) => [group.querySelector('h3')!.textContent, ...[...group.querySelectorAll('.ib-co-name')].map((name) => name.textContent)]);
  expect(groups()).toEqual([['Stuck 3', 'Thread msg_S', 'Job a3', 'Job old-failure'], ['Working 3', 'Job a1', 'Thread msg_W', 'Job a2'], ['Done 120']]);
  expect(host.querySelector('.ib-co-sidehead')!.textContent).toBe('Threads126');
  expect(host.querySelector('[data-subagent="a2"] .ib-sub-sign')!.textContent).toContain('Job a1');
  // Failures outside the newest fifty belong in Stuck before Done opens.
  expect(asked.some((url) => url.includes('every'))).toBe(true);
  await press(host.querySelector('.ib-co-fold')!);
  expect(host.querySelector('[data-subagent="d0"]')!.getAttribute('aria-setsize')).toBe('120');
  expect(host.querySelector('[data-subagent="e69"]')).not.toBeNull();
  expect(host.querySelectorAll('[data-subagent]').length).toBeLessThan(80);
  // Another read asks for them no more: they are held, the one that just ended among them.
  const before = asked.length;
  answer = [{ ...answer[0]!, state: 'done', ended_at: 95_000 }, ...answer.slice(1, -1)];
  older = [one('d49', 'done', { ended_at: 89_951 }), ...older];
  act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_A' })));
  await settle();
  expect(asked.slice(before).some((url) => url.includes('every'))).toBe(false);
  expect(groups().at(-1)![0]).toBe('Done 121');
  // A worker’s file goes to its message in the chat, even when goals open in tabs.
  work = { checklist: [], sent: [{ message_id: 'msg_F', at: '2026-12-15T10:02:00Z', words: 'Logs.', files: 1 }] };
  await press(host.querySelector('[data-subagent="a2"] .ib-co-row')!);
  await press(host.querySelector('[data-subagent="a2"] .ib-sub-sent')!);
  expect(visits).toEqual(['message msg_F']);
});

test('the shared line picks the newest action, breaks ties fairly, and ignores unchanged snapshots', () => {
  const crew = [one('a', 'working', { doing: { label: 'Read tips.ts' } }), one('b', 'working'), one('c', 'paused')];
  const first = activities(crew, new Map(), 2_000);
  const parent = { n: 1, at: 1_500, label: 'Read guide.md' };
  const seen = new Map([['s1.a', 1]]);
  expect(newestAction(first, parent, seen)).toBeUndefined();
  expect(newestAction(first, undefined, seen)?.name).toBe('Job b');
  expect(first.has('s1.c')).toBe(false);
  const changed = [{ ...crew[0]!, steps: 2, doing: { label: 'Ran bun test --secret' } }, crew[1]!];
  const next = activities(changed, first, 3_000);
  expect(newestAction(next, parent, seen)).toMatchObject({ name: 'Job a', words: 'Running the tests' });
  expect(newestAction(activities(changed, next, 5_000), { ...parent, at: 4_000 }, seen)).toBeUndefined();
});

test.if(hasDom)('starts in the same message gap share a receipt that opens to the report, including on a linked route', async () => {
  setSubagentsSwitch(true);
  const times = [500, 3_000, 8_000].map(at => ({ created_at: new Date(at).toISOString() }));
  answer = [one('a', 'done'), one('b', 'done', { started_at: 2_000, ended_at: 241_000 }), one('c', 'done', { started_at: 4_000 })];
  const gaps = handoffs(times, answer);
  const together = gaps.get(1)!.get('s1')!;
  expect(together.map(row => row.id)).toEqual(['a', 'b']);
  expect(gaps.get(2)!.get('s1')!.map(row => row.id)).toEqual(['c']);
  work = { checklist: [], sent: [], report: 'Both links work.' };
  const el = await show();
  act(() => root!.render(<Subagents marker machine="ibx_boat" threadId="msg_R" all={together} onJump={() => {}} />));
  const receipt = el.querySelector('.ib-sub-receipt')!;
  expect(receipt.textContent).toContain('2 subagents finished · 4 min');
  await press(receipt);
  expect(el.querySelector('[data-subagent="c"]')).toBeNull();
  await press(el.querySelector('[data-subagent="a"] .ib-co-row')!);
  expect(asked.at(-1)).toContain('/m/ibx_boat/threads/msg_R/subagents?open=s1.a');
  expect(el.querySelector('.ib-sub-report')?.textContent).toBe('Both links work.');
  work = { checklist: [], sent: [], report: 'Second result.' };
  act(() => (el.querySelector('[data-subagent="b"] .ib-co-row') as HTMLElement).click());
  expect(el.textContent).not.toContain('Both links work.');
  await settle();
  expect(el.querySelector('.ib-sub-report')?.textContent).toBe('Second result.');
});

test.if(hasDom)('a terminal session without launch steps names the worker and holds just the newest action of a burst', async () => {
  const { WorkLine } = await import('./parts/WorkLine');
  const el = await show();
  answer = [one('a', 'working', { doing: { label: 'Read index.ts' } }), one('b', 'working', { steps: 0 })];
  act(() => setSubagentsSwitch(true));
  act(() => root!.render(<WorkLine run={null} machine={null} workers={{ thread: 'msg_A', since: 1000 }} phone lists={[]} onWaiting={() => null} />));
  await settle();
  const phrase = () => el.querySelector('.ib-work-current')?.textContent;
  expect(phrase()).toBe('Job a · Reading index.ts');
  for (const label of ['Ran git status', 'Ran bun test --private']) {
    answer = [answer[0]!, { ...answer[1]!, doing: { label }, steps: answer[1]!.steps + 1 }];
    act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_A' })));
    await settle();
  }
  expect(phrase()).toBe('Job a · Reading index.ts');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 2360)); });
  expect(phrase()).toBe('Job b · Running the tests');
  expect(el.textContent).not.toMatch(/--private|\d+ actions?\b/);
  expect(el.querySelector('[aria-live]')).toBeNull();
});

test.if(hasDom)('the worker in an open history follows the line only while reading the newest step', async () => {
  const { WorkLine } = await import('./parts/WorkLine');
  const el = await show();
  answer = [one('a', 'working', { doing: { label: 'Writing', at: 1500 } })];
  openStep = { n: 1, label: 'Writing', body: 'Opening line.\nFinal line.', at: 1500 };
  act(() => setSubagentsSwitch(true));
  act(() => root!.render(<WorkLine run={null} machine={null} workers={{ thread: 'msg_A', since: 1000 }} phone lists={[]} onWaiting={() => null} />));
  await settle();
  // Base UI hides the popover if its trigger is outside the viewport.
  Object.defineProperties(document.documentElement, {
    clientWidth: { configurable: true, value: 800 },
    clientHeight: { configurable: true, value: 600 },
  });
  try {
    const button = el.querySelector<HTMLButtonElement>('[data-run-steps-reel]')!;
    button.getBoundingClientRect = () => new DOMRect(50, 50, 120, 24);
    act(() => button.click());
    await settle();
    const history = () => document.querySelector('.ib-work-history')?.textContent;
    expect(history()).toContain('Opening line.\nFinal line.');
    const list = el.querySelector('ol')!;
    const scroll = (top: number) => act(() => {
      list.scrollTop = top;
      list.dispatchEvent(new Event('scroll'));
    });
    scroll(80);
    answer.push(one('b', 'working', { doing: { label: 'Read notes.ts', at: 3000 } }));
    act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_A' })));
    await settle();
    expect(history()).toContain('Job a');
    scroll(0);
    await settle();
    expect(history()).toContain('Job b');
  } finally {
    Reflect.deleteProperty(document.documentElement, 'clientWidth');
    Reflect.deleteProperty(document.documentElement, 'clientHeight');
  }
});
