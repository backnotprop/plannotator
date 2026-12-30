/**
 * Priority's rows, order and "N new", through the window's own wiring (app/useListView.ts `useListShown`, drawn by the
 * real InboxList). DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Nothing is fetched.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection, InboxRankedThread } from '@plannotator/core/inbox-types';
import type { ListModel } from '../api';
import type { MachinesModel } from '../machines';
import type { Route } from '../app/route';
import type { ListSort } from '../listView';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { useListShown } = (hasDom ? await import('../app/useListView') : {}) as typeof import('../app/useListView');
const { InboxList } = (hasDom ? await import('../components/InboxList') : {}) as typeof import('../components/InboxList');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { listGroups } = await import('../held');
const { ListFilterEmpty, PriorityViewEmpty, clearedFrom } = (hasDom ? await import('../components/ListFilter') : {}) as typeof import('../components/ListFilter');
const { NO_LIST_FILTER, resetListFilterForTests, writeListFilter } = await import('../listFilter');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const SELF = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const FAR = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const T = (n: number) => `2026-11-26T10:${String(n).padStart(2, '0')}:00.000Z`;

function row(id: string, at: number, section = 'waiting', more: object = {}): InboxListRow {
  return {
    thread_id: id, project: { id: 'prj_harbor', name: 'harbor' }, subject: `Thread ${id}`, thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: `s_${id}`, name: null }, last_at: T(at), last_agent_at: T(at), last_author: 'agent',
    section, unread: false, unseen: 0, questions: { open: section === 'waiting' ? 1 : 0, picked: 0, stopped: false, holds_up: [] },
    sent: null, resolved_at: null, priority: null, latest_preview: `Words in ${id}`, ...more,
  } as unknown as InboxListRow;
}
const ranked = (id: string): InboxRankedThread => ({ thread_id: id, name: id, project: 'harbor', since: T(0), why: 'holds up the deploy', urgency: 'high', blocks: [], blocked_by: [] });
const model = (rows: InboxListRow[], ranking: InboxRankedThread[]): ListModel => {
  const sections = ['waiting', 'new', 'quiet'].map((id) => ({ id, label: id, threads: rows.filter((r) => r.section === id) })) as InboxListSection[];
  return { sections, snoozed: [], projects: [], ranking } as unknown as ListModel;
};

interface World { latest: ListModel; shown: ListModel; sort: ListSort; marks?: string[]; opened?: string[] }
/** Priority, turned on in the Inbox list the harness draws. */
const PRIORITY = { ...NO_LIST_FILTER, priority: true, viewIn: '\n\n\n' };
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

function Harness({ latest, shown, sort, marks, opened = [] }: World) {
  const far = { id: FAR, name: 'Tower', marks } as unknown as MachinesModel['linked'][number];
  const machines: MachinesModel = marks ? { self: SELF, all: [far], linked: [far], names: new Map([[FAR, 'Tower']]), away: new Set() } : { self: SELF, all: [], linked: [], names: new Map(), away: new Set() };
  const s = useListShown({
    latest, projects: [], route: { page: 'inbox', project: null, thread: null } as Route, thread: null, threadRow: null, rowPatches: new Map(), pinPatches: new Map(),
    looking: new Set(), shown: listGroups(shown), machines, hideAway: false, openedHere: { current: new Set(opened) }, heldOpen: () => null, listSort: sort, heldRead: new Set(),
    tags: { listTags: [], across: null, rowOf: () => undefined, showError: () => {}, showToast: () => {}, refreshList: async () => {}, openTag: () => {}, tagGone: () => {} },
  });
  return (
    <>
      <output data-new={s.notice?.count ?? 0} />
      <InboxList title="Inbox" path={null} sections={s.listSections ?? []} sort={s.listSortShown} filtered={false} narrow={false} phone={false} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}}
        empty={s.priorityEmpty ? <PriorityViewEmpty /> : s.listFilterEmpty ? <ListFilterEmpty onClear={() => s.setListFilter(clearedFrom(s.listFilterPicks, s.listFilterScoped))} /> : null} />
    </>
  );
}
function draw(world: World) {
  if (!root) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(<SidebarProvider><Harness {...world} /></SidebarProvider>));
}
const rowIds = () => [...new Set([...host!.querySelectorAll('.ib-lbody [data-thread-id]')].map((n) => n.getAttribute('data-thread-id')))];
const newCount = () => Number(host!.querySelector('[data-new]')!.getAttribute('data-new'));

beforeEach(() => {
  const stored = new Map([['plannotator-inbox-list-view', 'list']]);
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  resetListFilterForTests();
  writeListFilter(PRIORITY);
});
afterEach(() => {
  if (hasDom) act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  resetStorageBackend();
  resetListFilterForTests();
});

describe.skipIf(!hasDom)('the Priority view', () => {
  test('a refresh beside an open thread ranks it anew, and New then draws it at its own time', () => {
    const rows = [row('a', 9), row('b', 8), row('c', 7)];
    const before = model(rows, [ranked('a'), ranked('b'), ranked('c')]);
    draw({ latest: before, shown: before, sort: { epoch: 1, keep: null } });
    expect(rowIds()).toEqual(['a', 'b', 'c']);
    const after = model(rows, [ranked('b'), ranked('c'), ranked('a')]);
    draw({ latest: after, shown: after, sort: { epoch: 2, keep: 'a' } });
    expect(rowIds()).toEqual(['b', 'c', 'a']);
    act(() => writeListFilter(NO_LIST_FILTER));
    expect(rowIds()).toEqual(['a', 'b', 'c']);
  });

  test('a filter that hides every ranked thread says so, and Clear filters brings them back to Priority', () => {
    const world = model([row('wait', 9), row('read', 8, 'quiet', { project: { id: 'prj_other', name: 'other' } })], [ranked('wait')]);
    act(() => writeListFilter({ ...PRIORITY, projects: ['prj_other'] }));
    draw({ latest: world, shown: world, sort: { epoch: 1, keep: null } });
    expect(rowIds()).toEqual([]);
    expect(host!.textContent).not.toContain('Nothing in Priority.');
    act(() => host!.querySelector<HTMLElement>('[data-list-filter-empty-clear]')!.click());
    expect(rowIds()).toEqual(['wait']);
    expect(host!.querySelector('[data-priority-list]')).not.toBeNull();
  });

  test('nothing ranked: the view says so, and the threads that wait are behind one closed line, which opens', () => {
    const world = model([row('wait', 9), row('holds', 8, 'waiting', { questions: { open: 1, picked: 0, stopped: true, holds_up: ['the deploy'] } })], []);
    draw({ latest: world, shown: world, sort: { epoch: 1, keep: null } });
    expect(rowIds()).toEqual([]);
    expect(host!.textContent).toContain('Nothing in Priority.');
    const band = host!.querySelector<HTMLButtonElement>('[data-section-id="waits"] button.ib-band')!;
    expect([band.textContent, band.getAttribute('aria-expanded')]).toEqual(['Waiting on you 2', 'false']);
    act(() => band.click());
    expect(rowIds()).toEqual(['wait', 'holds']);
    expect(host!.querySelector('[data-priority-list], [data-priority-place]')).toBeNull();
    act(() => band.click());
    act(() => writeListFilter({ ...PRIORITY, projects: ['prj_other'] }));
    expect(host!.textContent).toContain('Nothing in Priority.');
    act(() => writeListFilter(NO_LIST_FILTER));
    expect(rowIds()).toEqual(['wait', 'holds']);
  });

  test('a ranked thread that is shipping keeps its place among the ranked', () => {
    const world = model([row('a', 9), row('ship', 8, 'quiet', { ship_it: { at: T(1) } }), row('b', 7)], [ranked('a'), ranked('ship'), ranked('b')]);
    draw({ latest: world, shown: world, sort: { epoch: 1, keep: null } });
    expect([...host!.querySelectorAll('[data-priority-place]')].map((n) => n.getAttribute('data-priority-place'))).toEqual(['1', '2', '3']);
    expect(rowIds()).toEqual(['a', 'ship', 'b']);
  });

  test('a thread the person added says only that, unless its agent is stopped; one an agent ranked with no reason says what it asks', () => {
    const added = (id: string): InboxRankedThread => ({ ...ranked(id), why: null, urgency: null, added: T(0) });
    const asking = { questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: 'Keep the old columns?' } };
    const world = model([row('stopped', 9, 'waiting', { questions: { open: 1, picked: 0, stopped: true, holds_up: [], prompt: 'Approve the key?' } }), row('asks', 8, 'waiting', asking), row('news', 7, 'quiet'), row('agents', 6, 'waiting', asking)], [added('stopped'), added('asks'), added('news'), { ...ranked('agents'), why: null, urgency: null }]);
    draw({ latest: world, shown: world, sort: { epoch: 1, keep: null } });
    expect(rowIds()).toEqual(['stopped', 'asks', 'news', 'agents']);
    expect([...host!.querySelectorAll('[data-priority-reason]')].map((n) => n.textContent)).toEqual(['Approve the key?', 'Keep the old columns?']);
    expect([...host!.querySelectorAll('[data-priority-end]')].map((n) => n.textContent)).toEqual(['Stopped', 'You added it', 'You added it', 'Decision needed']);
  });

  test('a thread the person added in another window takes its place at once; one an agent ranked meanwhile waits', () => {
    const own: InboxRankedThread = { ...ranked('own'), why: null, urgency: null, added: T(0) };
    const rows = [row('a', 9), row('b', 8), row('own', 7), row('agents', 6)];
    const shown = model(rows, [ranked('a'), ranked('b')]);
    draw({ latest: shown, shown, sort: { epoch: 1, keep: null } });
    draw({ latest: model(rows, [ranked('a'), own, ranked('b')]), shown, sort: { epoch: 1, keep: null } });
    expect(rowIds()).toEqual(['a', 'own', 'b']);
    expect(newCount()).toBe(0);
    draw({ latest: model(rows, [ranked('agents'), ranked('b'), ranked('a'), own]), shown, sort: { epoch: 1, keep: null } });
    expect(rowIds()).toEqual(['a', 'own', 'b']);
    expect(newCount()).toBe(1);
  });

  test('a thread opened here that an agent ranked since, already read elsewhere, is said to be new', () => {
    const shown = model([row('wait', 9), row('opened', 1, 'quiet')], [ranked('wait')]);
    draw({ latest: shown, shown, sort: { epoch: 1, keep: null }, opened: ['opened'] });
    const latest = model([row('wait', 9), row('opened', 12, 'waiting')], [ranked('opened'), ranked('wait')]);
    draw({ latest, shown, sort: { epoch: 1, keep: null }, opened: ['opened'] });
    expect(rowIds()).toEqual(['wait']);
    expect(newCount()).toBe(1);
  });
});
