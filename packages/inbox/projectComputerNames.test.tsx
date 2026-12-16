/**
 * Settings → Rows "Computer names on projects" through the window's own wiring: the one name per project that the
 * rows, the sidebar's Projects, the search box's project menu and the pins read (app/useListView.ts `useListShown`'s
 * `projectNames`), the list's title filtered to one project, and the Board's names (board/useBoardProjectNames.ts).
 *
 * What this catches: the default (on) no longer naming each linked computer on its projects, so today's look changes
 * for everyone who never touched the switch; the switch off not reaching the list or the Board, or reaching them only
 * after a reload; off, a name two projects share losing the computer that tells them apart, or this computer's own
 * project gaining one.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: nothing is fetched.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { ListModel, MachineView, ProjectFolder } from './api';
import type { Route } from './app/route';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { useListShown } = (hasDom ? await import('./app/useListView') : {}) as typeof import('./app/useListView');
const { useBoardProjectNames } = (hasDom ? await import('./board/useBoardProjectNames') : {}) as typeof import('./board/useBoardProjectNames');
const { machinesModel } = await import('./machines');
const { adoptSavedRows, resetListLookForTests } = await import('./listLook');
const { resetListFilterForTests } = await import('./listFilter');
const { resetScheduledForTests } = await import('./scheduled/store');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const SELF = `ibx_01K${'0'.repeat(22)}S`;
const LAPTOP = `ibx_01K${'0'.repeat(22)}L`;
const AT = '2026-11-30T10:00:00.000Z';
const computer = (id: string, name: string): MachineView => ({ id, name, self: id === SELF, state: 'online', since: AT, reason: null, version: '0.29.9', address: null, both_ways: true, waiting: 0 }) as MachineView;
const MACHINES = machinesModel([computer(SELF, 'Studio'), computer(LAPTOP, 'Laptop')]);

const project = (id: string, name: string, machine?: string) =>
  ({ id, name, key: name, root: `/code/${name}`, created_at: AT, threads: 1, unread: 0, listed: 1, archived: 0, ...(machine ? { machine } : {}) }) as ProjectFolder;
// This computer (Studio): harbor and billing-svc. The linked Laptop: fern-api, quill-docs and billing-svc.
const PROJECTS = [project('prj_harbor', 'harbor'), project('prj_billing', 'billing-svc'), project('prj_fern', 'fern-api', LAPTOP), project('prj_quill', 'quill-docs', LAPTOP), project('prj_billing_l', 'billing-svc', LAPTOP)];

function row(id: string, of: ProjectFolder): InboxListRow {
  return {
    thread_id: id,
    project: { id: of.id, name: of.name },
    subject: `Thread ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: `s_${id}`, name: null },
    last_at: AT,
    last_agent_at: AT,
    last_author: 'agent',
    section: 'waiting',
    unread: true,
    unseen: 0,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [] },
    sent: null,
    resolved_at: null,
    ...((of as { machine?: string }).machine ? { machine: (of as { machine?: string }).machine } : {}),
  } as unknown as InboxListRow;
}
const SECTIONS: InboxListSection[] = [{ id: 'waiting', label: 'Waiting on you', threads: PROJECTS.map((p, i) => row(`t${i}`, p)) } as InboxListSection];
const LATEST = { sections: SECTIONS, projects: PROJECTS, tags: [] } as unknown as ListModel;

/** Today's look on main for these projects: each of the Laptop's projects names the Laptop. */
const ON = { prj_harbor: 'harbor', prj_billing: 'billing-svc', prj_fern: 'fern-api · Laptop', prj_quill: 'quill-docs · Laptop', prj_billing_l: 'billing-svc · Laptop' };
/** Off: the Laptop is named only where two projects share a name. */
const OFF = { prj_harbor: 'harbor', prj_billing: 'billing-svc', prj_fern: 'fern-api', prj_quill: 'quill-docs', prj_billing_l: 'billing-svc · Laptop' };

const stored = new Map<string, string>();
let root: ReturnType<typeof createRoot> | null = null;
let shown: ReturnType<typeof useListShown> | null = null;
let board: Map<string, string> | null = null;

beforeEach(() => {
  stored.clear();
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  resetListLookForTests();
  resetListFilterForTests();
  resetScheduledForTests();
});

afterEach(() => {
  if (hasDom) act(() => root?.unmount());
  root = null;
  shown = null;
  board = null;
  resetStorageBackend();
  resetListLookForTests();
  resetListFilterForTests();
  resetScheduledForTests();
  if (hasDom) document.body.innerHTML = '';
});

function Harness({ route }: { route: Route }) {
  shown = useListShown({
    latest: LATEST,
    projects: PROJECTS,
    route,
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
  board = useBoardProjectNames(PROJECTS, MACHINES.names);
  return null;
}

function mount(route: Route) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Harness route={route} />));
}

const INBOX = { page: 'inbox', project: null, thread: null } as Route;
const names = () => Object.fromEntries(shown!.projectNames);
/** The server's saved look arriving, as a settings read on load or a save's `event: rows` brings it. */
const savedLook = (rows: string[], rev: number) => act(() => adoptSavedRows(rows, rev, -1));

test.skipIf(!hasDom)('on (never touched): every linked computer is named on its projects, the list and the Board, as before the switch', () => {
  mount(INBOX);
  expect(names()).toEqual(ON);
  expect(Object.fromEntries(board!)).toEqual(ON);
  savedLook(['smallNames'], 1);
  expect([names(), Object.fromEntries(board!)]).toEqual([ON, ON]);
});

test.skipIf(!hasDom)('off: the list and the Board name the computer only where two projects share a name, at once; on again is the look before', () => {
  mount(INBOX);
  savedLook(['smallNames', 'hideMachineNames'], 1);
  expect(names()).toEqual(OFF);
  expect(Object.fromEntries(board!)).toEqual(OFF);
  savedLook(['smallNames'], 2);
  expect([names(), Object.fromEntries(board!)]).toEqual([ON, ON]);
});

test.skipIf(!hasDom)("the list's title filtered to one project follows the switch", () => {
  savedLook(['smallNames'], 1);
  mount({ page: 'inbox', project: 'prj_fern', thread: null } as Route);
  expect(shown!.listTitle).toBe('fern-api · Laptop');
  savedLook(['smallNames', 'hideMachineNames'], 2);
  expect(shown!.listTitle).toBe('fern-api');
  act(() => root!.render(<Harness route={{ page: 'inbox', project: 'prj_billing_l', thread: null } as Route} />));
  expect(shown!.listTitle).toBe('billing-svc · Laptop');
});
