/**
 * The list's Drafts view (listDraftsView.ts, app/useDraftsView.ts, components/DraftThreadRows.tsx), there only while
 * "New threads as drafts" is on, through the window's own wiring: app/useListView.ts `useListShown`, drawn by the real
 * InboxList.
 *
 * What this catches: the view offered with the switch off or with nothing unsent; an unsent new thread missing, under
 * the wrong heading, in New, or in another project's list; a reply's thread missing or drawn above the new threads; a
 * draft's row with the wrong name, agent or time, or opening nothing; two views on at once; the view outliving Escape,
 * the list it was turned on in, or the switch.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: nothing is fetched.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { InboxListRow, InboxListSection, InboxReplyDraftRow } from '@plannotator/core/inbox-types';
import type { DraftView, ListModel, ProjectFolder } from './api';
import type { MachinesModel } from './machines';
import type { Route } from './app/route';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { leaveRecentViewOnEscape, useListShown } = (hasDom ? await import('./app/useListView') : {}) as typeof import('./app/useListView');
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { DraftThreadRows } = (hasDom ? await import('./components/DraftThreadRows') : {}) as typeof import('./components/DraftThreadRows');
const { ListFilterEmpty, RecentViewEmpty } = (hasDom ? await import('./components/ListFilter') : {}) as typeof import('./components/ListFilter');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { listGroups } = await import('./held');
const { listStops } = await import('./listRows');
const { shortTime } = await import('./format');
const { resetListFilterForTests } = await import('./listFilter');
const { resetDraftsViewForTests } = await import('./listDraftsView');
const { resetRecentViewForTests } = await import('./listRecentView');
const { resetSentViewForTests } = await import('./listSentView');
const { resetViewChipsForTests } = await import('./listViewSwitch');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const NOW = new Date(2026, 11, 28, 15, 0, 0);
const MACHINES: MachinesModel = { self: 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV', all: [], linked: [], names: new Map(), away: new Set() };
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const project = (name: string) => ({ id: `prj_${name}`, name, key: name, root: `/code/${name}`, created_at: NOW.toISOString(), threads: 2, unread: 0, listed: 2, archived: 0 }) as ProjectFolder;
const PROJECTS = [project('harbor'), project('ledger')];

function row(id: string, name: string, over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project: { id: `prj_${name}`, name },
    subject: `Thread ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: `s_${id}`, name: null },
    last_at: hoursAgo(5),
    last_agent_at: hoursAgo(5),
    last_author: 'agent',
    section: 'new',
    unread: false,
    unseen: 0,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [] },
    sent: null,
    resolved_at: null,
    ...over,
  } as unknown as InboxListRow;
}
const reply = (id: string, name: string, saved: number) =>
  ({ ...row(id, name), unsent: { reply_at: hoursAgo(saved), picks: 0, comments: 0 }, reply_preview: `Words for ${id}` }) as unknown as InboxReplyDraftRow;
const draft = (id: string, over: Partial<DraftView> = {}): DraftView =>
  ({ id, body: '', to: null, project: null, files: [], updated_at: hoursAgo(1), status: 'none', ...over }) as unknown as DraftView;

const LIST = {
  sections: [{ id: 'new', label: 'New', threads: [row('t-plain', 'harbor'), row('t-older', 'harbor'), row('t-newer', 'ledger')] }] as InboxListSection[],
  snoozed: [],
  projects: PROJECTS,
} as unknown as ListModel;
const NAMED = draft('drf_named', { body: 'Move the invoices over.\nBoth tables.', thread_name: 'Invoice move', project: { id: 'prj_ledger', root: '/code/ledger', name: 'ledger' }, to: { host: 'claude-code', session: 's_1', project_root: '/code/ledger', project_name: 'ledger' } as DraftView['to'], status: 'live', updated_at: hoursAgo(2) });
const WORDS = draft('drf_words', { body: 'Why does the harbor job run twice?\nIt did on Monday.', updated_at: hoursAgo(3) });
const EMPTY = draft('drf_empty', { files: [{ id: 'f', name: '' }] as unknown as DraftView['files'], updated_at: hoursAgo(4) });
const REPLIES = [reply('t-older', 'harbor', 6), reply('t-newer', 'ledger', 2)];
const INBOX = { page: 'inbox', project: null, thread: null } as Route;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
let opened: string[] = [];
let given: { on: boolean; drafts: DraftView[] | null; replies: InboxReplyDraftRow[] };

function freshPage() {
  resetListFilterForTests();
  resetDraftsViewForTests();
  resetRecentViewForTests();
  resetSentViewForTests();
  resetViewChipsForTests();
}

beforeEach(() => {
  setSystemTime(NOW);
  const stored = new Map<string, string>();
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  freshPage();
  opened = [];
  given = { on: true, drafts: [NAMED, WORDS, EMPTY], replies: REPLIES };
});

afterEach(() => {
  setSystemTime();
  if (hasDom) act(() => root?.unmount());
  root = null;
  resetStorageBackend();
  freshPage();
  host?.remove();
  host = null;
});

const SHOWN = listGroups(LIST);
const SORT = { epoch: 1, keep: null };

function Harness({ route }: { route: Route }) {
  const s = useListShown({
    latest: LIST,
    projects: PROJECTS,
    route,
    thread: null,
    threadRow: null,
    rowPatches: new Map(),
    pinPatches: new Map(),
    looking: new Set(),
    shown: SHOWN,
    machines: MACHINES,
    hideAway: false,
    openedHere: { current: new Set() },
    heldOpen: () => null,
    listSort: SORT,
    heldRead: new Set(),
    tags: { listTags: [], across: null, rowOf: () => undefined, showError: () => {}, showToast: () => {}, dismissToast: () => {}, refreshList: async () => {}, openTag: () => {}, tagGone: () => {} },
    draftsGiven: given,
  });
  return (
    <InboxList
      title={s.listTitle}
      path={null}
      sections={s.listSections ?? []}
      sort={s.listSortShown}
      filtered={false}
      narrow={false}
      selectedThreadId={route.thread}
      notice={null}
      onShowNew={() => {}}
      onOpen={(r) => opened.push(r.thread_id)}
      lead={<DraftThreadRows lead={s.draftsLead} phone={false} openId={route.thread} onOpen={(d) => opened.push(d.id)} />}
      listFilter={{ rows: s.listFilterRows, scoped: s.listFilterScoped, names: s.projectNames, filter: s.listFilterPicks, onChange: s.setListFilter, inPriority: s.inPriority, inDrafts: s.inDrafts, place: [route.project, route.machine, route.agent, route.tag].join('\n') }}
      empty={s.recentEmpty ? <RecentViewEmpty /> : s.listFilterEmpty ? <ListFilterEmpty onClear={() => {}} /> : null}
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

const at = <T extends HTMLElement = HTMLElement>(selector: string) => host!.querySelector<T>(selector);
const tab = () => at<HTMLButtonElement>('[data-view-switch-to="drafts"]');
const click = (el: HTMLElement | null) => act(async () => el!.click());
/** The body's headings and rows, top to bottom, once each. */
const shape = () => {
  const seen = [...host!.querySelectorAll('.ib-lbody .ib-band, .ib-lbody [data-thread-id]')].map((el) => el.getAttribute('data-thread-id') ?? (el.firstChild?.textContent ?? '').trim());
  return seen.filter((name, index) => seen.indexOf(name) === index);
};

describe.skipIf(!hasDom)("the list's Drafts view", () => {
  test('is offered only while the switch is on and something is unsent', () => {
    draw();
    expect(tab()?.textContent).toBe('Drafts');
    given = { ...given, on: false };
    draw();
    expect(tab()).toBeNull();
    given = { on: true, drafts: [], replies: [] };
    draw();
    expect(tab()).toBeNull();
  });

  test('lists the new threads, then the threads with an unsent reply; New holds no draft', async () => {
    draw();
    expect(shape().some((name) => name.startsWith('drf_'))).toBe(false);
    await click(tab());
    expect(shape()).toEqual(['New threads', 'drf_named', 'drf_words', 'drf_empty', 'Replies', 't-newer', 't-older']);
    // The arrow keys and J / K read the same order.
    expect(listStops(at('.ib-lbody')!).map((stop) => stop.row)).toEqual(['drf_named', 'drf_words', 'drf_empty', 't-newer', 't-older']);
    await click(at('[data-view-switch-new]'));
    expect(shape().some((name) => name.startsWith('drf_'))).toBe(false);
    expect(shape()).toContain('t-plain');
  });

  test('a row says the typed name, else the first words, else "New thread", whom it is for and when it was saved', async () => {
    draw();
    await click(tab());
    const said = (id: string) => {
      const el = at(`[data-thread-id="${id}"]`)!;
      return [el.querySelector('.ib-title')!.textContent, el.querySelector('.ib-p')!.textContent, el.querySelector('.ib-t')!.textContent];
    };
    expect(said('drf_named')).toEqual(['Invoice move', 'Claude Code · ledger', shortTime(NAMED.updated_at)]);
    expect(said('drf_words')).toEqual(['Why does the harbor job run twice?', 'No agent', shortTime(WORDS.updated_at)]);
    expect(said('drf_empty')[0]).toBe('New thread');
    await click(at('[data-thread-id="drf_words"]'));
    await click(at('[data-thread-id="t-newer"]'));
    expect(opened).toEqual(['drf_words', 't-newer']);
  });

  test("a project's list shows its own drafts, a machine's or an agent's only replies", async () => {
    const ledger = { ...INBOX, project: 'prj_ledger' } as Route;
    draw(ledger);
    await click(tab());
    expect(shape()).toEqual(['New threads', 'drf_named', 'Replies', 't-newer']);
    given = { ...given, replies: [REPLIES[0]!], drafts: [WORDS] };
    draw(ledger);
    // Still on, so still offered; nothing here says so in the Drafts page's words.
    expect(tab()?.getAttribute('aria-pressed')).toBe('true');
    expect(at('[data-drafts-view-empty]')?.textContent).toStartWith('No drafts.');
  });

  test('is one view with the others, and ends on Escape, another list and the switch', async () => {
    draw();
    await click(at('[data-view-switch-to="notSeen"]'));
    await click(tab());
    expect([...host!.querySelectorAll('[data-view-switch-to][aria-pressed="true"]')].map((el) => el.getAttribute('data-view-switch-to'))).toEqual(['drafts']);
    await click(at('[data-view-switch-to="recent"]'));
    expect(tab()?.getAttribute('aria-pressed')).toBe('false');

    const on = async () => {
      if (tab()!.getAttribute('aria-pressed') === 'false') await click(tab());
      expect(at('[data-draft-thread]')).not.toBeNull();
    };
    const off = () => expect(at('[data-draft-thread]')).toBeNull();
    await on();
    act(() => leaveRecentViewOnEscape(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }), INBOX));
    off();
    await on();
    draw({ ...INBOX, project: 'prj_ledger' } as Route);
    draw();
    off();
    await on();
    given = { ...given, on: false };
    draw();
    given = { ...given, on: true };
    draw();
    off();
  });
});
