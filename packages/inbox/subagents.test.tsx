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

const hasDom = typeof document !== 'undefined';
const { Subagents, nestedSubagents } = (hasDom ? await import('./parts/Subagents') : {}) as typeof import('./parts/Subagents');
const { setSubagentsSwitch, takeSubagentsFrame } = (hasDom ? await import('./data/subagents') : {}) as typeof import('./data/subagents');

const one = (id: string, state: InboxSubagentView['state'], more: Partial<InboxSubagentView> = {}): InboxSubagentView => ({ key: `s1.${id}`, session: 's1', id, name: `Job ${id}`, state, started_at: 1_000, ...(state === 'working' || state === 'paused' ? {} : { ended_at: 61_000 }), steps: 1, ...more });

const originalFetch = globalThis.fetch;
let draws = 0;
let root: Root | null = null;
let host: HTMLElement | null = null;
let asked: string[] = [];
let answer: InboxSubagentView[] = [];
let openStep: object = {};
beforeEach(() => {
  if (!hasDom) return;
  asked = [];
  openStep = { n: 1, label: 'Read sync.ts', at: 1_500, end: 2_000 };
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    const open = new URL(url, 'http://inbox').searchParams.get('open');
    return Response.json({ subagents: answer, now: 61_000 + asked.length, open: open ? { launch_id: open, turn_at: 1_000, heard_at: 2_000, count: 1, steps: [openStep] } : null });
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
async function show() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Profiler id="subagents" onRender={() => draws++}><Subagents threadId="msg_A" place="thread" /></Profiler>));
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
  expect(el.querySelector('.ib-sub-sum')!.textContent).toBe('1 subagent working · 1 paused · 8 finished');
  expect(el.querySelectorAll('[data-subagent]').length).toBe(0);
  await press(el.querySelector('.ib-sub-sum')!);
  // The finished ones past five wait behind "Show all".
  expect(el.querySelectorAll('[data-subagent]').length).toBe(7);
  expect(el.querySelector('[data-subagent="a1"] .ib-sub-doing')!.textContent).toBe('Ran bun test · 12 pass');
  await press(el.querySelector('.ib-sub-more')!);
  expect(el.querySelectorAll('[data-subagent]').length).toBe(10);

  expect(asked.some((url) => url.includes('open='))).toBe(false);
  await press(el.querySelector('[data-subagent="a1"] .ib-sub-row')!);
  expect(asked.at(-1)).toContain('open=s1.a1');
  expect(el.querySelector('[data-subagent="a1"] .ib-rsl-list')!.textContent).toContain('Read sync.ts');

  const before = asked.length;
  act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_B' })));
  await settle();
  expect(asked.length).toBe(before);
  act(() => takeSubagentsFrame(JSON.stringify({ thread_id: 'msg_A' })));
  await settle();
  expect(asked.length).toBe(before + 1);
});

test.if(hasDom)('a hundred at work: the same answer draws nothing, nor does a step while only the line shows', async () => {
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
  // Open, the steps show; the same ones again draw nothing.
  await press(el.querySelector('.ib-sub-sum')!);
  expect(el.querySelector('.ib-sub-doing')!.textContent).toBe('Ran bun test');
  draws = 0;
  await frame();
  expect(draws).toBe(0);
  answer = [...crew('Ran bun test').slice(1), one('a0', 'done')];
  await frame();
  expect(draws).toBe(1);
  expect(el.querySelector('.ib-sub-sum')!.textContent).toBe('99 subagents paused · 1 finished');
});

test.if(hasDom)('a paused one’s last step reads as cut off, not as going on now', async () => {
  setSubagentsSwitch(true);
  answer = [one('a1', 'paused')];
  openStep = { n: 1, label: 'Ran bun test', at: 1_500 };
  const el = await show();
  await press(el.querySelector('.ib-sub-sum')!);
  await press(el.querySelector('.ib-sub-row')!);
  expect(el.querySelector('.ib-rsl-list')!.textContent).toBe('Ran bun test1 s');
  expect(el.querySelector('.ib-sub-row i')!.textContent).toBe('');
});

test.if(hasDom)('a subagent’s own subagents follow it, and a loop of parents loses none', () => {
  const rows = nestedSubagents([one('a', 'working'), one('b', 'working'), one('c', 'working', { parent: 's1.a' }), one('x', 'done', { parent: 's1.y' }), one('y', 'done', { parent: 's1.x' })]);
  expect(rows.map(({ one, depth }) => `${one.id}${depth}`)).toEqual(['a0', 'c1', 'b0', 'x0', 'y1']);
});
