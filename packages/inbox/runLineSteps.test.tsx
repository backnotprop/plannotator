/**
 * The rolling lines under "<agent> is working" (parts/RunSteps.tsx, data/runSteps.ts): what the frames from the
 * Inbox's event stream put on screen. The step before and the step now, the detail under it, the count on the line;
 * a quiet turn says so and its spinner stops, unless a tool is running; the open list; the line left once it is over;
 * and frames merging (a burst, a late frame of an older turn, a new turn).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxRunStep, InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import type { InboxRun } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { RunLine, RunLineAfter } = (hasDom ? await import('./components/RunLine') : {}) as typeof import('./components/RunLine');
const { runSteps, mergeRunSteps, takeRunStepsFrame } = (hasDom ? await import('./data/runSteps') : {}) as typeof import('./data/runSteps');

const T0 = Date.parse('2026-12-14T10:00:00Z');
const LAUNCH = 'lch_01ABCDEFGHJKMNPQRSTVWXYZ00';
const run = { state: 'working', launch_id: LAUNCH, agent: 'claude-code', project: 'ledger', folder: '/work/ledger', since: new Date(T0).toISOString(), again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: null } as InboxRun;

const step = (n: number, label: string, extra: Partial<InboxRunStep> = {}): InboxRunStep => ({ n, label, at: T0 + n * 1000, ...extra });
const turn = (steps: InboxRunStep[], extra: Partial<InboxRunSteps> = {}): InboxRunSteps => ({ launch_id: LAUNCH, turn_at: T0, count: steps.at(-1)?.n ?? 0, steps, heard_at: steps.at(-1)?.at ?? T0, ...extra });

let root: Root | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  if (!hasDom) return;
  setSystemTime(new Date(T0 + 10_000));
  // A first read finds nothing held: the frames below are what the window has.
  globalThis.fetch = (async () => new Response(JSON.stringify({ steps: null }), { headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  runSteps.clear();
  setSystemTime();
});

function render(node: React.ReactNode): HTMLElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}
const frame = (steps: InboxRunSteps) => act(() => takeRunStepsFrame(JSON.stringify(steps)));
const rows = (el: HTMLElement) => [...el.querySelectorAll('.ib-rs-reel .ib-rs-row')].map((r) => `${r.getAttribute('data-s')} ${r.querySelector('.ib-rs-label')!.textContent}`);

test.skipIf(!hasDom)('working: the step before, the step now and its detail; the count joins the line', () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  expect(el.querySelector('[data-run-steps]')).toBeNull();
  frame(turn([step(1, 'Read inbox.css', { end: T0 + 1500 }), step(2, 'Edited inbox.css', { end: T0 + 3000 }), step(3, 'Thinking', { detail: 'Two windows can tick at once.' })]));
  expect(rows(el)).toEqual(['-1 Read inbox.css', '0 Edited inbox.css', '1 Thinking', '2 Two windows can tick at once.']);
  expect(el.querySelector('.ib-run-text')!.textContent).toBe('Claude Code is working · 3 steps');
  // A new step rolls the lines up: the same row moves, keyed by its number.
  const thinking = el.querySelector('.ib-rs-row[data-s="1"]');
  frame(turn([step(3, 'Thinking', { end: T0 + 4000, detail: 'Two windows can tick at once.' }), step(4, 'Ran bun test', { detail: '42 passed so far' })]));
  expect(rows(el)).toEqual(['-1 Edited inbox.css', '0 Thinking', '1 Ran bun test', '2 42 passed so far']);
  expect(el.querySelector('.ib-rs-row[data-s="0"]')).toBe(thinking);
});

test.skipIf(!hasDom)('gone quiet: the detail says for how long and the spinner stops; a tool still running is never quiet', () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  frame(turn([step(1, 'Thinking', { detail: 'Hm.' })]));
  expect(el.querySelector('.ib-run')!.hasAttribute('data-quiet')).toBe(false);
  act(() => setSystemTime(new Date(T0 + 1000 + 4 * 60_000)));
  frame(turn([step(1, 'Thinking', { detail: 'Hm.' })]));
  expect(el.querySelector('.ib-run')!.hasAttribute('data-quiet')).toBe(true);
  expect(rows(el).at(-1)).toBe('2 No activity for 4 min');
  frame(turn([step(1, 'Thinking', { end: T0 + 2000 }), step(2, 'Ran bun test')], { heard_at: T0 + 2000 }));
  expect(el.querySelector('.ib-run')!.hasAttribute('data-quiet')).toBe(false);
});

test.skipIf(!hasDom)('pressing the lines opens every step held, with how many came before; Close steps rolls them back', () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  frame(turn([step(46, 'Read a.ts', { end: T0 + 47_000 }), step(47, 'Ran bun test', { end: T0 + 60_000, failed: true, detail: '3 failed' }), step(48, 'Edited a.ts')], { count: 48 }));
  act(() => (el.querySelector('[data-run-steps-reel]') as HTMLButtonElement).click());
  const list = [...el.querySelectorAll('[data-run-steps-list] li')].map((li) => li.textContent);
  expect(list).toEqual(['45 steps before these', 'Read a.ts1 s', 'Ran bun test3 failed13 s', 'Edited a.tsnow']);
  expect(el.querySelector('[data-run-steps-list] li[data-failed]')!.textContent).toContain('Ran bun test');
  act(() => (el.querySelector('[data-run-steps-close]') as HTMLButtonElement).click());
  expect(el.querySelector('[data-run-steps-reel]')).not.toBeNull();
});

test.skipIf(!hasDom)('over: no reel on the line; under the reply, how long it worked and how many steps, opening the same list', () => {
  frame(turn([step(1, 'Read a.ts', { end: T0 + 2000 }), step(2, 'Edited a.ts', { end: T0 + 24 * 60_000 })], { ended_at: T0 + 24 * 60_000 }));
  const el = render(<RunLineAfter launchId={LAUNCH} agent="claude-code" />);
  const done = el.querySelector('[data-run-steps-done] button')!;
  expect(done.textContent).toBe('Claude Code worked for 24 min · 2 steps');
  act(() => (done as HTMLButtonElement).click());
  expect(el.querySelectorAll('[data-run-steps-list] li')).toHaveLength(2);
});

test.skipIf(!hasDom)('a launch on a linked computer reads nothing here and shows the line without steps', () => {
  let asked = 0;
  globalThis.fetch = (async () => {
    asked += 1;
    return new Response('{}');
  }) as unknown as typeof fetch;
  const el = render(<RunLine run={run} canOpen={false} machine="mac-mini" onChanged={() => {}} />);
  expect(asked).toBe(0);
  expect(el.querySelector('[data-run-steps]')).toBeNull();
});

test.skipIf(!hasDom)('frames merge: a burst adds up, a late frame of an older turn changes nothing, a new turn starts over', () => {
  const a = turn([step(1, 'A', { end: T0 + 1500 }), step(2, 'B')]);
  const b = turn([step(2, 'B', { end: T0 + 2500 }), step(3, 'C')]);
  const merged = mergeRunSteps(a, b);
  expect(merged.steps.map((s) => s.label)).toEqual(['A', 'B', 'C']);
  expect(merged.steps[1]!.end).toBe(T0 + 2500);
  expect(mergeRunSteps(merged, { ...a, turn_at: T0 - 1 })).toBe(merged);
  const next = turn([step(1, 'D')], { turn_at: T0 + 60_000 });
  expect(mergeRunSteps(merged, next).steps.map((s) => s.label)).toEqual(['D']);
});

test.skipIf(!hasDom)('a window whose clock runs ahead of the Inbox’s (a phone’s): never quiet from that alone, and quiet after real silence', () => {
  setSystemTime(new Date(T0 + 5 * 60_000));
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  // Heard at the Inbox's T0+1 s, arriving at this window's T0+5 min 0.2 s.
  act(() => takeRunStepsFrame(JSON.stringify(turn([step(1, 'Thinking', { detail: 'Hm.' })])), T0 + 5 * 60_000 + 200));
  expect(el.querySelector('.ib-run')!.hasAttribute('data-quiet')).toBe(false);
  expect(rows(el).at(-1)).toBe('2 Hm.');
  act(() => setSystemTime(new Date(T0 + 8 * 60_000)));
  frame(turn([step(1, 'Thinking', { detail: 'Hm.' })]));
  expect(rows(el).at(-1)).toBe('2 No activity for 3 min');
});
