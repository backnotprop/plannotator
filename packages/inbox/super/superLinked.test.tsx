/**
 * Super threads of linked computers in the window (server inbox-super-machines.ts, superWhere.ts): the sidebar group
 * lists another computer's beside this one's and names that computer as a routine's row does; every change, read and
 * dry run of one goes to its own computer through the forward; a new one can be made on another computer ("Runs on",
 * Routines' pick), its sources read there; an away computer's are as it last said, with a line saying so; a change
 * held for it does not fail; another computer's Composio key is never asked for here.
 *
 * What this catches: the group reading only this computer's; a far super thread without its computer's name, or
 * pressed and not filtering the list; a Pause, Delete or Recent going to this computer for another's super thread; a
 * held write shown as an error; a new one made here when another computer was picked; the key field saving here for
 * another computer; an away computer's rows shown as now.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { SuperSection, SUPER_OPEN_COOKIE } = (hasDom ? await import('./SuperSection') : {}) as typeof import('./SuperSection');
const { SuperDialogHost } = (hasDom ? await import('./SuperDialogHost') : {}) as typeof import('./SuperDialogHost');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { readSuperThreads, resetSuperStoreForTests, turnSuperThread, deleteSuperThread } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { LIST_FILTER_COOKIE, parseListFilter, resetListFilterForTests, useListFilter, writeListFilter, NO_LIST_FILTER } = (hasDom ? await import('../listFilter') : {}) as typeof import('../listFilter');
const { recentViewShown, showRecentView } = (hasDom ? await import('../listRecentView') : {}) as typeof import('../listRecentView');
const { resetMachineRoutes, setLinkedMachines } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');
const { storage, setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

const STUDIO = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const HARBOR = 'sch_01M9SUPERLINK000000000HA';
const FERN = 'sch_01M9SUPERLINK000000000FE';
const now = new Date().toISOString();
const record = (id: string, name: string, machine?: string) => ({
  id,
  name,
  enabled: true,
  prompt: '',
  schedule: null,
  if_missed: 'skip',
  folder: { scratch: true },
  agent: 'claude-code',
  attachments: [],
  thread_id: null,
  triggers: [{ kind: 'github', repos: ['acme/harbor'] }],
  reach: 'every',
  grouping: 'per_item',
  created_at: now,
  updated_at: now,
  ...(machine ? { machine } : {}),
});
const row = (id: string, extra: Partial<InboxListRow>): InboxListRow =>
  ({ thread_id: id, project: { id: 'prj_1', name: 'scratch' }, project_id: 'prj_1', last_at: now, unread: true, thread_name: null, participants: [], ...extra }) as unknown as InboxListRow;
const ROWS = [row('msg_a', { super: { id: HARBOR, name: 'harbor PRs', source: 'github', event_count: 1 } }), row('msg_far', { super: { id: FERN, name: 'fern-api PRs', source: 'github', event_count: 2 }, machine: STUDIO } as Partial<InboxListRow>)];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let calls: { path: string; method: string; body: Record<string, unknown> | null }[] = [];
let away = false;
/** A write to studio answered as held in the outbox (202), as the forward answers one for an away computer. */
let held = false;
const stored = new Map<string, string>();

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  calls = [];
  away = false;
  held = false;
  resetSuperStoreForTests();
  resetMachineRoutes();
  setLinkedMachines([{ id: STUDIO, name: 'studio', marks: ['super'], list_cursor: 1, state: 'online' }] as Parameters<typeof setLinkedMachines>[0]);
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  storage.setItem(SUPER_OPEN_COOKIE, '1');
  writeListFilter(NO_LIST_FILTER);
  resetListFilterForTests();
  adoptSuperOn(true);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ path, method, body });
    const github = { connected: true, state: 'ok', via: 'gh' };
    if (method === 'POST' && held && path.startsWith(`/api/inbox/m/${STUDIO}/`)) {
      return Response.json({ outbox: { key: String(body?.idempotency_key), machine: STUDIO, route: 'super', state: 'queued', queued_at: now, attempts: 0, error: null }, machine: { id: STUDIO, name: 'studio', state: 'offline' } }, { status: 202 });
    }
    if (method === 'POST' && /\/super$/.test(path)) return Response.json({ super: record('sch_01M9SUPERLINK000000000NE', String(body?.name), path.includes('/m/') ? STUDIO : undefined) }, { status: 201 });
    if (method === 'POST') return Response.json({ super: record(FERN, 'fern-api PRs') });
    if (path.includes('/sources/composio/toolkits')) return Response.json({ toolkits: [], error: 'No key.', error_code: 'key_missing' });
    if (path.includes('/quiet?')) return Response.json({ items: [], next: null });
    if (path.startsWith('/api/inbox/super')) {
      return Response.json({
        super: [record(HARBOR, 'harbor PRs'), record(FERN, 'fern-api PRs', STUDIO)],
        counts: {},
        sources: { github },
        computers: [{ id: STUDIO, on: true, away, read_at: now, github, modes: ['every'] }],
      });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  closeSuperDialog();
  globalThis.fetch = savedFetch;
  adoptSuperOn(false);
  resetMachineRoutes();
  setLinkedMachines([]);
  writeListFilter(NO_LIST_FILTER);
  resetStorageBackend();
});

async function settle(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
async function draw(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await settle();
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const click = async (el: Element | null) => {
  expect(el).not.toBeNull();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const posts = () => calls.filter((c) => c.method === 'POST');

test.skipIf(!hasDom)("the group lists the linked computer's super threads with its name, and a press filters the list to one of them", async () => {
  await draw(<SuperSection rows={ROWS} pick={(go) => go} phone={false} />);
  expect(calls.some((c) => c.method === 'GET' && c.path === '/api/inbox/super?machines=1')).toBe(true);
  const rows = [...document.querySelectorAll('[data-super-row]')];
  expect(rows.map((r) => r.textContent?.replace(/\d+ new$/, '').trim())).toEqual(['harbor PRs', 'fern-api PRs · studio']);
  expect($(`[data-super-row="${FERN}"]`)?.hasAttribute('data-away')).toBe(false);
  await click($(`[data-super-row="${FERN}"]`));
  expect(parseListFilter(stored.get(LIST_FILTER_COOKIE) ?? null).supers).toEqual([FERN]);
  expect($(`[data-super-row="${FERN}"]`)?.getAttribute('aria-pressed')).toBe('true');
});

test.skipIf(!hasDom)('a super thread pressed opens its list on New, whichever view was on', async () => {
  let shown = NO_LIST_FILTER;
  const Shown = () => ((shown = useListFilter()[0]), null);
  await draw(<><SuperSection rows={ROWS} pick={(go) => go} phone={false} /><Shown /></>);
  for (const view of [{ priority: true }, { notSeen: true }]) {
    await act(async () => writeListFilter({ ...NO_LIST_FILTER, ...view, viewIn: '' }));
    await click($(`[data-super-row="${FERN}"]`));
    expect(shown).toEqual({ ...NO_LIST_FILTER, supers: [FERN] });
  }
  await act(async () => showRecentView(''));
  await click($(`[data-super-row="${HARBOR}"]`));
  expect(recentViewShown()).toBe(false);
});

test.skipIf(!hasDom)('an away computer: its super threads as it last said, dimmed, its name, and "away" for a screen reader only', async () => {
  away = true;
  await draw(<SuperSection rows={ROWS} pick={(go) => go} phone={false} />);
  const row = $(`[data-super-row="${FERN}"]`)!;
  expect(row.hasAttribute('data-away')).toBe(true);
  expect(row.querySelector('.st-dim-name')?.textContent).toBe(' · studio');
  expect(row.querySelector('.ib-sr')?.textContent).toBe(', away');
  expect($(`[data-super-row="${HARBOR}"]`)?.hasAttribute('data-away')).toBe(false);
  // No paragraph of its own: the list's line says since when.
  expect(document.querySelector('.sp-list')?.textContent).not.toContain('has been away');
});

test.skipIf(!hasDom)("a pause, a delete and the settings' reads of another computer's super thread go to that computer; a held one does not fail", async () => {
  await act(async () => readSuperThreads());
  await act(async () => void turnSuperThread(FERN, false));
  await act(async () => void deleteSuperThread(FERN));
  await act(async () => void turnSuperThread(HARBOR, false));
  expect(posts().map((c) => c.path)).toEqual([`/api/inbox/m/${STUDIO}/super/${FERN}/off`, `/api/inbox/m/${STUDIO}/super/${FERN}/delete`, `/api/inbox/super/${HARBOR}/off`]);
  // Held for studio while it is away: answered with the super thread as it stands, never an error.
  held = true;
  await expect(turnSuperThread(FERN, true)).resolves.toMatchObject({ super: { id: FERN } });
  held = false;
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'edit', id: FERN, name: 'fern-api PRs' }));
  const quietRead = () => calls.some((c) => c.method === 'GET' && c.path.startsWith(`/api/inbox/m/${STUDIO}/super/${FERN}/quiet?`));
  for (let i = 0; i < 40 && !quietRead(); i++) await settle(50);
  expect(quietRead()).toBe(true);
});

test.skipIf(!hasDom)("a super thread's settings say where it runs while another computer is linked", async () => {
  await draw(<SuperDialogHost />);
  await act(async () => readSuperThreads());
  await act(async () => openSuperDialog({ kind: 'edit', id: FERN, name: 'fern-api PRs' }));
  await settle();
  expect($('[data-super-runs-here]')?.textContent).toBe('Runs on studio while the Inbox is running');
  await act(async () => openSuperDialog({ kind: 'edit', id: HARBOR, name: 'harbor PRs' }));
  await settle();
  expect($('[data-super-runs-here]')?.textContent).toBe('Runs on this computer while the Inbox is running');
});

test.skipIf(!hasDom)('New super thread made on studio: Runs on picks it, its sources are read there, it is made there, and its Composio key is not asked for here', async () => {
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'new' }));
  await settle();
  const pick = $<HTMLSelectElement>('[data-super-runs-on] select');
  expect([...(pick?.options ?? [])].map((o) => o.textContent)).toEqual(['this computer', 'studio']);
  await act(async () => {
    pick!.value = STUDIO;
    pick!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
  expect($('[data-super-runs-on]')?.getAttribute('data-super-runs-on')).toBe(STUDIO);
  expect(calls.some((c) => c.path.startsWith(`/api/inbox/m/${STUDIO}/super/sources/composio/toolkits`))).toBe(true);
  // Studio has no Composio key: it is added at studio, never saved here.
  expect($('[data-super-key-far]')?.textContent).toBe(W.composioKeyThere('studio'));
  // The source that watches the computer itself names studio, never "This computer".
  expect($('[data-super-source="local"] b')?.textContent).toBe('studio');
  expect(document.querySelector('.sp-new')?.textContent).not.toContain('This computer');
  await click($('[data-super-starter="checks"]'));
  await click($('[data-super-save]'));
  expect(posts().map((c) => c.path)).toEqual([`/api/inbox/m/${STUDIO}/super`]);
  expect(posts()[0]!.body).toMatchObject({ name: 'Checks', triggers: [{ kind: 'github', reasons: ['ci_activity'] }] });
});

test.skipIf(!hasDom)("a watch made on studio: Focused on's app search says studio's key is added there, and asks for none here", async () => {
  await draw(<SuperDialogHost />);
  await act(async () => openSuperDialog({ kind: 'new', machine: STUDIO }));
  await settle();
  await click($('[data-super-source="local"]'));
  await click($('[data-super-add-app]'));
  await settle(50);
  expect($('[data-super-key-far]')?.textContent).toBe(W.composioKeyThere('studio'));
  expect($('[data-super-key-input]')).toBeNull();
  expect($('[data-super-app-needs-key]')).toBeNull();
  expect(calls.some((c) => c.path.startsWith(`/api/inbox/m/${STUDIO}/super/sources/composio/toolkits`))).toBe(true);
});
