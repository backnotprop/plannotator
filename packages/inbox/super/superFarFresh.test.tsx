/**
 * A linked computer's super threads stay current in an open window (superStore.ts `readAgain`): once read, the store
 * reads again on the stream's reconnect, on that computer's change (a super thread's record or event there, a held
 * write for one taken or refused, the computer going away or coming back) and when the window is shown again.
 *
 * What this catches: studio's rows, counts and away state kept as they were first read until a reload; a held edit
 * studio refused still shown as applied.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { useSuperThreads, resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { dispatchInboxFrame } = (hasDom ? await import('../eventFrames') : {}) as typeof import('../eventFrames');
const { resetMachineRoutes, setLinkedMachines } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');

const STUDIO = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const FERN = 'sch_01M9SUPERLINK000000000FE';
const now = new Date().toISOString();

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let reads = 0;
/** What studio says now: its super thread's name and today count, and whether it answered. */
let studio = { name: 'fern-api PRs', today: 1, away: false };
let shown: { name: string | null; today: number | null; away: boolean | null } = { name: null, today: null, away: null };

function Probe() {
  const s = useSuperThreads(true);
  shown = { name: s.records?.find((r) => r.id === FERN)?.name ?? null, today: s.counts[FERN]?.today ?? null, away: s.computers[0]?.away ?? null };
  return null;
}

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  reads = 0;
  studio = { name: 'fern-api PRs', today: 1, away: false };
  resetSuperStoreForTests();
  resetMachineRoutes();
  setLinkedMachines([{ id: STUDIO, name: 'studio', marks: ['super'], list_cursor: 1, state: 'online' }] as Parameters<typeof setLinkedMachines>[0]);
  adoptSuperOn(true);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).startsWith('/api/inbox/super?')) return Response.json({});
    reads += 1;
    return Response.json({
      super: [{ id: FERN, name: studio.name, enabled: true, triggers: [{ kind: 'github' }], machine: STUDIO }],
      counts: { [FERN]: { today: studio.today } },
      sources: { github: { connected: true, state: 'ok' } },
      computers: [{ id: STUDIO, on: true, away: studio.away, read_at: now, github: null, modes: ['every'] }],
    });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  adoptSuperOn(false);
  resetMachineRoutes();
  setLinkedMachines([]);
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
const frame = async (name: 'hello' | 'machine' | 'machines' | 'outbox', data: unknown) => {
  await act(async () => dispatchInboxFrame({ name, data: JSON.stringify(data), id: null }, {} as Parameters<typeof dispatchInboxFrame>[1]));
  await settle();
};

test.skipIf(!hasDom)('studio changing, refusing a held edit, going away and coming back: the window reads it again each time', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Probe />));
  await settle();
  expect([reads, shown]).toEqual([1, { name: 'fern-api PRs', today: 1, away: false }]);

  // Studio filed an event and renamed its super thread: its records reach here as `machine` frames.
  studio = { ...studio, name: 'fern-api reviews', today: 3 };
  await frame('machine', { machine: STUDIO, seq: 7, live: true, record: { kind: 'scheduled', id: FERN, record: {} } });
  expect([reads, shown]).toEqual([2, { name: 'fern-api reviews', today: 3, away: false }]);

  // A held rename studio refused: the merged read no longer lays it on, so the row says studio's own name again.
  studio = { ...studio, name: 'fern-api PRs' };
  await frame('outbox', { key: 'k1', machine: STUDIO, route: `super/${FERN}`, state: 'refused', queued_at: now, attempts: 1, error: 'refused' });
  expect([reads, shown.name]).toEqual([3, 'fern-api PRs']);

  // Studio went away, then came back.
  studio = { ...studio, away: true };
  await frame('machines', { machines: [{ id: STUDIO, name: 'studio', state: 'offline' }] });
  expect([reads, shown.away]).toEqual([4, true]);
  studio = { ...studio, away: false, today: 5 };
  await frame('machines', { machines: [{ id: STUDIO, name: 'studio', state: 'online' }] });
  expect([reads, shown]).toEqual([5, { name: 'fern-api PRs', today: 5, away: false }]);
  // The same state again changes nothing, so nothing is read.
  await frame('machines', { machines: [{ id: STUDIO, name: 'studio', state: 'online' }] });
  expect(reads).toBe(5);

  // The stream back after a break, and the tab shown again.
  await frame('hello', {});
  expect(reads).toBe(6);
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await settle();
  expect(reads).toBe(7);
});
