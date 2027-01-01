/**
 * "Last sent", a view of the list beside Recent activity (listSentView.ts; the bar components/ViewSwitchBar.tsx; the
 * menu's row components/ListFilter.tsx), through the window's own wiring: app/useListView.ts `useListShown`, which App
 * reads, drawn by the real InboxList with its real filter button.
 *
 * What this catches: the menu row missing, moved from under Recent activity, given a count or a tick, or the menu left
 * open after it; the list left in its groups, or a thread the person never sent anything in kept; the order not by
 * the last send; a row's preview still the thread's latest message (or a "You:" on it), also for a send with no line, or its time still the
 * thread's own; Done or Escape not leaving the view, or the rows not coming back as they were; the two views shown
 * together; a real filter that stops applying under it; no empty line when nothing was ever sent.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: nothing is fetched.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { ListModel, ProjectFolder } from './api';
import type { MachinesModel } from './machines';
import type { Route } from './app/route';
import { shortTime } from './format';

const hasDom = typeof document !== 'undefined';
const { act } = (hasDom ? await import('react') : {}) as typeof import('react');
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { useListShown, listPlaceOf } = (hasDom ? await import('./app/useListView') : {}) as typeof import('./app/useListView');
const { leaveRecentViewOnEscape } = (hasDom ? await import('./app/listEscape') : {}) as typeof import('./app/listEscape');
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { ListFilterEmpty, RecentViewEmpty, clearedFrom } = (hasDom ? await import('./components/ListFilter') : {}) as typeof import('./components/ListFilter');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { listGroups } = await import('./held');
const { resetListFilterForTests } = await import('./listFilter');
const { resetRecentViewForTests } = await import('./listRecentView');
const { resetSentViewForTests, showSentView, leaveSentView } = await import('./listSentView');
const { ROWS_COOKIE, adoptSavedRows, resetListLookForTests } = await import('./listLook');
const { resetActedHereForTests } = await import('./listFilterRecent');
const { resetRecentActsForTests } = await import('./recentActs');
const { resetScheduledForTests } = await import('./scheduled/store');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const NOW = new Date(2026, 10, 26, 15, 0, 0);
const SELF = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const MACHINES: MachinesModel = { self: SELF, all: [], linked: [], names: new Map(), away: new Set() };
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function row(id: string, project: string, section: string, opts: { last: number; sent?: { ago: number; text: string }; acted?: number; unread?: boolean } = { last: 1 }): InboxListRow {
  const at = hoursAgo(opts.last);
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
    latest_preview: `Agent words in ${id}`,
    ...(opts.sent ? { last_sent: { at: hoursAgo(opts.sent.ago), text: opts.sent.text } } : {}),
    ...(opts.acted !== undefined ? { acted_at: hoursAgo(opts.acted) } : {}),
  } as unknown as InboxListRow;
}
const project = (name: string) => ({ id: `prj_${name}`, name, key: name, root: `/code/${name}`, created_at: NOW.toISOString(), threads: 2, unread: 0, listed: 2, archived: 0 }) as ProjectFolder;
const PROJECTS = [project('harbor'), project('ledger'), project('fern-api')];

/**
 * harbor's newest message is the agent's, but Charlie Dunn's send there is two days old; ledger's send is an hour old;
 * fern-api's thread never had a send; quill's answers were sent yesterday.
 */
const SENT = {
  sections: [
    { id: 'waiting', label: 'Waiting on you', threads: [row('t-harbor', 'harbor', 'waiting', { last: 0.5, sent: { ago: 48, text: 'Rotate the read-only keys first.' }, unread: true }), row('t-fern', 'fern-api', 'waiting', { last: 2, unread: true })] },
    { id: 'sent', label: 'Sent', threads: [row('t-ledger', 'ledger', 'sent', { last: 1, sent: { ago: 1, text: 'Match the bank lines first.' }, acted: 1 }), row('t-quill', 'ledger', 'sent', { last: 24, sent: { ago: 24, text: 'Answered 2 questions.' } })] },
  ] as InboxListSection[],
  snoozed: [],
  projects: PROJECTS,
} as unknown as ListModel;
const NEVER = {
  sections: [{ id: 'waiting', label: 'Waiting on you', threads: [row('t-fern', 'fern-api', 'waiting', { last: 2, unread: true })] }] as InboxListSection[],
  snoozed: [],
  projects: PROJECTS,
} as unknown as ListModel;

const stored = new Map<string, string>();
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
let latest: ListModel = SENT;

beforeEach(() => {
  setSystemTime(NOW);
  stored.clear();
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  resetListFilterForTests();
  resetRecentViewForTests();
  resetSentViewForTests();
  resetScheduledForTests();
  resetActedHereForTests();
  resetRecentActsForTests();
  resetListLookForTests();
  adoptSavedRows(['smallNames'], 1);
  latest = SENT;
});

afterEach(() => {
  setSystemTime();
  if (hasDom) act(() => root?.unmount());
  root = null;
  resetStorageBackend();
  resetListFilterForTests();
  resetRecentViewForTests();
  resetSentViewForTests();
  resetScheduledForTests();
  resetListLookForTests();
  if (!hasDom) return;
  for (const node of document.body.querySelectorAll('[data-base-ui-portal], [role="presentation"]')) node.remove();
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

const INBOX = { page: 'inbox', project: null, thread: null } as Route;

/** The list as App draws it: `useListShown`'s sections, sort and filter source, and App's empty words. */
function Harness({ route, phone = false }: { route: Route; phone?: boolean }) {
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
    tags: { listTags: [], across: null, rowOf: () => undefined, showError: () => {}, showToast: () => {}, refreshList: async () => {}, openTag: () => {}, tagGone: () => {} },
  });
  return (
    <InboxList
      title={s.listTitle}
      path={null}
      sections={s.listSections ?? []}
      sort={s.listSortShown}
      filtered={false}
      narrow={route.thread !== null}
      phone={phone}
      selectedThreadId={route.thread}
      notice={null}
      onShowNew={() => {}}
      onOpen={() => {}}
      listFilter={{ rows: s.listFilterRows, scoped: s.listFilterScoped, names: s.projectNames, filter: s.listFilterPicks, onChange: s.setListFilter, place: [route.project, route.machine, route.agent, route.tag].join('\n') }}
      empty={s.listHeld ? null : s.recentEmpty ? <RecentViewEmpty /> : s.listFilterEmpty ? <ListFilterEmpty onClear={() => s.setListFilter(clearedFrom(s.listFilterPicks, s.listFilterScoped))} /> : null}
    />
  );
}

function draw(route: Route = INBOX, phone = false) {
  if (!root) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
  }
  act(() =>
    root!.render(
      <SidebarProvider>
        <Harness route={route} phone={phone} />
      </SidebarProvider>,
    ),
  );
}

async function settle() {
  for (let i = 0; i < 6; i += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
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

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const funnel = () => $('.ib-lhead [data-list-filter]')!;
const menu = () => $('[data-list-filter-menu]');
/** The views' bar (ViewSwitchBar.tsx) with Last sent, or Recent activity, the one on. */
const barWith = (key: string) => $(`[data-view-switch] [data-view-switch-to="${key}"][aria-pressed="true"]`)?.closest<HTMLElement>('[data-view-switch]') ?? null;
const sentBar = () => barWith('sent');
const recentBar = () => barWith('recent');
const done = () => $('[data-view-switch-to][aria-pressed="true"]')!;
const rowIds = () => [...new Set([...host!.querySelectorAll('.ib-lbody [data-thread-id]')].map((n) => n.getAttribute('data-thread-id')))];
const bands = () => [...host!.querySelectorAll('.ib-lbody .ib-band')].map((n) => n.closest('[data-section-id]')!.getAttribute('data-section-id'));
const menuWords = () => [...menu()!.querySelectorAll('.ib-pmi')].map((n) => n.querySelector('.ib-pmi-l')?.textContent ?? '');
const rowEl = (id: string) => host!.querySelector<HTMLElement>(`.ib-lbody [data-thread-id="${id}"]`)!;
const previewIn = (id: string) => rowEl(id).querySelector('.ib-pv')?.textContent ?? null;
const timeIn = (id: string) => rowEl(id).querySelector('.ib-t')?.textContent ?? '';

async function turnOn() {
  await press(funnel());
  await press($('[data-list-filter-menu] [data-list-filter-sent]')!);
}

describe.skipIf(!hasDom)('Last sent: a view of the list, Recent activity\'s sibling', () => {
  test('its menu row sits under Recent activity and Done with no count, unticked while off; a pick closes the menu and shows the bar; ticked while on', async () => {
    draw();
    await press(funnel());
    const words = menuWords();
    expect(words.slice(words.indexOf('Recent activity'), words.indexOf('Last sent') + 1)).toEqual(['Recent activity', 'Done', 'Last sent']);
    const sentRow = $('[data-list-filter-menu] [data-list-filter-sent]')!;
    expect(sentRow.querySelector('.ib-pmi-n')).toBeNull();
    expect(sentRow.querySelector('.ib-pc-tick svg')).toBeNull();
    await press(sentRow);
    expect(menu()).toBeNull();
    expect(sentBar()).not.toBeNull();
    expect(done().getAttribute('data-view-switch-to')).toBe('sent');
    expect($('[data-view-switch-done]')).toBeNull();
    await press(funnel());
    expect($('[data-list-filter-menu] [data-list-filter-sent]')?.getAttribute('aria-checked')).toBe('true');
  });

  test("a screen reader hears the bar's words as the view turns on, not again when the list is drawn anew", async () => {
    draw();
    expect($('[data-recent-view-said]')?.textContent).toBe('');
    await turnOn();
    await settle();
    expect($('[data-recent-view-said]')?.textContent).toContain('Last sent');
    // The list drawn again with the view still on (a full-screen file closed): nothing said again.
    act(() => root!.unmount());
    root = null;
    host?.remove();
    draw();
    expect(sentBar()).not.toBeNull();
    await settle();
    expect($('[data-recent-view-said]')?.textContent).toBe('');
    // Turned on again after leaving: said again.
    await act(async () => $('[data-view-switch-new]')!.click());
    await turnOn();
    await settle();
    expect($('[data-recent-view-said]')?.textContent).toContain('Last sent');
  });

  test('one list, newest send first, only threads the person sent in; each row shows their last message and when they sent it', async () => {
    draw();
    expect(bands()).toEqual([]);
    expect(previewIn('t-harbor')).toBe('Agent words in t-harbor');
    await turnOn();
    expect(bands()).toEqual([]);
    // harbor's agent wrote half an hour ago, but its send is two days old: last.
    expect(rowIds()).toEqual(['t-ledger', 't-quill', 't-harbor']);
    expect(previewIn('t-harbor')).toBe('Rotate the read-only keys first.');
    expect(previewIn('t-quill')).toBe('Answered 2 questions.');
    expect(timeIn('t-harbor')).toContain(shortTime(hoursAgo(48)));
    expect(timeIn('t-harbor')).not.toContain(shortTime(hoursAgo(0.5)));
    // Unread stays as the row has it.
    expect(host!.querySelector('.ib-lbody .ib-u[data-thread-id="t-harbor"], .ib-lbody .ib-u [data-thread-id="t-harbor"], .ib-lbody [data-thread-id="t-harbor"] .ib-u, .ib-lbody [data-thread-id="t-harbor"].ib-u')).not.toBeNull();
    expect(host!.querySelector('.ib-lbody .ib-u[data-thread-id="t-ledger"], .ib-lbody [data-thread-id="t-ledger"].ib-u')).toBeNull();
  });

  test("a send with no line of its own shows no preview while the view is on, never the agent's later words; off, the row's own", async () => {
    // An older linked Inbox's row for a reply that only carried comments: the send is there, its line is empty.
    latest = { ...SENT, sections: [{ id: 'sent', label: 'Sent', threads: [row('t-ledger', 'ledger', 'sent', { last: 1, sent: { ago: 3, text: '' } })] }] } as unknown as ListModel;
    draw();
    expect(previewIn('t-ledger')).toBe('Agent words in t-ledger');
    await turnOn();
    expect(rowIds()).toEqual(['t-ledger']);
    expect(previewIn('t-ledger')).toBeNull();
    expect(timeIn('t-ledger')).toContain(shortTime(hoursAgo(3)));
  });

  test('New leaves it: every thread and their own previews come back', async () => {
    draw();
    await turnOn();
    await act(async () => $('[data-view-switch-new]')!.click());
    expect(sentBar()).toBeNull();
    expect(bands()).toEqual([]);
    expect(rowIds()).toEqual(['t-harbor', 't-ledger', 't-fern', 't-quill']);
    expect(previewIn('t-harbor')).toBe('Agent words in t-harbor');
  });

  test('it and Recent activity never show together: turning one on leaves the other', async () => {
    draw();
    await turnOn();
    expect(sentBar()).not.toBeNull();
    await press(funnel());
    await press($('[data-list-filter-menu] [data-list-filter-recent]')!);
    expect(recentBar()).not.toBeNull();
    expect(sentBar()).toBeNull();
    // Recent activity's own rows: only ledger was acted in.
    expect(rowIds()).toEqual(['t-ledger']);
    expect(previewIn('t-ledger')).toBe('Agent words in t-ledger');
    await turnOn();
    expect(sentBar()).not.toBeNull();
    expect(recentBar()).toBeNull();
    expect(rowIds()).toEqual(['t-ledger', 't-quill', 't-harbor']);
  });

  test('a real filter keeps applying under it, and leaving the list for another place ends it', async () => {
    draw();
    await press(funnel());
    await press($('[data-list-filter-menu] [data-list-filter-project="prj_harbor"]')!);
    await press($('[data-list-filter-menu] [data-list-filter-project="prj_fern-api"]')!);
    await act(async () => void menu()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle();
    await turnOn();
    // The two picks keep harbor's and fern-api's; fern-api's never had a send.
    expect(rowIds()).toEqual(['t-harbor']);
    draw({ ...INBOX, project: 'prj_harbor' });
    expect(sentBar()).toBeNull();
    draw(INBOX);
    expect(sentBar()).toBeNull();
  });

  for (const form of ['narrow', 'phone'] as const) {
    test(`Thread name first with Preview off: a ${form} row is two lines as before, and shows the last message while the view is on`, async () => {
      stored.set(ROWS_COOKIE, 'titleFirst,hidePreview');
      resetListLookForTests();
      const route = form === 'narrow' ? { ...INBOX, thread: 't-fern' } : INBOX;
      const line3 = form === 'narrow' ? '.ib-l3' : '.ib-m3';
      draw(route, form === 'phone');
      expect(rowEl('t-harbor').querySelector(line3)).toBeNull();
      expect(previewIn('t-harbor')).toBeNull();
      if (form === 'narrow') await turnOn();
      else act(() => showSentView(listPlaceOf(route)!));
      expect(previewIn('t-harbor')).toBe('Rotate the read-only keys first.');
      expect(previewIn('t-ledger')).toBe('Match the bank lines first.');
      if (form === 'narrow') await act(async () => $('[data-view-switch-new]')!.click());
      else act(() => leaveSentView());
      expect(rowEl('t-harbor').querySelector(line3)).toBeNull();
      expect(previewIn('t-harbor')).toBeNull();
    });
  }

  test('nothing ever sent: one quiet line', async () => {
    latest = NEVER;
    draw();
    await turnOn();
    expect(rowIds()).toEqual([]);
    expect($('[data-sent-view-empty]')?.textContent?.trim()).toBe('Nothing sent yet.');
    expect($('[data-recent-view-empty]')).toBeNull();
  });

  test("Escape (the window ladder's last rung, no shortcut of its own) leaves it, not while a thread is open", async () => {
    let route: Route = INBOX;
    const rung = (event: KeyboardEvent) => leaveRecentViewOnEscape(event, route);
    window.addEventListener('keydown', rung);
    try {
      draw();
      await turnOn();
      route = { ...INBOX, thread: 't-ledger' };
      draw(route);
      await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
      expect(sentBar()).not.toBeNull();
      route = INBOX;
      draw(route);
      await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
      expect(sentBar()).toBeNull();
      expect(bands()).toEqual([]);
    } finally {
      window.removeEventListener('keydown', rung);
    }
  });
});
