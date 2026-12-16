/**
 * A saved Super thread pick in the list's filter (listFilter.ts `supers`) across a page load, through the window's own
 * wiring: the list as drawn (app/useListView.ts `useListShown`) and the funnel's badge (components/ListFilter.tsx).
 *
 * What this catches: the pick stripped while the settings are not read yet (the switch reads off until then) and left
 * stripped once they read it on, so a reload shows every thread under a filter the person set; and the pick applying
 * while the switch is off.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: nothing is fetched.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { ListModel, ProjectFolder } from '../api';
import type { MachinesModel } from '../machines';
import type { Route } from '../app/route';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { useListShown } = (hasDom ? await import('../app/useListView') : {}) as typeof import('../app/useListView');
const { ListFilterButton } = (hasDom ? await import('../components/ListFilter') : {}) as typeof import('../components/ListFilter');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { LIST_FILTER_COOKIE, NO_LIST_FILTER, parseListFilter, resetListFilterForTests } = await import('../listFilter');
const { resetScheduledForTests } = await import('../scheduled/store');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const NOW = new Date(2026, 11, 9, 15, 0, 0);
const HARBOR = 'sch_01M9SUPERLOAD0000000000HA';
const MACHINES: MachinesModel = { self: 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV', all: [], linked: [], names: new Map(), away: new Set() };

function row(id: string, extra: Partial<InboxListRow> = {}): InboxListRow {
  const at = new Date(NOW.getTime() - 3_600_000).toISOString();
  return {
    thread_id: id,
    project: { id: 'prj_harbor', name: 'harbor' },
    subject: `Thread ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: `s_${id}`, name: null },
    last_at: at,
    last_agent_at: at,
    last_author: 'agent',
    section: 'waiting',
    unread: true,
    unseen: 0,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [] },
    sent: null,
    resolved_at: null,
    ...extra,
  } as unknown as InboxListRow;
}
const ROWS = [row('a', { super: { id: HARBOR, name: 'harbor PRs', source: 'github', event_count: 1 } }), row('b')];
const SECTIONS: InboxListSection[] = [{ id: 'waiting', label: 'Waiting on you', threads: ROWS } as InboxListSection];
const PROJECTS = [{ id: 'prj_harbor', name: 'harbor', key: 'harbor', root: '/code/harbor', created_at: NOW.toISOString(), threads: 2, unread: 0, listed: 2, archived: 0 } as ProjectFolder];
const LATEST = { sections: SECTIONS, projects: PROJECTS, tags: [] } as unknown as ListModel;

const stored = new Map<string, string>();
let root: ReturnType<typeof createRoot> | null = null;

beforeEach(() => {
  setSystemTime(NOW);
  stored.clear();
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  // The page as it loads: a Super thread pick saved, the switch not read yet.
  stored.set(LIST_FILTER_COOKIE, JSON.stringify({ ...NO_LIST_FILTER, supers: [HARBOR] }));
  resetListFilterForTests();
  resetScheduledForTests();
  if (hasDom) adoptSuperOn(false);
});

afterEach(() => {
  setSystemTime();
  if (hasDom) {
    act(() => root?.unmount());
    adoptSuperOn(false);
    document.body.innerHTML = '';
  }
  root = null;
  resetStorageBackend();
  resetListFilterForTests();
  resetScheduledForTests();
});

let shown: ReturnType<typeof useListShown> | null = null;
function ListHarness() {
  shown = useListShown({
    latest: LATEST,
    projects: PROJECTS,
    route: { page: 'inbox', project: null, thread: null } as Route,
    thread: null,
    threadRow: null,
    rowPatches: new Map(),
    pinPatches: new Map(),
    looking: new Set(),
    shown: SECTIONS,
    machines: MACHINES,
    hideAway: false,
    openedHere: { current: new Set() },
    heldOpen: () => null,
    listSort: { epoch: 0, keep: null },
    heldRead: new Set(),
    tags: { listTags: [], across: null, rowOf: () => undefined, showError: () => {}, showToast: () => {}, dismissToast: () => {}, refreshList: async () => {}, openTag: () => {}, tagGone: () => {} },
  });
  return null;
}

function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}
const listed = () => (shown!.listSections ?? []).flatMap((section) => section.threads.map((r) => r.thread_id));

test.skipIf(!hasDom)('a saved Super thread pick waits for the switch, then narrows the list once the settings read it on, with no reload', () => {
  mount(<ListHarness />);
  expect(listed()).toEqual(['a', 'b']);
  act(() => adoptSuperOn(true));
  expect(listed()).toEqual(['a']);
  // Kept all along: the pick is still the person's.
  expect(parseListFilter(stored.get(LIST_FILTER_COOKIE) ?? null).supers).toEqual([HARBOR]);
  act(() => adoptSuperOn(false));
  expect(listed()).toEqual(['a', 'b']);
});

test.skipIf(!hasDom)("the funnel's badge counts the saved Super thread pick once the switch reads on", () => {
  const filter = parseListFilter(stored.get(LIST_FILTER_COOKIE) ?? null);
  mount(<ListFilterButton phone={false} source={{ rows: ROWS, scoped: false, names: new Map(), filter, onChange: () => {} }} />);
  expect(document.querySelector('[data-list-filter-count]')).toBeNull();
  act(() => adoptSuperOn(true));
  expect(document.querySelector('[data-list-filter-count]')?.textContent).toBe('1');
});
