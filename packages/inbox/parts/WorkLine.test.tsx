import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'bun:test';
import type { InboxRun, InboxStepsWire, InboxStepStatus } from '@plannotator/core/inbox-types';

const dom = typeof document !== 'undefined';

test.skipIf(!dom)('one control opens the checklist: the running step whole with its note, never the command or the actions', async () => {
  const { WorkLine } = await import('./WorkLine');
  const { runSteps } = await import('../data/runSteps');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const root = createRoot(host);
  const run = { state: 'working', agent: 'pi', launch_id: 'launch', since: new Date().toISOString() } as InboxRun;
  const longGoal = 'Verify all account folders after adding, moving and removing files on the phone';
  const note = 'Moving a folder between two accounts, then checking both lists on the phone';
  const list = (states: InboxStepStatus[]): InboxStepsWire => ({
    id: 'checklist', project_id: 'project', thread_id: 'thread', presence: 'working',
    updated_at: run.since!, agent: {kind: 'agent', session: 'one', name: null, host: 'pi'},
    steps: states.map((status, i) => ({step: ['Check the changes', longGoal][i]!, note: status === 'doing' ? note : null, status, at:run.since!})),
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({steps:null})) as unknown as typeof fetch;
  const render = (states: InboxStepStatus[]) => act(() =>
    root.render(<WorkLine run={run} machine={null} phone={false} lists={states.length ? [list(states)] : []} onWaiting={() => null} />));
  try {
    const now = Date.now();
    render([]);
    expect(host.textContent).toContain('Working');
    act(() => runSteps.take({ launch_id:run.launch_id, turn_at:now, heard_at:now, count:1, steps:[{label:'Ran bun test', n:1, at:now}] }));
    expect(host.querySelector('.ib-work-current')?.textContent).toBe('Running the tests');
    expect(host.textContent).not.toMatch(/\d+ actions?\b/);
    expect(host.querySelector('button')?.getAttribute('aria-description')).not.toContain('1 action');
    render(['todo','todo']);
    expect(host.textContent).toContain('Next');
    render(['done','doing']);
    expect(host.querySelectorAll('button')).toHaveLength(1);
    expect(host.querySelector('.ib-work-title')?.textContent).toBe(longGoal);
    expect(host.textContent).not.toMatch(/\d+ actions?\b/);
    expect(host.querySelector('.ib-work-meta')?.textContent).toMatch(/^\d+ s$/);
    const button = host.querySelector('button')!;
    button.getBoundingClientRect = () => new DOMRect(50, 50, 120, 24);
    await act(async () => { button.click(); });
    expect(host.querySelector('[data-step-status=doing] .ib-st-t')?.textContent).toBe(longGoal);
    expect(host.querySelector('.ib-work-current')?.textContent).toBe('Running the tests');
    const panel = () => document.querySelector('[data-steps-panel]')!;
    expect(panel().querySelector('[data-step-status=doing] .ib-st-m')?.textContent).toBe(note);
    expect(panel().textContent).not.toContain('Ran bun test');
    expect(panel().textContent).not.toContain('Running the tests');
    expect(panel().textContent).not.toContain('Recent actions');
    expect(panel().querySelector('.ib-work-history, [data-work-now], [data-work-raw], [data-run-steps-list]')).toBeNull();
    render(['doing','doing']);
    expect(host.textContent).toContain('2 in progress');
    expect(panel().querySelectorAll('[data-step-status=doing]')).toHaveLength(2);
    expect(panel().querySelector('.ib-work-history, [data-work-now]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    globalThis.fetch = oldFetch;
    runSteps.clear();
  }
});

test.skipIf(!dom)('a burst holds the readable phrase, then skips straight to the latest action', async () => {
  const { WorkLine } = await import('./WorkLine');
  const { runSteps } = await import('../data/runSteps');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const start = Date.now();
  const run = { state: 'working', agent: 'pi', launch_id: 'burst', since: new Date(start).toISOString() } as InboxRun;
  const publish = (label: string, n: number) => act(() => {
    runSteps.take({ launch_id: run.launch_id, turn_at: start, heard_at: start + n, count: n, steps: [{ label, n, at: start + n }] });
  });
  const phrase = () => host.querySelector('.ib-work-current')?.textContent;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({steps:null})) as unknown as typeof fetch;
  try {
    act(() => root.render(<WorkLine run={run} machine={null} phone={true} lists={[]} onWaiting={() => null} />));
    publish('Read inbox.css', 1);
    publish('Ran bun test', 2);
    publish('Edited Tip.tsx', 3);
    publish('Ran bun run build', 4);
    expect(phrase()).toBe('Reading inbox.css');
    expect(host.querySelector('.ib-work-meta')?.textContent).toMatch(/^\d+ (s|min)$/);
    expect(host.querySelector('[aria-live]')).toBeNull();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1210)); });
    expect(phrase()).toBe('Building the project');
    expect(host.querySelector('.ib-work-previous')?.textContent).toBe('Reading inbox.css');
  } finally {
    act(() => root.unmount());
    host.remove();
    globalThis.fetch = oldFetch;
    runSteps.clear();
  }
});

test.skipIf(!dom)('a coordinator waiting in its terminal says so in words where the working line goes, never "Working"', async () => {
  const { useThreadWork } = await import('./ThreadWork');
  const { rexWaitWords } = await import('../coordinator/rexWait');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const root = createRoot(host);
  const run = { state: 'working', agent: 'claude-code', launch_id: 'launch', since: new Date().toISOString() } as InboxRun;
  function Foot({ waiting, working }: { waiting: string | null; working: boolean }) {
    const work = useThreadWork({ threadId: 'chat', machine: null, feed: [], hidden: true, inFoot: true, launched: true, onJump: () => {} });
    return <>{work.strip({ run: working ? run : null, waiting, phone: false, lists: [], onWaiting: () => null })}</>;
  }
  try {
    expect([rexWaitWords({ state: 'blocked' }), rexWaitWords({ state: 'blocked', kind: 'permission' }), rexWaitWords({ state: 'working' }), rexWaitWords(null)])
      .toEqual(['Waiting in Rex', 'Waiting in Rex: a permission prompt', null, null]);
    // No turn the Inbox knows of (the coordinator at 9:15): the words alone, spoken.
    act(() => root.render(<Foot waiting="Waiting in Rex: a question" working={false} />));
    expect(host.querySelector('[data-work-waiting][role="status"]')?.textContent).toBe('Waiting in Rex: a question');
    // A turn the Inbox thinks runs: its pane waits, so the words take the working line's place.
    act(() => root.render(<Foot waiting="Waiting in Rex" working />));
    expect(host.querySelector('[data-work-waiting]')?.textContent).toBe('Waiting in Rex');
    expect(host.textContent).not.toContain('Working');
    // Not waiting and no turn: no line at all.
    act(() => root.render(<Foot waiting={null} working={false} />));
    expect(host.querySelector('[data-work-strip]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

test.skipIf(!dom)('a checklist over before this turn began stays beside Reply; one of this turn heads the work', async () => {
  const { useThreadWork } = await import('./ThreadWork');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const root = createRoot(host);
  const turn = Date.now() - 5_000;
  const run = { state: 'working', agent: 'claude-code', launch_id: 'launch', since: new Date(turn).toISOString() } as InboxRun;
  const list = (status: InboxStepStatus, at: number): InboxStepsWire => ({
    id: 'checklist', project_id: 'project', thread_id: 'thread', presence: 'working', updated_at: new Date(at).toISOString(),
    agent: { kind: 'agent', session: 'one', name: null, host: 'claude-code' }, steps: [{ step: 'Check the ledger', note: null, status, at: new Date(at).toISOString() }],
  });
  function Foot({ lists, working }: { lists: InboxStepsWire[]; working: InboxRun | null }) {
    const work = useThreadWork({ threadId: 'thread', machine: null, feed: [], hidden: true, inFoot: true, launched: true, onJump: () => {} });
    const props = { phone: false, lists, onWaiting: () => null };
    return <>{work.strip({ ...props, run: working, stop: () => {} })}<div data-row="">{work.steps(props, working)}</div></>;
  }
  const at = (lists: InboxStepsWire[], working: InboxRun | null = run) => {
    act(() => root.render(<Foot lists={lists} working={working} />));
    return { line: host.querySelector('[data-work-strip]')?.textContent ?? null, row: host.querySelector('[data-row]')!.textContent, stop: !!host.querySelector('[data-run-stop-slot]') };
  };
  try {
    const before = at([list('done', turn - 60_000)]);
    expect(before.line).toStartWith('Working');
    expect(before.row).toContain('1 step done');
    const now = at([list('doing', turn + 1_000)]);
    expect(now.line).toContain('Check the ledger');
    expect(now.row).toBe('');
    // It works in other threads too: no line, and no Stop that says nothing of what it stops.
    expect(at([list('doing', turn + 1_000)], { ...run, quiet: true })).toMatchObject({ line: null, stop: false });
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
