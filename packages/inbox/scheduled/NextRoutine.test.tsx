import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { scheduledRow } from './testRows';

const hasDom = typeof document !== 'undefined';
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { nextRoutine } = (hasDom ? await import('./NextRoutine') : {}) as typeof import('./NextRoutine');
const { readScheduled, resetScheduledForTests, scheduledFrame } = await import('./store');
const { adoptSuperOn } = await import('../super/superOn');
const { resetMachineRoutes, setLinkedMachines } = await import('../inboxUrl');

const NOW = Date.parse('2026-12-20T08:00:00Z');
const due = (minutes: number) => new Date(NOW + 60_000 * minutes).toISOString();
const STUDIO = 'ibx_01HZZZZZZZZZZZZZZZZZZZZZZZ';
const far = { id: STUDIO, on: true, away: false, launch_on: true };
const local = scheduledRow('sch_local', { name: 'Daily local', next_run: due(10) });
const remote = scheduledRow('sch_remote', { name: 'Daily remote', next_run: due(5), machine: STUDIO });
const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  adoptSuperOn(false);
  resetMachineRoutes();
  resetScheduledForTests();
  globalThis.fetch = realFetch;
  setSystemTime();
});

test.skipIf(!hasDom)('never advertises expired, invalid, disabled or unavailable runs as upcoming', () => {
  const rows: InboxScheduledRow[] = [
    local, remote, scheduledRow('sch_disabled_running', { enabled: false, state: 'running', next_run: due(1) }),
    scheduledRow('sch_off', { state: 'off', next_run: due(1) }),
    scheduledRow('sch_done', { state: 'done', next_run: due(1) }),
    scheduledRow('sch_past', { next_run: due(-1) }),
    scheduledRow('sch_due', { next_run: due(0) }),
    scheduledRow('sch_bad', { next_run: 'wrong' }),
    scheduledRow('sch_unknown_machine', { machine: 'unknown', next_run: due(1) }),
  ];
  const snapshot = { on: true, launchOn: true, rows, computers: [far], error: null };
  expect(nextRoutine(snapshot, NOW)?.id).toBe(remote.id);
  expect(nextRoutine(snapshot, Date.parse(due(5)))?.id).toBe(local.id);
  expect(nextRoutine(snapshot, Date.parse(due(10)))).toBeNull();
  expect(nextRoutine({ ...snapshot, computers: [{ ...far, away: true }] }, NOW)?.id).toBe(local.id);
  expect(nextRoutine({ ...snapshot, computers: [{ ...far, launch_on: false }] }, NOW)?.id).toBe(local.id);
  expect(nextRoutine({ ...snapshot, launchOn: false }, NOW)?.id).toBe(remote.id);
  expect(nextRoutine({ ...snapshot, on: false, computers: [{ ...far, on: false }] }, NOW)).toBeNull();
  expect(nextRoutine({ ...snapshot, error: 'stale' }, NOW)).toBeNull();
});

test.skipIf(!hasDom)('the Inbox sidebar shares the next run in both layouts and replaces it on a store refresh', async () => {
  setSystemTime(new Date(NOW));
  let rows = [local, remote];
  let routineReads = 0;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(init?.method ?? 'GET');
    if (url === '/api/inbox/scheduled?machines=1') {
      routineReads += 1;
      return Response.json({ scheduled: rows, launch_on: true, computers: [far] });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  resetScheduledForTests(null, true);
  setLinkedMachines([{ id: STUDIO, name: 'Studio', marks: ['routines'], list_cursor: 1, state: 'online' }]);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const noop = () => {};
  const summary = () => host?.querySelector('[data-next-routine]');
  await act(async () => {
    root!.render(
      <SidebarProvider>
        <Sidebar page="inbox" projectId={null} inboxCount={1} projects={[]} projectCounts={new Map()}
          update={null} restarting={false} updated={null} onInbox={noop} onProject={noop}
          onSettings={noop} onUpdate={noop} onWhatsNew={noop} onScheduled={noop} />
      </SidebarProvider>,
    );
  });
  const check = (name: string, at: string) => {
    expect(summary()?.textContent).toContain(name);
    expect(summary()?.querySelector('time')?.dateTime).toBe(at);
  };
  expect(routineReads).toBe(1);
  expect(host.querySelector('[data-scheduled-nav]')).not.toBeNull();
  check('Daily remote · Studio', due(5));
  expect(summary()?.textContent).toContain('(in 5 minutes)');
  await act(async () => adoptSuperOn(true));
  expect(host.querySelector('[data-super-section]')).not.toBeNull();
  expect(host.querySelector('[data-scheduled-nav]')).toBeNull();
  check('Daily remote · Studio', due(5));
  expect(routineReads).toBe(1);
  rows = [local, { ...remote, enabled: false, state: 'off', next_run: null }];
  await act(async () => { scheduledFrame({ seq: 1, kind: 'scheduled', id: remote.id }); await new Promise((resolve) => setTimeout(resolve, 0)); });
  check('Daily local', due(10));
  expect(routineReads).toBe(2);
  setSystemTime(new Date(due(3)));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5150)); });
  expect(summary()?.textContent).toContain('(in 7 minutes)');
  expect(routineReads).toBe(2);

  setSystemTime(new Date(due(10)));
  rows = [];
  await act(async () => { await readScheduled(); });
  expect(summary()).toBeNull();
  expect(calls.every((method) => method === 'GET')).toBe(true);
}, 10000);
