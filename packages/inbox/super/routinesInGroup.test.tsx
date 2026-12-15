/**
 * Routines inside the Super threads group (view only; the records stay routines). With the switch off nothing moves:
 * the Routines row sits between Inbox and Artifacts and the group draws nothing. On: the group takes that row's place
 * (its own sidebar item, so a Routines row hidden in Customize leaves it shown), "All routines" opens the Routines page,
 * each routine is listed in it, a press shows only that routine's thread, its right-click Settings opens the routine's own editor, and New super
 * thread's "Prompt on a schedule" opens the routine editor's new one.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';

const hasDom = typeof document !== 'undefined';
const { SuperSection, setSuperGroupOpen } = (hasDom ? await import('./SuperSection') : {}) as typeof import('./SuperSection');
const { SuperDialogHost } = (hasDom ? await import('./SuperDialog') : {}) as typeof import('./SuperDialog');
const { openSuperDialog, closeSuperDialog } = (hasDom ? await import('./dialogState') : {}) as typeof import('./dialogState');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { resetScheduledForTests, setScheduledOn } = (hasDom ? await import('../scheduled/store') : {}) as typeof import('../scheduled/store');
const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { routineThreadTest } = (hasDom ? await import('../listFilterRoutines') : {}) as typeof import('../listFilterRoutines');
const { SuperEmpty } = (hasDom ? await import('./SuperEmpty') : {}) as typeof import('./SuperEmpty');
const { NO_LIST_FILTER, filterListSections, resetListFilterForTests, routineSuperPick, useListFilter, writeListFilter } = (hasDom ? await import('../listFilter') : {}) as typeof import('../listFilter');
const { adoptSavedSidebar } = (hasDom ? await import('../sidebarLayout') : {}) as typeof import('../sidebarLayout');
const { setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');

const TRIAGE = 'sch_01M9ROUTINEGROUP0000000TR';
const DEPS = 'sch_01M9ROUTINEGROUP0000000DE';
const routine = (id: string, name: string, thread: string) => ({ id, name, enabled: true, thread_id: thread }) as unknown as InboxScheduledRow;
const ROUTINES = [routine(TRIAGE, 'Morning triage', 'msg_triage'), routine(DEPS, 'Dependency check', 'msg_deps')];
const now = new Date().toISOString();
const row = (id: string, extra: Partial<InboxListRow> = {}) => ({ thread_id: id, project: { id: 'prj_1', name: 'harbor' }, last_at: now, unread: false, participants: [], ...extra }) as unknown as InboxListRow;
const ROWS = [row('msg_triage', { unread: true }), row('msg_deps'), row('msg_other'), row('msg_super', { super: { id: 'sch_01M9SUPER', name: 'harbor PRs', source: 'github' } })];

const stored = new Map<string, string>();
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  resetSuperStoreForTests();
  resetScheduledForTests(ROUTINES, true);
  writeListFilter(NO_LIST_FILTER);
  resetListFilterForTests();
  location.hash = '';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).startsWith('/api/inbox/super')) return Response.json({ super: [], counts: {}, sources: { github: { connected: true, state: 'ok', via: 'gh' } } });
    return Response.json({ toolkits: [] });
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
  adoptSavedSidebar(null);
  writeListFilter(NO_LIST_FILTER);
  resetScheduledForTests();
  resetStorageBackend();
});

const settle = async (ms = 30) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function draw(node: ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await settle();
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);

/** What the list shows under the filter the group's press wrote. */
function Listed() {
  const [filter] = useListFilter();
  const sections = filterListSections([{ key: 'all', threads: ROWS } as unknown as InboxListSection], filter, Date.now(), undefined, undefined, routineThreadTest(ROUTINES)!);
  return <i data-listed={sections.flatMap((s) => s.threads.map((t) => t.thread_id)).join(',')} />;
}
const group = () => (
  <>
    <SuperSection rows={ROWS} pick={(go) => go} phone={false} />
    <Listed />
  </>
);
const noop = () => {};
/** The real sidebar as App draws it while Routines are offered (`useRoutinesRow`); `onScheduled` opens their page. */
const sidebar = (onScheduled: () => void = noop) => (
  <SidebarProvider>
    <Sidebar page="inbox" projectId={null} inboxCount={0} projects={[]} projectCounts={new Map()} update={null} restarting={false} updated={null} onInbox={noop} onProject={noop} onSettings={noop} onUpdate={noop} onWhatsNew={noop} onScheduled={onScheduled} onArtifacts={noop} agentRows={ROWS} />
  </SidebarProvider>
);
const navOrder = () => [...document.querySelectorAll('[data-sidebar-item]')].map((el) => el.getAttribute('data-sidebar-item'));

test.skipIf(!hasDom)('switch off: the Routines row sits between Inbox and Artifacts and no group draws', async () => {
  setSuperGroupOpen(true);
  await draw(sidebar());
  const order = navOrder();
  expect(order.slice(order.indexOf('inbox'), order.indexOf('inbox') + 3)).toEqual(['inbox', 'scheduled', 'artifacts']);
  expect($('[data-sidebar-item="scheduled"] [data-scheduled-nav]')).not.toBeNull();
  expect($('[data-super-section]')).toBeNull();
});

test.skipIf(!hasDom)('switch on: the group takes the Routines row’s place, between Inbox and Artifacts, and none draws under Agents', async () => {
  adoptSuperOn(true);
  setSuperGroupOpen(true);
  await draw(sidebar());
  const order = navOrder();
  expect(order.slice(order.indexOf('inbox'), order.indexOf('inbox') + 3)).toEqual(['inbox', 'super', 'artifacts']);
  expect($('[data-scheduled-nav]')).toBeNull();
  const groups = [...document.querySelectorAll<HTMLElement>('[data-super-section]')];
  expect(groups.length).toBe(1);
  expect(groups[0].closest('[data-sidebar-item]')?.getAttribute('data-sidebar-item')).toBe('super');
  expect([...groups[0].querySelectorAll('[data-super-routine]')].map((r) => r.getAttribute('data-super-row'))).toEqual([TRIAGE, DEPS]);
});

test.skipIf(!hasDom)('a Routines row hidden in Customize leaves the group shown in its place; hiding Super threads hides the group', async () => {
  adoptSuperOn(true);
  adoptSavedSidebar({ top: ['inbox', 'scheduled', 'artifacts'], bottom: [], hidden: ['scheduled'] });
  await draw(sidebar());
  const order = navOrder();
  expect(order.slice(order.indexOf('inbox'), order.indexOf('inbox') + 3)).toEqual(['inbox', 'super', 'artifacts']);
  expect($('[data-super-section]')).not.toBeNull();
  act(() => adoptSuperOn(false));
  expect($('[data-super-section]')).toBeNull();
  expect($('[data-scheduled-nav]')).toBeNull();
  act(() => adoptSuperOn(true));
  act(() => adoptSavedSidebar({ top: ['inbox', 'scheduled', 'super', 'artifacts'], bottom: [], hidden: ['super'] }));
  expect($('[data-super-section]')).toBeNull();
  expect($('[data-scheduled-nav]')).toBeNull();
});

test.skipIf(!hasDom)('“All routines” after the routines opens the Routines page; none without routines', async () => {
  adoptSuperOn(true);
  setSuperGroupOpen(true);
  let opened = 0;
  await draw(sidebar(() => opened++));
  const rows = [...document.querySelectorAll('[data-super-section] [data-super-row], [data-super-all-routines]')];
  expect(rows.at(-1)?.hasAttribute('data-super-all-routines')).toBe(true);
  await act(async () => $<HTMLButtonElement>('[data-super-all-routines]')!.click());
  expect(opened).toBe(1);
  act(() => root!.unmount());
  resetScheduledForTests([], true);
  root = createRoot(host!);
  await act(async () => root!.render(sidebar()));
  await settle();
  expect($('[data-super-section]')).not.toBeNull();
  expect($('[data-super-all-routines]')).toBeNull();
});

test.skipIf(!hasDom)('switch on: a routine’s press shows only that routine’s thread', async () => {
  adoptSuperOn(true);
  setSuperGroupOpen(true);
  await draw(group());
  const rows = [...document.querySelectorAll<HTMLElement>('[data-super-routine]')];
  expect(rows.map((r) => r.textContent)).toEqual(['Morning triage1 new', 'Dependency check']);
  await act(async () => $(`[data-super-row="${TRIAGE}"]`)!.click());
  expect($('[data-listed]')?.dataset.listed).toBe('msg_triage');
  await act(async () => $(`[data-super-row="${TRIAGE}"]`)!.click());
  expect($('[data-listed]')?.dataset.listed).toBe('msg_triage,msg_deps,msg_other,msg_super');
});

test.skipIf(!hasDom)('routines alone keep the group’s empty line away; a routine switched off is never “Paused”, a paused super thread is', async () => {
  adoptSuperOn(true);
  setSuperGroupOpen(true);
  resetScheduledForTests([ROUTINES[0], { ...ROUTINES[1], enabled: false }], true);
  await draw(group());
  expect(document.querySelectorAll('[data-super-routine]').length).toBe(2);
  expect($('[data-super-section] .ib-side-empty')).toBeNull();
  expect($('[data-super-paused]')).toBeNull();
  act(() => root!.unmount());
  resetSuperStoreForTests();
  resetScheduledForTests(ROUTINES, true);
  globalThis.fetch = (async () => Response.json({ super: [{ id: 'sch_01M9SUPER', name: 'harbor PRs', enabled: false, triggers: [{ kind: 'github' }] }], counts: {}, sources: { github: { connected: true, state: 'ok', via: 'gh' } } })) as unknown as typeof fetch;
  root = createRoot(host!);
  await act(async () => root!.render(group()));
  await settle();
  expect($('[data-super-row="sch_01M9SUPER"] [data-super-paused]')).not.toBeNull();
  expect(document.querySelectorAll('[data-super-routine] [data-super-paused]').length).toBe(0);
});

test.skipIf(!hasDom)('a routine’s right-click Settings opens its own routine editor', async () => {
  adoptSuperOn(true);
  setSuperGroupOpen(true);
  await draw(group());
  await act(async () => void $(`[data-super-row="${DEPS}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 200 })));
  await settle();
  const item = $(`[data-super-menu="${DEPS}"] [data-row-action="routine-settings"]`);
  expect(item?.textContent).toBe('Dependency check settings');
  await act(async () => item!.click());
  expect(location.hash).toBe(`#routine=${DEPS}`);
});

test.skipIf(!hasDom)('a routine picked alone before its first run: its own name, and Settings opens its routine editor', async () => {
  adoptSuperOn(true);
  const SWEEP = 'sch_01M9ROUTINEGROUP0000000SW';
  resetScheduledForTests([...ROUTINES, { id: SWEEP, name: 'Docs link sweep', enabled: true } as unknown as InboxScheduledRow], true);
  await draw(<SuperEmpty id={routineSuperPick(SWEEP)} />);
  expect($(`[data-super-empty="${SWEEP}"] b`)?.textContent).toContain('Docs link sweep');
  await act(async () => $('[data-super-empty-settings]')!.click());
  expect(location.hash).toBe(`#routine=${SWEEP}`);
});

test.skipIf(!hasDom)('a routine picked alone that is gone: the normal empty state, never a super thread’s', async () => {
  adoptSuperOn(true);
  const { ListFilterEmpty } = await import('../components/ListFilter');
  writeListFilter({ ...NO_LIST_FILTER, supers: [routineSuperPick('sch_01M9ROUTINEGROUP0000000GO')] });
  resetListFilterForTests();
  await draw(<ListFilterEmpty onClear={noop} />);
  expect($('[data-super-empty]')).toBeNull();
  expect($('[data-list-filter-empty]')).not.toBeNull();
});

test.skipIf(!hasDom)('New super thread’s “Prompt on a schedule” sits apart, after the event choices, and opens the new routine editor; not offered where Routines are not (Windows, no linked computer with them)', async () => {
  adoptSuperOn(true);
  await draw(<SuperDialogHost />);
  act(() => openSuperDialog({ kind: 'new' }));
  await settle();
  // Its own kind: not among the sources the Event / Agent choice governs, but after the ready-made ones.
  const card = $('[data-super-source="routine"]')!;
  expect(card.closest('.sp-srcs')?.querySelector('[data-super-source="github"]')).toBeNull();
  expect($('[data-super-starter]')!.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => $('[data-super-source="routine"]')!.click());
  await settle();
  expect(location.hash).toBe('#routine=new');
  expect($('[data-super-modes]')).toBeNull();
  act(() => resetScheduledForTests(null, false));
  act(() => openSuperDialog({ kind: 'new' }));
  await settle();
  expect($('[data-super-modes]')).not.toBeNull();
  expect($('[data-super-source="routine"]')).toBeNull();
});

test.skipIf(!hasDom)('one switch: Super threads on saves nothing; “Prompt on a schedule” with Routines off turns them on with that press, then opens the editor', async () => {
  const saves: unknown[] = [];
  const answer = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/inbox/settings' && init?.method === 'POST') {
      saves.push(JSON.parse(String(init.body)).scheduled_threads);
      return Response.json({ scheduled_threads: { on: true, login: 'added' } });
    }
    return answer(input, init);
  }) as typeof fetch;
  // Routines offered here and off (the settings carry the switch, as on a Mac), none on a linked computer.
  resetScheduledForTests(null, false);
  setScheduledOn(false, true);
  adoptSuperOn(true);
  await draw(<SuperDialogHost />);
  act(() => openSuperDialog({ kind: 'new' }));
  await settle();
  expect(saves).toEqual([]);
  await act(async () => $('[data-super-source="routine"]')!.click());
  await settle();
  expect(saves).toEqual([{ on: true }]);
  expect(location.hash).toBe('#routine=new');
  expect($('[data-super-modes]')).toBeNull();
});
