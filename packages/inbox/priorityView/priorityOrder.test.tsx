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
const { LIST_FILTER_COOKIE, NO_LIST_FILTER, resetListFilterForTests, writeListFilter } = await import('../listFilter');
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
const ranked = (id: string): InboxRankedThread => ({ thread_id: id, name: id, project: 'harbor', pinned: false, since: T(0), why: 'holds up the deploy', urgency: 'high', blocks: [], blocked_by: [] });
const model = (rows: InboxListRow[], ranking: InboxRankedThread[]): ListModel => {
  const sections = ['waiting', 'new', 'quiet'].map((id) => ({ id, label: id, threads: rows.filter((r) => r.section === id) })) as InboxListSection[];
  return { sections, snoozed: [], projects: [], ranking } as unknown as ListModel;
};

interface World { latest: ListModel; shown: ListModel; sort: ListSort; marks?: string[]; opened?: string[] }
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;

function Harness({ latest, shown, sort, marks, opened = [] }: World) {
  const far = { id: FAR, name: 'Tower', marks } as unknown as MachinesModel['linked'][number];
  const machines: MachinesModel = marks ? { self: SELF, all: [far], linked: [far], names: new Map([[FAR, 'Tower']]), away: new Set() } : { self: SELF, all: [], linked: [], names: new Map(), away: new Set() };
  const s = useListShown({
    latest, projects: [], route: { page: 'inbox', project: null, thread: null } as Route, thread: null, threadRow: null, rowPatches: new Map(), pinPatches: new Map(),
    looking: new Set(), shown: listGroups(shown), machines, hideAway: false, openedHere: { current: new Set(opened) }, heldOpen: () => null, listSort: sort, heldRead: new Set(),
    tags: { listTags: [], across: null, rowOf: () => undefined, showError: () => {}, showToast: () => {}, dismissToast: () => {}, refreshList: async () => {}, openTag: () => {}, tagGone: () => {} },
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
  const stored = new Map([[LIST_FILTER_COOKIE, JSON.stringify({ priority: true })], ['plannotator-inbox-list-view', 'list']]);
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  resetListFilterForTests();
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

  test('a pin on a linked computer that sends no ranking is above the waiting threads', () => {
    const pinned = row('pin', 1, 'quiet', { machine: FAR, priority: { person: true, at: T(1), ask: null } });
    const world = model([row('wait', 9, 'waiting', { machine: SELF }), pinned], []);
    // What 0.29.51 says of itself.
    draw({ latest: world, shown: world, sort: { epoch: 1, keep: null }, marks: ['priority', 'priority-items'] });
    expect(rowIds()).toEqual(['pin', 'wait']);
    expect(host!.querySelector('[data-thread-id="pin"]')!.textContent).toContain('Pinned');
    expect(host!.querySelector('[data-thread-id="pin"]')!.textContent).not.toContain('Pinned by you');
    // One that sends a ranking says there which are the person's: a command's add is not.
    draw({ latest: world, shown: world, sort: { epoch: 2, keep: null }, marks: ['priority', 'priority-items', 'ranking'] });
    expect(rowIds()).toEqual(['wait', 'pin']);
  });

  test('pins that change places among themselves do not sort Priority again', () => {
    const pinned = { priority: { person: true, at: T(1), ask: null } };
    const pin = (id: string) => ({ ...ranked(id), pinned: true });
    const far = (id: string, at: number) => row(id, at, 'quiet', { machine: FAR, ...pinned });
    const world = (rows: InboxListRow[], ranking: InboxRankedThread[]) => {
      const now = model(rows, ranking);
      draw({ latest: now, shown: now, sort: { epoch: 1, keep: null }, marks: ['priority', 'priority-items'] });
      return rowIds();
    };
    const [p, q] = [row('p', 5, 'quiet', { machine: SELF, ...pinned }), row('q', 4, 'quiet', { machine: SELF, ...pinned })];
    const [a, b] = [row('a', 9, 'waiting', { machine: SELF }), row('b', 8, 'waiting', { machine: SELF })];
    const first = world([a, b, p, q, far('x', 3), far('y', 2)], [pin('p'), pin('q'), ranked('a'), ranked('b')]);
    expect(first.slice(-2)).toEqual(['a', 'b']);
    // A pin's `blocks` changed, and the ranked threads moved with it.
    expect(world([a, b, p, q, far('x', 3), far('y', 2)], [pin('q'), pin('p'), ranked('b'), ranked('a')])).toEqual(first);
    // A message in the older computer's pin.
    expect(world([a, b, p, q, far('y', 12), far('x', 3)], [pin('p'), pin('q'), ranked('b'), ranked('a')])).toEqual(first);
  });

  test('a filter that hides every waiting thread says so, and Clear filters brings them back to Priority', () => {
    const world = model([row('wait', 9), row('read', 8, 'quiet', { project: { id: 'prj_other', name: 'other' } })], []);
    act(() => writeListFilter({ ...NO_LIST_FILTER, priority: true, projects: ['prj_other'] }));
    draw({ latest: world, shown: world, sort: { epoch: 1, keep: null } });
    expect(rowIds()).toEqual([]);
    expect(host!.textContent).not.toContain('Nothing waits on you.');
    act(() => host!.querySelector<HTMLElement>('[data-list-filter-empty-clear]')!.click());
    expect(rowIds()).toEqual(['wait']);
    expect(host!.querySelector('[data-priority-list]')).not.toBeNull();
  });

  test('a ranked thread that is shipping keeps its place among the ranked', () => {
    const world = model([row('a', 9), row('ship', 8, 'quiet', { ship_it: { at: T(1) } }), row('b', 7)], [ranked('a'), ranked('ship'), ranked('b')]);
    draw({ latest: world, shown: world, sort: { epoch: 1, keep: null } });
    expect([...host!.querySelectorAll('[data-priority-place]')].map((n) => n.getAttribute('data-priority-place'))).toEqual(['1', '2', '3']);
    expect(rowIds()).toEqual(['a', 'ship', 'b']);
  });

  test('a thread opened here that an agent asked in since, already read elsewhere, is said to be new', () => {
    const shown = model([row('wait', 9), row('opened', 1, 'quiet')], []);
    const latest = model([row('wait', 9), row('opened', 12, 'waiting')], []);
    draw({ latest, shown, sort: { epoch: 1, keep: null }, opened: ['opened'] });
    expect(rowIds()).toEqual(['wait']);
    expect(newCount()).toBe(1);
  });
});
