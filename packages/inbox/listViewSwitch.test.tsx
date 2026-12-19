/**
 * The list's three views as one choice (listViewSwitch.ts): the chips above the list (components/ViewSwitchBar.tsx)
 * and the filter menu's rows (components/ListFilter.tsx), through the window's own wiring: app/useListView.ts
 * `useListShown`, drawn by the real InboxList with its real filter button.
 *
 * What this catches: two views on at once, from either place; the chips missing from the first draw; picking the view
 * that is on, or its x, not going back to the whole list, or focus leaving the chip; Not seen not remembered across a
 * reload, or Recent activity and Last sent remembered; the full names kept beside a thread; nothing said to a screen
 * reader as Not seen turns on, or something said for a Not seen read back on load; Not seen with nothing unseen not
 * selectable, or showing no words.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: nothing is fetched.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { ListModel, ProjectFolder } from './api';
import type { MachinesModel } from './machines';
import type { Route } from './app/route';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { useListShown } = (hasDom ? await import('./app/useListView') : {}) as typeof import('./app/useListView');
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { ListFilterEmpty, RecentViewEmpty, clearedFrom } = (hasDom ? await import('./components/ListFilter') : {}) as typeof import('./components/ListFilter');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { listGroups } = await import('./held');
const { LIST_FILTER_COOKIE, resetListFilterForTests } = await import('./listFilter');
const { resetRecentViewForTests } = await import('./listRecentView');
const { resetSentViewForTests } = await import('./listSentView');
const { resetActedHereForTests } = await import('./listFilterRecent');
const { resetRecentActsForTests } = await import('./recentActs');
const { resetScheduledForTests } = await import('./scheduled/store');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const NOW = new Date(2026, 11, 4, 15, 0, 0);
const MACHINES: MachinesModel = { self: 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV', all: [], linked: [], names: new Map(), away: new Set() };
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function row(id: string, project: string, section: string, opts: { acted?: number; unread?: boolean; sent?: number } = {}): InboxListRow {
  const at = hoursAgo(5);
  return {
    thread_id: id,
    project: { id: `prj_${project}`, name: project },
    subject: `Thread ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: `s_${id}`, name: null },
    last_at: at,
    last_agent_at: at,
    last_author: 'agent',
    section,
    unread: opts.unread ?? false,
    unseen: 0,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [] },
    sent: null,
    resolved_at: null,
    ...(opts.acted !== undefined ? { acted_at: hoursAgo(opts.acted) } : {}),
    ...(opts.sent !== undefined ? { last_sent: { at: hoursAgo(opts.sent), text: `Charlie Dunn's note in ${id}` } } : {}),
  } as unknown as InboxListRow;
}
const project = (name: string) => ({ id: `prj_${name}`, name, key: name, root: `/code/${name}`, created_at: NOW.toISOString(), threads: 2, unread: 0, listed: 2, archived: 0 }) as ProjectFolder;
const PROJECTS = [project('harbor'), project('ledger'), project('fern-api')];

/**
 * fern-api's and harbor's unseen; harbor's and ledger's acted in lately; ledger's and quill's sent in. Recent activity
 * keeps harbor and ledger, Not seen fern and harbor, Last sent ledger and quill: each view its own rows.
 */
const LIST = {
  sections: [
    { id: 'waiting', label: 'Waiting on you', threads: [row('t-fern', 'fern-api', 'waiting', { unread: true }), row('t-harbor', 'harbor', 'waiting', { acted: 2, unread: true })] },
    { id: 'sent', label: 'Sent', threads: [row('t-ledger', 'ledger', 'sent', { acted: 1, sent: 1 }), row('t-quill', 'ledger', 'sent', { sent: 3 })] },
  ] as InboxListSection[],
  snoozed: [],
  projects: PROJECTS,
} as unknown as ListModel;
/** Nothing unseen anywhere. */
const ALL_SEEN = {
  ...LIST,
  sections: LIST.sections.map((s) => ({ ...s, threads: s.threads.map((r) => ({ ...r, unread: false })) })),
} as unknown as ListModel;

const stored = new Map<string, string>();
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
let sheet: HTMLStyleElement | null = null;
let latest: ListModel = LIST;

function freshPage() {
  resetListFilterForTests();
  resetRecentViewForTests();
  resetSentViewForTests();
  resetScheduledForTests();
  resetActedHereForTests();
  resetRecentActsForTests();
}

beforeEach(() => {
  setSystemTime(NOW);
  stored.clear();
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  freshPage();
  latest = LIST;
});

afterEach(() => {
  setSystemTime();
  if (hasDom) act(() => root?.unmount());
  root = null;
  resetStorageBackend();
  freshPage();
  if (!hasDom) return;
  for (const node of document.body.querySelectorAll('[data-base-ui-portal], [role="presentation"]')) node.remove();
  host?.remove();
  host = null;
  sheet?.remove();
  sheet = null;
  document.body.innerHTML = '';
});

const INBOX = { page: 'inbox', project: null, thread: null } as Route;

/** The list as App draws it: `useListShown`'s sections, sort and filter source, and App's empty words. */
function Harness({ route }: { route: Route }) {
  const s = useListShown({
    latest,
    projects: PROJECTS,
    route,
    thread: null,
    threadRow: null,
    rowPatches: new Map(),
    pinPatches: new Map(),
    looking: new Set(),
    shown: listGroups(latest),
    machines: MACHINES,
    hideAway: false,
    openedHere: { current: new Set() },
    heldOpen: () => null,
    listSort: { epoch: 1, keep: null },
    heldRead: new Set(),
    tags: { listTags: [], across: null, rowOf: () => undefined, showError: () => {}, showToast: () => {}, dismissToast: () => {}, refreshList: async () => {}, openTag: () => {}, tagGone: () => {} },
  });
  return (
    <InboxList
      title={s.listTitle}
      path={null}
      sections={s.listSections ?? []}
      sort={s.listSortShown}
      filtered={false}
      narrow={route.thread !== null}
      phone={false}
      selectedThreadId={route.thread}
      notice={null}
      onShowNew={() => {}}
      onOpen={() => {}}
      listFilter={{ rows: s.listFilterRows, scoped: s.listFilterScoped, names: s.projectNames, filter: s.listFilterPicks, onChange: s.setListFilter, place: [route.project, route.machine, route.agent, route.tag].join('\n') }}
      empty={s.listHeld ? null : s.recentEmpty ? <RecentViewEmpty /> : s.listFilterEmpty ? <ListFilterEmpty onClear={() => s.setListFilter(clearedFrom(s.listFilterPicks, s.listFilterScoped))} /> : null}
    />
  );
}

function draw(route: Route = INBOX) {
  if (!root) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
  }
  act(() =>
    root!.render(
      <SidebarProvider>
        <Harness route={route} />
      </SidebarProvider>,
    ),
  );
}

/** A reload: what this page held in memory is gone, the cookie stays. */
function reload() {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  for (const node of document.body.querySelectorAll('[data-base-ui-portal], [role="presentation"]')) node.remove();
  freshPage();
  draw();
}

const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function settle() {
  for (let i = 0; i < 6; i += 1) await wait(0);
}
/** Base UI opens on the pointer's press, as a person's click does. */
async function press(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    target.click();
  });
  await settle();
}
async function click(target: HTMLElement) {
  await act(async () => target.click());
  await settle();
}
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const funnel = () => $('.ib-lhead [data-list-filter]')!;
const menu = () => $('[data-list-filter-menu]');
const bar = () => $('[data-view-switch]');
const pressed = () => [...document.querySelectorAll('[data-view-switch-to][aria-pressed="true"]')].map((n) => n.getAttribute('data-view-switch-to'));
const barButton = (key: string) => $(`[data-view-switch-to="${key}"]`)!;
const rowIds = () => [...new Set([...host!.querySelectorAll('.ib-lbody [data-thread-id]')].map((n) => n.getAttribute('data-thread-id')))];
const cookieNotSeen = () => (stored.has(LIST_FILTER_COOKIE) ? JSON.parse(stored.get(LIST_FILTER_COOKIE)!).notSeen === true : false);
const said = () => $('[data-recent-view-said]')?.textContent ?? '';

describe.skipIf(!hasDom)('the bar above the list', () => {
  test('the three as buttons, one pressed; a click switches; the one pressed gives back every thread, the bar and its focus staying', async () => {
    draw();
    await click(barButton('recent'));
    const buttons = [...bar()!.querySelectorAll<HTMLButtonElement>('[data-view-switch-to]')];
    expect(buttons.map((b) => [b.getAttribute('aria-label'), b.type, b.tabIndex])).toEqual([
      ['Recent activity', 'button', 0],
      ['Not seen, 2', 'button', 0],
      ['Last sent', 'button', 0],
    ]);
    expect(funnel().getAttribute('aria-label')).toBe('Filter, Recent activity on');
    await click(barButton('notSeen'));
    expect(pressed()).toEqual(['notSeen']);
    expect(cookieNotSeen()).toBe(true);
    // The funnel's name says which view is on (its accent colour shows it), with no count for it.
    expect(funnel().getAttribute('aria-label')).toBe('Filter, Not seen on');
    await click(barButton('sent'));
    expect(pressed()).toEqual(['sent']);
    expect(cookieNotSeen()).toBe(false);
    await click(barButton('recent'));
    expect(pressed()).toEqual(['recent']);
    barButton('recent').focus();
    await click(barButton('recent'));
    expect(pressed()).toEqual([]);
    expect($('[data-view-bar]')).not.toBeNull();
    expect($('[data-view-switch-done]')).toBeNull();
    expectFocusOn(barButton('recent'), 'the button pressed');
    expect(funnel().getAttribute('aria-label')).toBe('Filter');
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
    // From Not seen, the picked button again: the plain list, and the cookie forgets it.
    await click(barButton('notSeen'));
    expect(pressed()).toEqual(['notSeen']);
    expect(rowIds().length).toBeLessThan(4);
    await click(barButton('notSeen'));
    expect(pressed()).toEqual([]);
    expect(cookieNotSeen()).toBe(false);
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
  });

  test('the chips are in the first draw, none pressed, no x', () => {
    draw();
    expect([...$('[data-view-bar]')!.querySelectorAll('[data-view-switch-to]')].map((n) => n.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
    expect(bar()).toBeNull();
    expect($('[data-view-switch-clear]')).toBeNull();
  });

  test('the x on the chip that is on gives back every thread, focus staying on the chip', async () => {
    draw();
    await click(barButton('notSeen'));
    const x = $('[data-view-switch-clear]')!;
    expect(x.getAttribute('aria-label')).toBe('All threads');
    expect(x.previousElementSibling).toBe(barButton('notSeen'));
    x.focus();
    await click(x);
    expect(pressed()).toEqual([]);
    expect(cookieNotSeen()).toBe(false);
    expect($('[data-view-switch-clear]')).toBeNull();
    expectFocusOn(barButton('notSeen'), 'the chip that was on');
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
  });

  test("beside a thread the buttons take their short names; at full width their full ones", async () => {
    sheet = document.createElement('style');
    sheet.textContent = readFileSync(join(import.meta.dir, 'recentView.css'), 'utf8');
    document.head.append(sheet);
    draw();
    await click(barButton('recent'));
    const shown = () =>
      [...bar()!.querySelectorAll('[data-view-switch-to] .ib-vsw-t')].filter((n) => getComputedStyle(n).display !== 'none').map((n) => n.textContent);
    expect(shown()).toEqual(['Recent activity', 'Not seen', 'Last sent']);
    // A thread opened beside it (drawn anew: happy-dom keeps an element's computed style when only an ancestor changes).
    act(() => root!.unmount());
    root = null;
    host?.remove();
    draw({ ...INBOX, thread: 't-fern' });
    expect(shown()).toEqual(['Recent', 'Not seen', 'Sent']);
  });

  test('the whole menu switches the same way: its view rows ticked while on, a pick closes it', async () => {
    draw();
    await press(funnel());
    await press($('[data-list-filter-menu] [data-list-filter-recent]')!);
    expect(menu()).toBeNull();
    expect(pressed()).toEqual(['recent']);
    await press(funnel());
    await press($('[data-list-filter-menu] [data-list-filter-not-seen]')!);
    expect(menu()).toBeNull();
    expect(pressed()).toEqual(['notSeen']);
    await press(funnel());
    expect($('[data-list-filter-menu] [data-list-filter-not-seen]')!.getAttribute('aria-checked')).toBe('true');
    expect($('[data-list-filter-menu] [data-list-filter-recent]')!.getAttribute('aria-checked')).toBe('false');
    await press($('[data-list-filter-menu] [data-list-filter-sent]')!);
    expect(pressed()).toEqual(['sent']);
    expect(cookieNotSeen()).toBe(false);
  });
});

describe.skipIf(!hasDom)('a reload, and what is said', () => {
  test('Not seen survives a reload, the bar with it (the way out), unsaid; Recent activity and Last sent end with the page', async () => {
    draw();
    await click(barButton('notSeen'));
    await settle();
    expect(said()).toBe('Not seen');
    reload();
    await settle();
    expect(pressed()).toEqual(['notSeen']);
    expect(rowIds()).toEqual(['t-fern', 't-harbor']);
    expect(said()).toBe('');
    await click(barButton('recent'));
    await settle();
    expect(said()).toContain('Recent activity');
    reload();
    expect(bar()).toBeNull();
    await click(barButton('sent'));
    reload();
    expect(bar()).toBeNull();
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
  });

  test('a long count draws "99+" on its button, its name keeping the exact count', async () => {
    const many = Array.from({ length: 120 }, (_, i) => row(`t-many-${i}`, 'harbor', 'waiting', { unread: true }));
    latest = { ...LIST, sections: [{ id: 'waiting', label: 'Waiting on you', threads: many }] } as unknown as ListModel;
    draw();
    await click(barButton('recent'));
    expect(barButton('notSeen').querySelector('.ib-vsw-n')?.textContent).toBe('99+');
    expect(barButton('notSeen').getAttribute('aria-label')).toBe('Not seen, 120');
  });

  test("Not seen with nothing unseen: still a pick, no count on its button, the filter's own words in the list", async () => {
    latest = ALL_SEEN;
    draw();
    expect(barButton('notSeen').querySelector('.ib-vsw-n')).toBeNull();
    await click(barButton('notSeen'));
    expect(pressed()).toEqual(['notSeen']);
    expect(barButton('notSeen').getAttribute('aria-label')).toBe('Not seen');
    expect(barButton('notSeen').querySelector('.ib-vsw-n')).toBeNull();
    expect(rowIds()).toEqual([]);
    expect($('[data-list-filter-empty]')).not.toBeNull();
  });
});
