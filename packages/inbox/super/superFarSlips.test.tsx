/**
 * Small slips with another computer's super threads (superStore.ts, composioApps.ts, AppLogo.tsx): its app logos come
 * from it (or the letter tile), this computer's GitHub line is read for this computer whatever dialog is open, this
 * computer's own rows show before a slow linked computer answers, and a change held for an away computer says it waits.
 *
 * What this catches: another computer's logos asked of this one; a `super-counts` frame reading the open dialog's
 * computer for this one's GitHub line; this computer's rows waiting on the merged read; a held turn saying nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { useSuperThreads, readSuperThreads, superCountsFrame, turnSuperThread, onSuperHeld, resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { composioLogoUrl } = (hasDom ? await import('./composioApps') : {}) as typeof import('./composioApps');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetMachineRoutes, setLinkedMachines } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');

const STUDIO = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const HARBOR = 'sch_01M9SUPERLINK000000000HA';
const FERN = 'sch_01M9SUPERLINK000000000FE';
const now = new Date().toISOString();
const rec = (id: string, name: string, machine?: string) => ({ id, name, enabled: true, triggers: [{ kind: 'github' }], ...(machine ? { machine } : {}) });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let asked: string[] = [];
let release: (() => void) | null = null;
let shown: string[] | null = null;

function Probe() {
  const s = useSuperThreads(true);
  shown = s.records ? s.records.map((r) => r.id) : null;
  return null;
}

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  asked = [];
  release = null;
  resetSuperStoreForTests();
  resetMachineRoutes();
  setLinkedMachines([{ id: STUDIO, name: 'studio', marks: ['super'], list_cursor: 1, state: 'online' }] as Parameters<typeof setLinkedMachines>[0]);
  adoptSuperOn(true);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    asked.push(`${init?.method ?? 'GET'} ${path}`);
    if (init?.method === 'POST') return Response.json({ outbox: { key: 'held-1', machine: STUDIO, route: `super/${FERN}/off`, state: 'queued', queued_at: now, attempts: 0, error: null }, machine: { id: STUDIO, name: 'studio', state: 'offline' } }, { status: 202 });
    if (path.includes('/sources/github/status')) return Response.json({ connected: true, state: 'ok' });
    const github = { connected: true, state: 'ok' };
    if (path === '/api/inbox/super') return Response.json({ super: [rec(HARBOR, 'harbor PRs')], counts: {}, sources: { github } });
    // The merged read: studio is slow, so it answers only when the test lets it.
    await new Promise<void>((resolve) => (release = resolve));
    return Response.json({ super: [rec(HARBOR, 'harbor PRs'), rec(FERN, 'fern-api PRs', STUDIO)], counts: {}, sources: { github }, computers: [{ id: STUDIO, on: true, away: false, read_at: now, github, modes: ['every'] }] });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  release?.();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  closeSuperDialog();
  onSuperHeld(null);
  globalThis.fetch = savedFetch;
  adoptSuperOn(false);
  resetMachineRoutes();
  setLinkedMachines([]);
});

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

test.skipIf(!hasDom)("this computer's rows show before a slow linked computer answers, then studio's join them", async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<Probe />));
  await settle();
  expect(shown).toEqual([HARBOR]);
  release?.();
  await settle();
  expect(shown).toEqual([HARBOR, FERN]);
});

test.skipIf(!hasDom)("studio's dialog asks studio for logos; a counts frame reads this computer's GitHub line; a held turn says it waits", async () => {
  const reading = readSuperThreads();
  await settle();
  release?.();
  await reading;
  openSuperDialog({ kind: 'new', machine: STUDIO });
  expect(composioLogoUrl('linear')).toBe(`/api/inbox/m/${STUDIO}/super/sources/composio/toolkits/linear/logo`);
  closeSuperDialog();
  expect(composioLogoUrl('linear')).toBe('/api/inbox/super/sources/composio/toolkits/linear/logo');

  openSuperDialog({ kind: 'edit', id: FERN, name: 'fern-api PRs' });
  asked = [];
  superCountsFrame(JSON.stringify({ counts: { [HARBOR]: { today: 1, last_error_code: 'token_rejected' } } }));
  await settle();
  expect(asked.filter((a) => a.includes('/sources/github/status'))).toEqual(['GET /api/inbox/super/sources/github/status?fresh=1']);
  closeSuperDialog();

  const said: string[] = [];
  onSuperHeld((cause) => said.push(cause.outbox.key));
  await turnSuperThread(FERN, false);
  release?.();
  await settle();
  expect(said).toEqual(['held-1']);
});
