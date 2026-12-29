/**
 * The live action and history (parts/WorkLine.tsx, parts/RunSteps.tsx, data/runSteps.ts).
 * One phrase and count on the line, original labels and details a press away,
 * silence and completion, and frames merging across turns and linked computers.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient } from '@tanstack/react-query';
import type { InboxRunStep, InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import type { InboxRun } from '@plannotator/core/inbox-types';
import type { MachineView } from './api';
import { expectFocusNotOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { RunLine, RunLineAfter } = (hasDom ? await import('./components/RunLine') : {}) as typeof import('./components/RunLine');
const { hearMachines, resetMachineStates } = (hasDom ? await import('./data/machineStates') : {}) as typeof import('./data/machineStates');
const { runSteps, mergeRunSteps, takeRunStepsFrame } = (hasDom ? await import('./data/runSteps') : {}) as typeof import('./data/runSteps');
const { setSelfMachine } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');

const T0 = Date.parse('2026-12-14T10:00:00Z');
const LAUNCH = 'lch_01ABCDEFGHJKMNPQRSTVWXYZ00';
const run = { state: 'working', launch_id: LAUNCH, agent: 'claude-code', project: 'ledger', folder: '/work/ledger', since: new Date(T0).toISOString(), again: false, stopped_by_person: false, cause: null, untrusted: false, attach_command: null } as InboxRun;

const step = (n: number, label: string, extra: Partial<InboxRunStep> = {}): InboxRunStep => ({ n, label, at: T0 + n * 1000, ...extra });
const turn = (steps: InboxRunStep[], extra: Partial<InboxRunSteps> = {}): InboxRunSteps => ({ launch_id: LAUNCH, turn_at: T0, count: steps.at(-1)?.n ?? 0, steps, heard_at: steps.at(-1)?.at ?? T0, ...extra });

const originalFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  if (!hasDom) return;
  setSystemTime(new Date(T0 + 10_000));
  // Base UI measures the trigger against the viewport, both zero-sized in happy-dom.
  Object.defineProperties(document.documentElement, {
    clientWidth: { configurable: true, value: 800 },
    clientHeight: { configurable: true, value: 600 },
  });
  // A first read finds nothing held: the frames below are what the window has.
  globalThis.fetch = (async () => new Response(JSON.stringify({ steps: null }), { headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  globalThis.fetch = originalFetch;
  Reflect.deleteProperty(document.documentElement, 'clientWidth');
  Reflect.deleteProperty(document.documentElement, 'clientHeight');
  root = null;
  host = null;
  runSteps.clear();
  resetMachineStates();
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
const phrase = (el: HTMLElement) => el.querySelector('.ib-work-current')?.textContent;
const meta = (el: HTMLElement) => el.querySelector('.ib-work-meta')?.textContent;
const newest = (el: HTMLElement) => el.querySelector('[data-run-steps-reel]')?.getAttribute('aria-description');

test.skipIf(!hasDom)('a burst shows only the newest action, without its command or output', () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  expect(el.querySelector('[data-run-steps]')).toBeNull();
  frame(turn([step(1, 'Read inbox.css'), step(2, 'Edited inbox.css'), step(3, 'Ran bun test', { detail: '42 passed so far' })]));
  expect(phrase(el)).toBe('Running the tests');
  expect(meta(el)).toMatch(/^\d+ (s|min)$/);
  expect(el.textContent).not.toContain('bun test');
  expect(el.textContent).not.toContain('42 passed');
});

test.skipIf(!hasDom)('adding output to the current action leaves its visible words in place', () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  frame(turn([step(1, 'Ran bun test')]));
  const action = el.querySelector('.ib-work-current');
  frame(turn([step(1, 'Ran bun test', { detail: '42 passed so far' })]));
  expect(el.querySelector('.ib-work-current')).toBe(action);
  expect(el.querySelector('.ib-work-previous')).toBeNull();
  expect(phrase(el)).toBe('Running the tests');
});

test.skipIf(!hasDom)('a silent turn (the Inbox’s rule, inbox-run-line.ts): the line says so beside its steps, and the reel keeps its last step', () => {
  setSystemTime(new Date(T0 + 12 * 60_000 + 500));
  const silent = { ...run, silent: true, silent_since: new Date(T0 + 1000).toISOString() } as InboxRun;
  const el = render(<RunLine run={silent} canOpen={false} onChanged={() => {}} />);
  act(() => takeRunStepsFrame(JSON.stringify(turn([step(1, 'Thinking', { detail: 'Hm.' })])), T0 + 1200));
  expect(meta(el)).toBe('12 min');
  expect(el.querySelector('[data-run-silent]')?.textContent).toBe('no output for 11 min');
  expect(phrase(el)).toBe('Thinking');
});

/** A real press: Base UI's Popover opens and closes on the pointer and the click together. */
async function press(target: Element) {
  if (target instanceof HTMLButtonElement) target.getBoundingClientRect = () => new DOMRect(50, 50, 120, 24);
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    (target as HTMLElement).click();
  });
}
const pop = () => document.querySelector<HTMLElement>('[data-run-steps-pop]');
const escape = () => act(async () => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));

test.skipIf(!hasDom)("an agent that keeps its own checklist (Antigravity's update_steps) shows it in the popover, in its order", async () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  frame(turn([step(1, 'Read a.ts')], { plan: [{ content: 'Read the notes', status: 'completed' }, { content: 'Fix the upload', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }] }));
  await press(el.querySelector<HTMLButtonElement>('[data-run-steps-reel]')!);
  const rows = [...pop()!.querySelectorAll('[data-work-plan] li')].map((li) => [li.textContent, li.getAttribute('data-step-status')]);
  expect(rows).toEqual([['Read the notes', 'done'], ['Fix the upload', 'doing'], ['Run the tests', 'todo']]);
  await escape();
});

test.skipIf(!hasDom)('pressing the lines opens every step held in a popover on the line, never a panel under it; the lines close it again, and so does Escape', async () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  frame(turn([step(46, 'Read a.ts', { end: T0 + 47_000 }), step(47, 'Ran bun test', { end: T0 + 60_000, failed: true, detail: '3 failed' }), step(48, 'Edited a.ts')], { count: 48 }));
  const reel = el.querySelector<HTMLButtonElement>('[data-run-steps-reel]')!;
  await press(reel);
  // The list is in the popover, outside the run line: nothing is added below the messages.
  expect(pop()).not.toBeNull();
  expect(el.querySelector('[data-run-steps-list]')).toBeNull();
  expect(reel.getAttribute('aria-expanded')).toBe('true');
  // The reel stays where it was, the control that closes it.
  expect(el.querySelector('[data-run-steps-reel]')).toBe(reel);
  const list = [...pop()!.querySelectorAll('[data-run-steps-list] li')].map((li) => li.textContent);
  expect(list).toEqual(['45 steps before these', 'Read a.ts1 s', 'Ran bun test3 failed13 s']);
  expect(pop()!.querySelector('[data-work-now]')!.textContent).toContain('Edited a.ts');
  expect(pop()!.querySelector('li[data-failed]')!.textContent).toContain('Ran bun test');
  await press(reel);
  expect(pop()).toBeNull();
  expect(reel.getAttribute('aria-expanded')).toBe('false');
  await press(reel);
  expect(pop()).not.toBeNull();
  await escape();
  expect(pop()).toBeNull();
});

test.skipIf(!hasDom)('when the reel scrolls out of view the list closes without refocusing it, and one press reopens it', async () => {
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  frame(turn([step(1, 'Read a.ts')]));
  const reel = el.querySelector<HTMLButtonElement>('[data-run-steps-reel]')!;
  await press(reel);
  const scrollTo = (top: number) => act(async () => {
    reel.getBoundingClientRect = () => new DOMRect(50, top, 120, 24);
    window.dispatchEvent(new Event('scroll'));
  });
  pop()!.focus();
  await scrollTo(-12);
  expect(pop()).not.toBeNull();
  await scrollTo(-30);
  expect(reel.getAttribute('aria-expanded')).toBe('false');
  expect(pop()).toBeNull();
  expectFocusNotOn(reel);
  await press(reel);
  expect(pop()).not.toBeNull();
});

test.skipIf(!hasDom)('over: no reel on the line; under the reply, how long it worked and how many steps, opening the same list in place; the line, Escape or a press outside closes it', async () => {
  frame(turn([step(1, 'Read a.ts', { end: T0 + 2000 }), step(2, 'Edited a.ts', { end: T0 + 24 * 60_000 })], { ended_at: T0 + 24 * 60_000 }));
  const el = render(
    <>
      <p data-elsewhere="">A message</p>
      <RunLineAfter launchId={LAUNCH} agent="claude-code" />
    </>,
  );
  const done = el.querySelector<HTMLButtonElement>('[data-run-steps-done] button')!;
  expect(done.textContent).toBe('Claude Code worked for 24 min · 2 steps');
  await press(done);
  expect(pop()!.querySelectorAll('[data-run-steps-list] li')).toHaveLength(2);
  expect(el.querySelector('[data-run-steps-done] [data-run-steps-list]')).toBeNull();
  // The same line closes it.
  await press(done);
  expect(pop()).toBeNull();
  await press(done);
  await escape();
  expect(pop()).toBeNull();
  await press(done);
  expect(pop()).not.toBeNull();
  await press(el.querySelector('[data-elsewhere]')!);
  expect(pop()).toBeNull();
});

// ── A launch on a linked computer: the same lines, read there (mark `run-steps`). ──

const SELF = 'ibx_01JSEFH0000000000000000000';
const MINI = 'ibx_01JM1N10000000000000000000';
const OLD = 'ibx_01J0D000000000000000000000';
/** The merged list names Mac mini (with the mark) and an older linked machine (without it). */
const linkMachines = () =>
  act(() =>
    setSelfMachine(SELF, [
      { id: SELF, self: true, name: 'MacBook' },
      { id: MINI, name: 'Mac mini', marks: ['run-steps'], list_cursor: 1, state: 'online' },
      { id: OLD, name: 'Old iMac', marks: ['linked-reads'], list_cursor: 1, state: 'online' },
    ]),
  );
/** Every request the window makes, and its answers: a linked machine's first read finds `held` there. */
function recordRequests(held: InboxRunSteps | null) {
  const asked: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = url.includes('/steps-watch') ? { ok: true } : { steps: url.includes(`/m/${MINI}/`) ? held : null };
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return asked;
}
/** The window's watch reports, in order: each is the tab's whole set. */
const watches = (asked: { url: string; body: unknown }[]) => asked.filter((a) => a.url === '/api/inbox/machines/steps-watch').map((a) => (a.body as { watch: unknown[] }).watch);
/** A report waits for the lines a thread opens together. */
const settle = () => act(async () => void (await new Promise((go) => setTimeout(go, 5))));

test.skipIf(!hasDom)('a working agent on a linked computer: read there, its frames asked for while the line shows and never after, drawn as this computer’s are', async () => {
  linkMachines();
  const asked = recordRequests(turn([step(1, 'Read inbox.css', { end: T0 + 1500 }), step(2, 'Thinking')]));
  const el = render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
  await settle();
  // The first read goes to Mac mini through the forward, and its steps are on the line.
  expect(asked[0]!.url).toBe(`/api/inbox/m/${MINI}/launch/${LAUNCH}/steps`);
  expect(phrase(el)).toBe('Thinking');
  // The window names this launch, once, so the Inbox has Mac mini send its frames.
  expect(watches(asked)).toEqual([[{ machine: MINI, launch_id: LAUNCH }]]);
  // A frame of Mac mini's launch moves the line; a frame of this computer's launch with the same id does not.
  frame({ ...turn([step(2, 'Thinking', { end: T0 + 3000 }), step(3, 'Ran bun test', { detail: '42 passed so far' })]), machine: MINI } as InboxRunSteps);
  expect(newest(el)).toContain('Running the tests');
  expect(meta(el)).toMatch(/^\d+ (s|min)$/);
  frame(turn([step(9, 'A step on this computer')]));
  expect(newest(el)).toContain('Running the tests');
  // The thread closes: the window says it shows none.
  act(() => root!.unmount());
  root = null;
  await settle();
  expect(watches(asked)).toEqual([[{ machine: MINI, launch_id: LAUNCH }], []]);
});

test.skipIf(!hasDom)('a linked computer’s clock: its step’s time counts from that computer’s clock, not this one’s nor this Inbox’s', () => {
  linkMachines();
  recordRequests(null);
  setSystemTime(new Date(T0 + 5 * 60_000));
  const el = render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
  // This Inbox's own frame arrives as it was heard: its clock is this window's.
  act(() => takeRunStepsFrame(JSON.stringify(turn([step(300, 'Local')], { launch_id: 'lch_01ABCDEFGHJKMNPQRSTVWXYZ99' })), T0 + 300_000));
  // Mac mini's step began at its 1 s, heard there then, arriving here at this window's 5 min: its clock is behind.
  act(() => takeRunStepsFrame(JSON.stringify({ ...turn([step(1, 'Ran bun test')]), machine: MINI }), T0 + 5 * 60_000));
  expect(meta(el)).toContain('1 s');
  act(() => setSystemTime(new Date(T0 + 8 * 60_000)));
  frame({ ...turn([step(1, 'Ran bun test')]), machine: MINI } as InboxRunSteps);
  expect(meta(el)).toContain('3 min');
});

test.skipIf(!hasDom)('the turn over on a linked computer: under the reply, read there once, and no frames asked for', async () => {
  linkMachines();
  const asked = recordRequests(turn([step(1, 'Read a.ts', { end: T0 + 2000 }), step(2, 'Edited a.ts', { end: T0 + 24 * 60_000 })], { ended_at: T0 + 24 * 60_000 }));
  const el = render(<RunLineAfter launchId={LAUNCH} agent="claude-code" machine={MINI} />);
  await settle();
  expect(el.querySelector('[data-run-steps-done] button')!.textContent).toBe('Claude Code worked for 24 min · 2 steps');
  expect(asked.map((a) => a.url)).toEqual([`/api/inbox/m/${MINI}/launch/${LAUNCH}/steps`]);
});

test.skipIf(!hasDom)('a linked computer away and back mid-turn: the steps it took meanwhile, never sent here, are read when it returns', async () => {
  linkMachines();
  recordRequests(turn([step(1, 'Read a.ts')]));
  const el = render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
  await settle();
  expect(phrase(el)).toBe('Reading a.ts');
  const asked = recordRequests(turn([step(1, 'Read a.ts', { end: T0 + 2000 }), step(2, 'Edited a.ts', { end: T0 + 3000 }), step(3, 'Ran bun test')]));
  const client = new QueryClient();
  const heard = (mini: string, old: string) => act(() => void hearMachines(client, [{ id: MINI, self: false, state: mini }, { id: OLD, self: false, state: old }] as MachineView[]));
  heard('offline', 'offline');
  heard('offline', 'online');
  await settle();
  expect(asked).toEqual([]);
  heard('online', 'online');
  await settle();
  expect(newest(el)).toContain('Running the tests');
  expect(meta(el)).toMatch(/^\d+ (s|min)$/);
  expect(asked.map((a) => a.url)).toEqual([`/api/inbox/m/${MINI}/launch/${LAUNCH}/steps`]);
});

test.skipIf(!hasDom)('the end of a linked computer’s turn never reached this window: the line under the reply reads it there, and hears it if it is still to come', async () => {
  linkMachines();
  recordRequests(turn([step(1, 'Read a.ts')]));
  const el = render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
  await settle();
  // The thread says the agent rests before its turn's end is here: that computer still has the turn open when asked.
  const asked = recordRequests(turn([step(1, 'Read a.ts')]));
  act(() => root!.render(<RunLineAfter launchId={LAUNCH} agent="claude-code" machine={MINI} />));
  await settle();
  expect(asked.filter((a) => a.url.endsWith(`/launch/${LAUNCH}/steps`))).toHaveLength(1);
  expect(el.querySelector('[data-run-steps-done]')).toBeNull();
  // The window never said it stopped showing the launch, so the turn's end still comes as a frame; only then does it stop.
  expect(watches(asked)).toEqual([]);
  frame({ ...turn([step(1, 'Read a.ts', { end: T0 + 60_000 })], { ended_at: T0 + 60_000 }), machine: MINI } as InboxRunSteps);
  await settle();
  expect(el.querySelector('[data-run-steps-done] button')!.textContent).toBe('Claude Code worked for 1 min · 1 step');
  expect(watches(asked)).toEqual([[]]);
});

test.skipIf(!hasDom)('an older linked computer, or one not listed yet: nothing is asked of it, the line shows without steps, and nothing says why', async () => {
  linkMachines();
  const asked = recordRequests(null);
  const el = render(
    <>
      <RunLine run={run} canOpen={false} machine={OLD} onChanged={() => {}} />
      <RunLine run={run} canOpen={false} machine="ibx_01JN0TH1STED00000000000000" onChanged={() => {}} />
      <RunLineAfter launchId={LAUNCH} agent="claude-code" machine={OLD} />
    </>,
  );
  await settle();
  expect(asked).toEqual([]);
  // A frame that names it anyway draws nothing.
  frame({ ...turn([step(1, 'Read a.ts')]), machine: OLD } as InboxRunSteps);
  expect(el.querySelector('[data-run-steps]')).toBeNull();
  expect(el.querySelector('[data-run-steps-done]')).toBeNull();
  expect([...el.querySelectorAll('.ib-work-current')].map((t) => t.textContent)).toEqual(['Claude Code is working', 'Claude Code is working']);
  // Updated: its list says the mark, and the line reads it there.
  act(() => setSelfMachine(SELF, [{ id: SELF, self: true, name: 'MacBook' }, { id: OLD, name: 'Old iMac', marks: ['run-steps'], list_cursor: 2, state: 'online' }]));
  await settle();
  expect(asked.map((a) => a.url)).toContain(`/api/inbox/m/${OLD}/launch/${LAUNCH}/steps`);
});

test.skipIf(!hasDom)('frames merge: a burst adds up, a late frame of an older turn changes nothing, a new turn starts over', () => {
  const a = turn([step(1, 'A', { end: T0 + 1500 }), step(2, 'B')]);
  const b = turn([step(2, 'B', { end: T0 + 2500 }), step(3, 'C')]);
  const merged = mergeRunSteps(a, b);
  expect(merged.steps.map((s) => s.label)).toEqual(['A', 'B', 'C']);
  expect(merged.steps[1]!.end).toBe(T0 + 2500);
  expect(mergeRunSteps(merged, { ...a, turn_at: T0 - 1 })).toBe(merged);
  // An answer older than a frame already taken does not reopen a step or clear its failure.
  const ended = mergeRunSteps(merged, turn([step(2, 'B', { end: T0 + 2500, failed: true })], { heard_at: T0 + 5000 }));
  expect(mergeRunSteps(ended, turn([step(2, 'B')], { heard_at: T0 + 4000 })).steps[1]).toMatchObject({ end: T0 + 2500, failed: true });
  const next = turn([step(1, 'D')], { turn_at: T0 + 60_000 });
  expect(mergeRunSteps(merged, next).steps.map((s) => s.label)).toEqual(['D']);
  // A frame carries the agent's checklist only when it changed: one without it keeps the last, a new turn has none.
  const plan = [{ content: 'Cap the delay', status: 'in_progress' as const }];
  const planned = mergeRunSteps(merged, turn([step(3, 'C', { end: T0 + 3000 })], { heard_at: T0 + 6000, plan }));
  expect(mergeRunSteps(planned, turn([step(4, 'E')], { heard_at: T0 + 7000 })).plan).toEqual(plan);
  expect(mergeRunSteps(planned, next).plan).toBeUndefined();
});

test.skipIf(!hasDom)('a window whose clock runs ahead of the Inbox’s (a phone’s): a step’s clock counts from the Inbox’s time, not the window’s', () => {
  setSystemTime(new Date(T0 + 5 * 60_000));
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  // Heard at the Inbox's T0+1 s (the step's start), arriving at this window's T0+5 min 0.2 s.
  act(() => takeRunStepsFrame(JSON.stringify(turn([step(1, 'Ran bun test')])), T0 + 5 * 60_000 + 200));
  expect(meta(el)).toContain('1 s');
  act(() => setSystemTime(new Date(T0 + 8 * 60_000)));
  frame(turn([step(1, 'Ran bun test')]));
  expect(meta(el)).toContain('3 min');
});

test.skipIf(!hasDom)('reopening a linked thread shows the turn completed while it was closed', async () => {
  linkMachines();
  recordRequests(turn([step(1, 'First turn', { end: T0 + 2000 })], { ended_at: T0 + 2000 }));
  const summary = <RunLineAfter launchId={LAUNCH} agent="claude-code" machine={MINI} />;
  const el = render(summary);
  await settle();
  expect(el.textContent).toContain('1 step');
  act(() => root!.render(null));
  await settle();
  recordRequests(turn([
    step(1, 'Second turn', { at: T0 + 4000, end: T0 + 5000 }),
    step(2, 'Edited a.ts', { at: T0 + 5000, end: T0 + 6000 }),
  ], { turn_at: T0 + 3000, ended_at: T0 + 6000 }));
  act(() => root!.render(summary));
  await settle();
  expect(el.textContent).toContain('2 steps');
});

test.skipIf(!hasDom)('reconnecting the window only reads linked steps still on screen', async () => {
  const { runStepsReconnected } = await import('./data/runSteps');
  const current = 'lch_01ABCDEFGHJKMNPQRSTVWXYZ99';
  linkMachines();
  recordRequests(null);
  const el = render(<RunLineAfter launchId={LAUNCH} agent="claude-code" machine={MINI} />);
  await settle();
  act(() => root!.render(<RunLineAfter launchId={current} agent="claude-code" machine={MINI} />));
  await settle();
  const asked = recordRequests(turn([step(1, 'Current turn', { end: T0 + 2000 })], {
    launch_id: current, ended_at: T0 + 2000,
  }));
  act(() => runStepsReconnected());
  await settle();
  expect(el.textContent).toContain('1 step');
  expect(asked.filter((a) => a.url.endsWith('/steps')).map((a) => a.url)).toEqual([
    `/api/inbox/m/${MINI}/launch/${current}/steps`,
  ]);
});

test.skipIf(!hasDom)('a linked agent’s next reply never carries the last turn’s line: not when this window missed the turn, nor when its steps cannot be read', async () => {
  linkMachines();
  const after = (reply: string) => <RunLineAfter key={reply} reply={reply} launchId={LAUNCH} agent="claude-code" machine={MINI} />;
  const first = turn([step(1, 'First turn', { end: T0 + 2000 })], { ended_at: T0 + 2000 });
  recordRequests(first);
  const el = render(after('msg_1'));
  await settle();
  expect(el.textContent).toContain('1 step');
  // A whole turn passed unseen, and its reply takes the line's place.
  recordRequests(turn([step(1, 'A', { at: T0 + 4000, end: T0 + 5000 }), step(2, 'B', { at: T0 + 5000, end: T0 + 6000 })], { turn_at: T0 + 3000, ended_at: T0 + 6000 }));
  act(() => root!.render(after('msg_2')));
  await settle();
  expect(el.textContent).toContain('2 steps');
  // The next turn is seen under way, but that computer answers nothing: its reply has no line, never the last turn's.
  globalThis.fetch = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
  act(() => root!.render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />));
  await settle();
  act(() => root!.render(after('msg_3')));
  await settle();
  expect(el.querySelector('[data-run-steps-done]')).toBeNull();
});

test.skipIf(!hasDom)('the steps a linked computer sends as it begins to watch fill the list, and say nothing of its clock', async () => {
  linkMachines();
  recordRequests(null);
  setSystemTime(new Date(T0 + 5 * 60_000));
  const el = render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
  // Last heard there at its 2 s, sent at its 5 min: taken for a clock's difference, the step would show no time at all.
  act(() => takeRunStepsFrame(JSON.stringify({ ...turn([step(1, 'Read a.ts', { end: T0 + 2000 }), step(2, 'Ran bun test')]), machine: MINI, whole: true }), T0 + 5 * 60_000));
  expect(phrase(el)).toBe('Running the tests');
  expect(meta(el)).toContain('5 min');
});

test.skipIf(!hasDom)('each report of what the tab shows says when, later than the one before', async () => {
  linkMachines();
  const asked = recordRequests(null);
  render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
  await settle();
  act(() => root!.render(null));
  await settle();
  const stamps = asked.filter((a) => a.url.endsWith('/steps-watch')).map((a) => (a.body as { at: number }).at);
  expect(stamps).toHaveLength(2);
  expect(stamps[1]!).toBeGreaterThan(stamps[0]!);
});

test.skipIf(!hasDom)('this computer’s own launch after the window’s stream dropped: read again when its line next shows, not before', async () => {
  const { runStepsReconnected } = await import('./data/runSteps');
  recordRequests(null);
  const el = render(<RunLine run={run} canOpen={false} onChanged={() => {}} />);
  await settle();
  frame(turn([step(1, 'Read a.ts')]));
  act(() => root!.render(null));
  await settle();
  const asked = recordRequests(null);
  act(() => runStepsReconnected());
  await settle();
  expect(asked).toEqual([]);
  act(() => root!.render(<RunLine run={run} canOpen={false} onChanged={() => {}} />));
  await settle();
  expect(asked.map((a) => a.url)).toEqual([`/api/inbox/launch/${LAUNCH}/steps`]);
  // What was held may miss steps: nothing of it is drawn until the Inbox answers.
  expect(el.querySelector('[data-run-steps]')).toBeNull();
});

test.skipIf(!hasDom)('a delayed linked snapshot for the previous reply cannot fill the new reply after its read fails', async () => {
  linkMachines();
  const after = (reply: string) => <RunLineAfter key={reply} reply={reply} launchId={LAUNCH} agent="claude-code" machine={MINI} />;
  const pending = Promise.withResolvers<Response>();
  globalThis.fetch = (() => pending.promise) as unknown as typeof fetch;
  const el = render(after('msg_1'));
  let reads = 0;
  globalThis.fetch = (async () => {
    reads++;
    return new Response('{}', { status: 503 });
  }) as unknown as typeof fetch;
  act(() => root!.render(after('msg_2')));
  await settle();
  expect(reads).toBe(1);
  pending.resolve(Response.json({ steps: turn([step(1, 'First turn')], { ended_at: T0 + 2000 }) }));
  await settle();
  expect(el.querySelector('[data-run-steps-done]')?.textContent ?? '').toBe('');
});

test.skipIf(!hasDom)('a slower first read does not replace newer detail in a linked watch snapshot', async () => {
  linkMachines();
  const pending = Promise.withResolvers<Response>();
  globalThis.fetch = ((url: RequestInfo | URL) =>
    String(url).endsWith('/steps') ? pending.promise : Promise.resolve(Response.json({ ok: true }))) as unknown as typeof fetch;
  const el = render(<RunLine run={run} machine={MINI} canOpen={false} onChanged={() => {}} />);
  await settle();
  frame({ ...turn([step(1, 'Thinking', { detail: 'New sentence.' })], { heard_at: T0 + 3000 }), machine: MINI, whole: true } as InboxRunSteps);
  await press(el.querySelector('[data-run-steps-reel]')!);
  expect(pop()?.textContent).toContain('New sentence.');
  pending.resolve(Response.json({ steps: turn([step(1, 'Thinking', { detail: 'Old sentence.' })]) }));
  await settle();
  expect(pop()?.textContent).toContain('New sentence.');
});

test.skipIf(!hasDom)('the thread closed while the Inbox could not be told: the empty set is said again once the window’s stream is back', async () => {
  const { runStepsReconnected } = await import('./data/runSteps');
  linkMachines();
  recordRequests(null);
  render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
  await settle();
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  act(() => root!.render(null));
  await settle();
  const asked = recordRequests(null);
  act(() => runStepsReconnected());
  await settle();
  expect(watches(asked)).toEqual([[]]);
  // Taken now: the next time the stream comes back there is nothing to say.
  act(() => runStepsReconnected());
  await settle();
  expect(watches(asked)).toEqual([[]]);
});

test.skipIf(!hasDom)('a linked watch stops while hidden or offscreen and resumes on the newest action', async () => {
  linkMachines();
  const asked = recordRequests(turn([step(1, 'Read inbox.css')]));
  const hidden = Object.getOwnPropertyDescriptor(document, 'hidden');
  const observer = globalThis.IntersectionObserver;
  let intersect!: (inside: boolean) => void;
  let away = false;
  try {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => away });
    globalThis.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = (isIntersecting) => callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    const el = render(<RunLine run={run} canOpen={false} machine={MINI} onChanged={() => {}} />);
    await settle();
    expect(phrase(el)).toBe('Reading inbox.css');
    act(() => intersect(false));
    await settle();
    expect(watches(asked)).toEqual([[{ machine: MINI, launch_id: LAUNCH }], []]);
    away = true;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      intersect(true);
    });
    await settle();
    expect(watches(asked)).toHaveLength(2);
    const resumed = recordRequests(turn([step(2, 'Ran bun test')]));
    away = false;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(watches(resumed)).toEqual([[{ machine: MINI, launch_id: LAUNCH }]]);
    expect(phrase(el)).toBe('Running the tests');
    expect(el.querySelector('.ib-work-previous')).toBeNull();
  } finally {
    globalThis.IntersectionObserver = observer;
    if (hidden) Object.defineProperty(document, 'hidden', hidden);
    else Reflect.deleteProperty(document, 'hidden');
  }
});

test.skipIf(!hasDom)('a linked Codex wait names only its own group, keeps Stop and never sends a second retry from the window', async () => {
  const { setCodexAccount, readLinkedUsage } = await import('./usageReads');
  const machine = 'ibx_01ABCDEFGHJKMNPQRSTVWXYZ00';
  const at = new Date(T0 + 3600000).toISOString();
  const usage = { state: 'signed_in' as const, kind: 'chatgpt' as const, plan: 'Plus', limits: [{ window_mins: 300, used_percent: 100, resets_at: at }], resets: { available: 2, use_by: null } };
  const calls: string[] = [];
  await readLinkedUsage([{ id: machine, name: 'Mini' }]);
  setCodexAccount(machine, usage);
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return Response.json({ outcome: 'reset', account: usage });
  }) as unknown as typeof fetch;
  const paused: InboxRun = { ...run, agent: 'codex', state: 'waiting_limit', usage_limit: 'codex', waiting_agents: 13, limit_wait: { id: 'pause', host: 'codex', since: run.since!, resets_at: at } };
  const el = render(<RunLine run={paused} machine={machine} machineName="Mini" canOpen={false} onChanged={() => {}} />);
  expect(el.querySelector('[data-run-stop]')).not.toBeNull();
  expect(el.querySelector('[data-run-retry]')).not.toBeNull();
  expect(el.querySelector('.ib-run-spin')).toBeNull();
  const press = el.querySelector<HTMLButtonElement>('[data-limit-reset-use]')!;
  expect(press.textContent).toContain('13 agents');
  await act(async () => { press.click(); });
  expect(calls.filter(url => url.includes(machine + '/codex-reset'))).toHaveLength(1);
  expect(calls.some(url => url.endsWith('/retry'))).toBe(false);
  await act(async () => { await readLinkedUsage([]); });
});

test.skipIf(!hasDom)('Claude in Rex offers Try again once the weekly limit is back', () => {
  const view = (time: number) => {
    const paused: InboxRun = { ...run, state: 'waiting_limit', agent: 'claude-code', usage_limit: 'claude-code', rex: { line: 'Rex', stops: true },
      limit_wait: { id: 'weekly', host: 'claude-code', since: run.since!, resets_at: new Date(time).toISOString() } };
    return <RunLine run={paused} machine={null} canOpen={false} onChanged={() => {}} />;
  };
  const el = render(view(T0 + 3 * 86400000));
  expect(el.querySelector('[data-run-retry]')).toBeNull();
  act(() => root!.render(view(T0)));
  expect(el.querySelector('[data-run-retry]')).not.toBeNull();
  expect(el.querySelector('[data-run-stop]')).not.toBeNull();
});

test.skipIf(!hasDom)('a thread whose agent the Inbox did not start says it shows it, works while its turn does, and keeps nothing once it is left', async () => {
  const { useOutsideTurn } = await import('./data/runSteps');
  const THREAD = 'msg_01ABCDEFGHJKMNPQRSTVWXYZ00';
  const watches: unknown[] = [];
  let reads = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('steps-watch')) watches.push((JSON.parse(String(init?.body)) as { watch: unknown }).watch);
    else reads++;
    return new Response(JSON.stringify({ steps: null }), { headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  let draws = 0;
  const Probe = ({ thread }: { thread: string | null }) => {
    draws++;
    return <p>{useOutsideTurn(thread, null) ?? 'none'}</p>;
  };
  const settle = () => act(async () => void (await new Promise((next) => setTimeout(next, 5))));
  const el = render(<Probe thread={THREAD} />);
  await settle();
  expect(watches).toEqual([[{ machine: null, launch_id: THREAD }]]);
  const own = (steps: InboxRunStep[], extra: Partial<InboxRunSteps> = {}) => frame(turn(steps, { launch_id: THREAD, ...extra }));
  own([step(1, 'Read a.ts')]);
  expect(el.textContent).toBe(String(T0));
  // The thread around the line is not drawn again for a step.
  const before = draws;
  own([step(2, 'Read b.ts')]);
  expect(draws).toBe(before);
  // Waiting on the person in its terminal, its line stays: it says so.
  own([], { waiting: 'question', heard_at: T0 + 3000 });
  expect(el.textContent).toBe(String(T0));
  own([], { heard_at: T0 + 4000 });
  expect(el.textContent).toBe(String(T0));

  // Left in the middle of the turn: what is held would be stale on the way back, so it is read again.
  act(() => root!.render(<Probe thread={null} />));
  await settle();
  expect(watches.at(-1)).toEqual([]);
  own([step(3, 'Read c.ts')]);
  const readBefore = reads;
  act(() => root!.render(<Probe thread={THREAD} />));
  expect(el.textContent).toBe('none');
  await settle();
  expect(reads).toBe(readBefore + 1);
});
