import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'bun:test';
import type { InboxRun, InboxStep, InboxStepsWire, InboxStepStatus } from '@plannotator/core/inbox-types';

const dom = typeof document !== 'undefined';
const now = Date.now();
const step = (n: number, label: string, more: object = {}) => ({ n, label, at: now - (10 - n) * 60_000, end: now - (10 - n) * 60_000 + 1000, ...more });
const RAW = "cd /private/tmp/x; sed -n 36,75p packages/a.tsx";
const beat = () => act(() => new Promise<void>((done) => setTimeout(done, 1200)));

/** The line in a coordinator's chat, pressed open over the given steps and checklist. */
async function opened(steps: ReturnType<typeof step>[], states: [string, InboxStepStatus][], onWaiting: (list: InboxStepsWire, step: InboxStep) => (() => void) | null = () => null, onPanelOpen?: (open: boolean) => void) {
  const { WorkLine } = await import('./WorkLine');
  const { runSteps } = await import('../data/runSteps');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  const root = createRoot(host);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ steps: null })) as unknown as typeof fetch;
  const run = { state: 'working', agent: 'pi', launch_id: 'chat-work', since: new Date(now).toISOString() } as InboxRun;
  const list = { id: 'l', project_id: 'p', thread_id: 't', presence: 'working', updated_at: run.since!, agent: { kind: 'agent', session: 's', name: null, host: 'pi' },
    steps: states.map(([words, status]) => ({ step: words, note: null, status, at: run.since! })) } as InboxStepsWire;
  const take = (all: ReturnType<typeof step>[], ended_at?: number) => act(() => runSteps.take({ launch_id: 'chat-work', turn_at: now - 600_000, heard_at: Date.now(), count: all.length, steps: all, ...(ended_at ? { ended_at } : {}) }));
  act(() => root.render(<WorkLine chat run={run} machine={null} phone={false} lists={[list]} onWaiting={onWaiting} onPanelOpen={onPanelOpen} />));
  take(steps);
  const button = host.querySelector('button')!;
  button.getBoundingClientRect = () => new DOMRect(50, 500, 120, 24);
  await act(async () => { button.click(); });
  const panel = host.querySelector<HTMLElement>('.ib-cwpop')!;
  const close = () => { act(() => root.unmount()); host.remove(); globalThis.fetch = oldFetch; runSteps.clear(); };
  const press = (words: string) => act(async () => { [...panel.querySelectorAll('button')].find((b) => b.textContent?.includes(words))!.click(); });
  return { panel, take, press, close };
}

test.skipIf(!dom)('a press says in plain words what happens now; what came before is one sentence per stretch, its command shown once opened', async () => {
  const said = 'The card now folds first. I am checking that your place is kept.';
  const { panel, take, press, close } = await opened([
    step(1, 'Ran ' + RAW, { description: 'Read the newest reports', body: RAW }),
    step(2, 'Thinking', { detail: 'hm' }),
    step(3, 'Writing', { body: said }),
    step(4, 'Ran bun test', { description: 'Run the chat tests', body: 'bun test packages/inbox', end: undefined }),
  ], [['Review', 'doing']]);
  try {
    const part = (name: string) => panel.querySelector(`[data-cw-${name}]`)!.textContent!;
    expect(part('now')).toContain(said);
    expect(part('now')).toContain('Running the chat tests');
    expect(part('before')).toContain('Read the newest reports');
    expect(part('before')).not.toContain('Thinking');
    expect(panel.textContent).not.toContain('sed -n');
    await press('Read the newest reports');
    expect(panel.querySelector('[data-ss-cmd]')?.textContent).toBe(RAW);
    take([4, 5, 6, 7, 8, 9].map((n) => step(n, `Edited file${n}.ts`)));
    // The panel takes new steps at the line's pace, all at once; the newest stretch comes first, and the open step stays open.
    expect(part('before')).not.toContain('Edited');
    await beat();
    const rows = [...panel.querySelectorAll('[data-cw-before] .ib-wst > li > .ib-wst-row')].map((row) => row.textContent);
    expect(rows[0]).toContain('Edited 5 files');
    expect(rows.at(-1)).toContain('Read the newest reports');
    expect(panel.querySelector('[data-ss-cmd]')?.textContent).toBe(RAW);
  } finally {
    close();
  }
});

test.skipIf(!dom)('while the agent writes or updates its checklist, the slot keeps its last action; an open panel outlasts the turn as its summary', async () => {
  const told: boolean[] = [];
  const all = [
    step(1, 'Ran bun test', { description: 'Run the chat tests', body: 'bun test packages/inbox' }),
    step(2, 'Writing', { body: 'The tests pass.' }),
    step(3, 'Updated its checklist', { end: undefined }),
  ];
  const { panel, take, close } = await opened(all, [['Review', 'doing']], () => null, (open) => told.push(open));
  try {
    expect(told).toEqual([true]);
    expect(panel.querySelector('[data-cw-now]')!.textContent).toContain('the chat tests');
    expect(panel.querySelector('[data-cw-now]')!.textContent).not.toContain('checklist');
    take(all.map((one) => ({ ...one, end: one.end ?? now })), now);
    await beat();
    expect(panel.isConnected).toBe(true);
    expect(panel.querySelector('[data-cw-now] h4')!.textContent).toBe('Worked for 10 min · 3 steps');
    expect(panel.querySelector('[data-cw-now]')!.textContent).toContain('Ran the chat tests');
  } finally {
    close();
  }
  expect(told).toEqual([true, false]);
});

test.skipIf(!dom)('what is worked on and what waits for the person come first; done steps are folded under them', async () => {
  let went = 0;
  const { panel, press, close } = await opened([step(1, 'Read a.ts', { end: undefined })],
    [['Old one', 'done'], ['Ask about the name', 'waiting'], ['Later', 'todo'], ['Build it', 'doing']], () => () => { went += 1; });
  try {
    const rows = () => [...panel.querySelectorAll('[data-step-status]')].map((row) => row.getAttribute('data-step-status'));
    expect(rows()).toEqual(['doing', 'waiting', 'todo']);
    expect(panel.textContent).not.toContain('Old one');
    await press('1 done');
    expect(rows()).toEqual(['doing', 'waiting', 'todo', 'done']);
    await press('Waits for you');
    expect(went).toBe(1);
  } finally {
    close();
  }
});

test.skipIf(!dom)('"Waits for you" goes where its own step waits, not where the first one does', async () => {
  const went: string[] = [];
  const { panel, close } = await opened([step(1, 'Read a.ts', { end: undefined })],
    [['Pick a name', 'waiting'], ['Pick a colour', 'waiting']], (_list, one) => () => { went.push(one.step); });
  try {
    await act(async () => { panel.querySelectorAll<HTMLButtonElement>('[data-steps-waiting]')[1]!.click(); });
    expect(went).toEqual(['Pick a colour']);
  } finally {
    close();
  }
});
