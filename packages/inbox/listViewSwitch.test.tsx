/**
 * The list's three views as one choice (listViewSwitch.ts): the funnel's hover list (components/ViewPeekMenu.tsx,
 * components/useViewPeek.ts), the chips above the list (components/ViewSwitchBar.tsx) and the filter menu's rows
 * (components/ListFilter.tsx), through the window's own wiring: app/useListView.ts `useListShown`, drawn by the real
 * InboxList with its real filter button.
 *
 * What this catches: two views on at once, from any of the three places; picking the view that is on, or its x, not
 * going back to the whole list, or focus leaving the chips; a pointer only passing over the funnel opening the hover
 * list, a touch opening it, or the list taking focus, a click on its rows moving focus or blurring a reply; the list
 * showing with the funnel's tooltip, or again after the phone layout with no new rest; Escape or "More filters…" not
 * doing their part; the chips missing from the first draw, Last sent's chip shown while it is off or missing while it
 * is on; "Filter row" not hiding or showing the chips, or not remembered; Not seen not remembered across a reload, or
 * Recent activity and Last sent remembered; Priority offered with nothing in it, missing with something in it, or
 * leaving while the person stands in it; the full names kept beside a thread; nothing said to a screen reader as
 * Not seen turns on, or something said for a Not seen read back on load; Not seen with nothing unseen not selectable,
 * or showing no words.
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
const { viewTip } = (hasDom ? await import('./components/ViewSwitchBar') : {}) as typeof import('./components/ViewSwitchBar');
const { PEEK_OPEN_MS, PEEK_CLOSE_MS, useViewPeek } = await import('./components/useViewPeek');
const { listGroups } = await import('./held');
const { LIST_FILTER_COOKIE, resetListFilterForTests } = await import('./listFilter');
const { resetRecentViewForTests } = await import('./listRecentView');
const { resetSentViewForTests } = await import('./listSentView');
const { VIEW_CHIPS_COOKIE, resetViewChipsForTests } = await import('./listViewSwitch');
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
const ranked = (id: string, over: Record<string, unknown> = {}) => ({ thread_id: id, name: id, project: 'ledger', pinned: false, since: hoursAgo(1), why: 'The release waits on it.', urgency: 'high', blocks: [], blocked_by: [], ...over });
const withRanking = (...ids: string[]) => ({ ...LIST, ranking: ids.map((id) => ranked(id)) }) as unknown as ListModel;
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
  resetViewChipsForTests();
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
      listFilter={{ rows: s.listFilterRows, scoped: s.listFilterScoped, names: s.projectNames, filter: s.listFilterPicks, onChange: s.setListFilter, inPriority: s.inPriority, place: [route.project, route.machine, route.agent, route.tag].join('\n') }}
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
/**
 * A mouse click as a browser runs it, focus included (happy-dom moves none on a press): the press, unless its default is
 * prevented, focuses the nearest focusable element under it, blurring the one focused before.
 */
async function mouseClick(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    target.dispatchEvent(down);
    if (!down.defaultPrevented) target.closest<HTMLElement>('[tabindex], button, a[href], input, textarea')?.focus();
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    target.click();
  });
  await settle();
}
/** The pointer comes onto `target` (React reads enter from `pointerover`), or leaves it for the page. */
const pointerOver = (target: HTMLElement, pointerType = 'mouse') =>
  act(async () => void target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType, relatedTarget: document.body })));
const pointerOut = (target: HTMLElement) => act(async () => void target.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body })));

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const funnel = () => $('.ib-lhead [data-list-filter]')!;
const menu = () => $('[data-list-filter-menu]');
const peek = () => $('[data-view-peek]');
const bar = () => $('[data-view-switch]');
const pressed = () => [...document.querySelectorAll('[data-view-switch-to][aria-pressed="true"]')].map((n) => n.getAttribute('data-view-switch-to'));
const barButton = (key: string) => $(`[data-view-switch-to="${key}"]`)!;
const rowIds = () => [...new Set([...host!.querySelectorAll('.ib-lbody [data-thread-id]')].map((n) => n.getAttribute('data-thread-id')))];
const said = () => $('[data-recent-view-said]')?.textContent ?? '';
/** The hover list, opened as a resting mouse opens it. */
async function rest() {
  await pointerOver(funnel());
  await wait(PEEK_OPEN_MS + 40);
  await settle();
  expect(peek()).not.toBeNull();
}
const peekRow = (to: string) => $(`[data-view-peek] [data-view-peek-to="${to}"]`)!;

describe.skipIf(!hasDom)("the funnel's hover list", () => {
  test('a resting mouse opens it without taking focus; a pass-over, a touch or the whole menu open never does', async () => {
    draw();
    // Where the person's focus was: it stays there.
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    // Passing over: in and out before it would open.
    await pointerOver(funnel());
    await wait(PEEK_OPEN_MS / 2);
    await pointerOut(funnel());
    await wait(PEEK_OPEN_MS + 40);
    expect(peek()).toBeNull();
    // A touch rests no pointer: never.
    await pointerOver(funnel(), 'touch');
    await wait(PEEK_OPEN_MS + 40);
    expect(peek()).toBeNull();
    await rest();
    expectFocusOn(field, 'the field focus was in');
    const rows = [...peek()!.querySelectorAll('.ib-pmi')].map((n) => [n.querySelector('.ib-pmi-l')?.textContent, n.querySelector('.ib-pmi-n')?.textContent].filter(Boolean).join(' '));
    expect(rows).toEqual(['All threads', 'Recent activity', 'Not seen 2', 'Last sent', 'More filters…']);
    // One of four: radio rows, All threads the one on.
    expect(['all', 'recent', 'notSeen', 'sent'].map((to) => [peekRow(to).getAttribute('role'), peekRow(to).getAttribute('aria-checked')])).toEqual([
      ['menuitemradio', 'true'],
      ['menuitemradio', 'false'],
      ['menuitemradio', 'false'],
      ['menuitemradio', 'false'],
    ]);
    // The mouse moving over its rows takes no focus from the field (Base UI ignores a move with no movement).
    for (const to of ['recent', 'notSeen']) {
      await pointerOver(peekRow(to));
      await act(async () => {
        peekRow(to).dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', movementX: 3, movementY: 2 }));
        peekRow(to).dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 3, movementY: 2 }));
      });
      await settle();
      expectFocusOn(field, 'the field, the mouse over a row');
    }
    // Leaving it closes it, after a moment for the pointer to cross the gap; focus is still in the field.
    await pointerOut(peek()!);
    await pointerOut(funnel());
    await wait(PEEK_CLOSE_MS + 40);
    await settle();
    expect(peek()).toBeNull();
    expectFocusOn(field, 'the field, the list closed');
    // A click on a row never moves focus: it stays in the field.
    await rest();
    await mouseClick(peekRow('recent'));
    expect(peek()).toBeNull();
    expect(pressed()).toEqual(['recent']);
    expectFocusOn(field, 'the field, after a click on a row');
    // The press on the funnel opens the whole menu, as today; resting over it then opens nothing.
    await press(funnel());
    expect(menu()).not.toBeNull();
    await pointerOver(funnel());
    await wait(PEEK_OPEN_MS + 40);
    expect(peek()).toBeNull();
  });

  test('never over another layer showing: another menu open (the ⋮ menu), a dialog', async () => {
    draw();
    for (const html of ['<div role="menu" aria-label="List options"></div>', '<div role="dialog" aria-label="Settings"></div>']) {
      const layer = document.createElement('div');
      layer.innerHTML = html;
      document.body.append(layer);
      await pointerOver(funnel());
      await wait(PEEK_OPEN_MS + 40);
      await settle();
      expect(peek()).toBeNull();
      await pointerOut(funnel());
      layer.remove();
    }
    // With none, the same rest opens it.
    await rest();
  });

  test('a click on any of its rows keeps focus where it was: on a message (tabIndex -1, a button inside), in a reply box with no blur, its words and caret kept', async () => {
    draw();
    // A message keyboard navigation focused: focus never goes to its first button.
    const message = document.createElement('article');
    message.tabIndex = -1;
    message.innerHTML = '<p>The draft is ready.</p><button type="button">Copy</button>';
    document.body.append(message);
    message.focus();
    expectFocusOn(message, 'the message, focused');    for (const to of ['recent', 'notSeen', 'sent', 'all']) {
      await rest();
      await mouseClick(peekRow(to));
      expect(peek()).toBeNull();
      expectFocusOn(message, `the message, after a click on ${to}`);
    }
    // A reply being typed: never blurred (its blur saves the draft), its words and caret where they were.
    const reply = document.createElement('textarea');
    document.body.append(reply);
    reply.value = 'Ship the copy today';
    reply.focus();
    reply.setSelectionRange(5, 5);
    let blurs = 0;
    reply.addEventListener('blur', () => void (blurs += 1));
    for (const to of ['sent', 'notSeen', 'all']) {
      await rest();
      await mouseClick(peekRow(to));
      expectFocusOn(reply, `the reply box, after a click on ${to}`);
    }
    expect([blurs, pressed(), reply.value, reply.selectionStart, reply.selectionEnd]).toEqual([0, [], 'Ship the copy today', 5, 5]);
    // "More filters…" still opens the whole Filter menu (which takes focus itself, as any open of it does).
    await rest();
    await mouseClick($('[data-view-peek-more]')!);
    expect(peek()).toBeNull();
    expect(menu()).not.toBeNull();
  });

  test("never with the funnel's tooltip: a rest on a funnel the keyboard focused opens nothing; keyboard focus coming to it closes it", async () => {
    draw();
    // happy-dom counts any focus as the keyboard's (`:focus-visible`), as Tab to the funnel is: its tooltip shows.
    await act(async () => funnel().focus());
    await pointerOver(funnel());
    await wait(PEEK_OPEN_MS + 40);
    await settle();
    expect(peek()).toBeNull();
    await pointerOut(funnel());
    await act(async () => funnel().blur());
    // Open, then Tab brings focus to the funnel: the list closes as the tooltip shows.
    await rest();
    await act(async () => funnel().focus());
    await settle();
    expect(peek()).toBeNull();
  });

  test('switched off (the phone layout) it closes and forgets a rest begun: back on, it shows only after a new rest', async () => {
    const probeHost = document.createElement('div');
    document.body.append(probeHost);
    const probe = createRoot(probeHost);
    function Probe({ enabled }: { enabled: boolean }) {
      const p = useViewPeek(enabled, false);
      return (
        <button type="button" data-probe="" {...p.funnel}>
          {p.open ? 'open' : 'shut'}
        </button>
      );
    }
    const button = () => $('[data-probe]')!;
    const show = (enabled: boolean) => act(() => probe.render(<Probe enabled={enabled} />));
    show(true);
    // Open, then the phone layout, then back: shut.
    await pointerOver(button());
    await wait(PEEK_OPEN_MS + 40);
    expect(button().textContent).toBe('open');
    show(false);
    expect(button().textContent).toBe('shut');
    show(true);
    await wait(PEEK_OPEN_MS + 40);
    expect(button().textContent).toBe('shut');
    // A rest begun, then the phone layout before it ends, then back: shut.
    await pointerOver(button());
    await wait(PEEK_OPEN_MS / 2);
    show(false);
    await wait(PEEK_OPEN_MS + 40);
    show(true);
    expect(button().textContent).toBe('shut');
    act(() => probe.unmount());
    probeHost.remove();
  });

  test('one click switches and closes it: one view at a time; the one on again, or All threads, gives back every thread', async () => {
    draw();
    await rest();
    await click(peekRow('recent'));
    expect(peek()).toBeNull();
    expect(pressed()).toEqual(['recent']);
    expect(rowIds()).toEqual(['t-ledger', 't-harbor']);
    await rest();
    expect(peekRow('recent').getAttribute('aria-checked')).toBe('true');
    await click(peekRow('notSeen'));
    expect(pressed()).toEqual(['notSeen']);
    expect(rowIds()).toEqual(['t-fern', 't-harbor']);
    await rest();
    await click(peekRow('sent'));
    expect(pressed()).toEqual(['sent']);
    expect(rowIds()).toEqual(['t-ledger', 't-quill']);
    // The one on: back to every thread.
    await rest();
    await click(peekRow('sent'));
    expect(bar()).toBeNull();
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
    await rest();
    await click(peekRow('notSeen'));
    await rest();
    await click(peekRow('all'));
    expect(bar()).toBeNull();
  });

  test('Escape closes it and leaves the view as it was; "More filters…" opens the whole menu', async () => {
    draw();
    await rest();
    await click(peekRow('recent'));
    await rest();
    await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await settle();
    expect(peek()).toBeNull();
    expect(pressed()).toEqual(['recent']);
    await rest();
    await click($('[data-view-peek-more]')!);
    expect(peek()).toBeNull();
    expect(menu()).not.toBeNull();
  });

  test("its Not seen count is the list's now, with the whole menu closed: never blank, never the count the menu last showed", async () => {
    draw();
    // The menu counts only while open; the hover list, opened with it closed, counts for itself.
    await rest();
    expect(peekRow('notSeen').querySelector('.ib-pmi-n')?.textContent).toBe('2');
    await pointerOut(peek()!);
    await pointerOut(funnel());
    await wait(PEEK_CLOSE_MS + 40);
    await press(funnel());
    expect(menu()!.querySelector('[data-list-filter-not-seen] .ib-pmi-n')?.textContent).toBe('2');
    await act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await settle();
    expect(menu()).toBeNull();
    // Escape gave the funnel keyboard focus (its tooltip, so no hover list): the person clicks elsewhere first.
    await act(async () => void funnel().blur());
    await pointerOut(funnel());
    // Everything read since: the hover list says 0, not the 2 the closed menu last counted.
    latest = ALL_SEEN;
    draw();
    await rest();
    expect(peekRow('notSeen').querySelector('.ib-pmi-n')?.textContent).toBe('0');
  });
});

describe.skipIf(!hasDom)('the bar above the list', () => {
  test('the three as buttons, one pressed; a click switches; the one pressed gives back every thread, the bar and its focus staying', async () => {
    draw();
    await rest();
    await click(peekRow('recent'));
    const buttons = [...bar()!.querySelectorAll<HTMLButtonElement>('[data-view-switch-to]')];
    expect(buttons.map((b) => [b.getAttribute('aria-label'), b.type, b.tabIndex])).toEqual([
      ['Recent', 'button', 0],
      ['Not seen, 2', 'button', 0],
    ]);
    expect(funnel().getAttribute('aria-label')).toBe('Filter, Recent activity on');
    await click(barButton('notSeen'));
    expect(pressed()).toEqual(['notSeen']);
    // The funnel's name says which view is on (its accent colour shows it), with no count for it.
    expect(funnel().getAttribute('aria-label')).toBe('Filter, Not seen on');
    await press(funnel());
    await press($('[data-list-filter-menu] [data-list-filter-sent]')!);
    expect(pressed()).toEqual(['sent']);
    await click(barButton('recent'));
    expect($('[data-view-switch-to="sent"]')).toBeNull();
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
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
  });

  test('the chips are in the first draw: New lit, then Recent and Not seen, none pressed, no Last sent, no Priority with nothing in it', () => {
    draw();
    const row = $('[data-view-bar]')!;
    expect([...row.querySelectorAll('button')].map((n) => [n.textContent, n.getAttribute('aria-pressed')])).toEqual([
      ['New', 'true'],
      ['Recent', 'false'],
      ['Not seen', 'false'],
    ]);
    expect(row.querySelector('[data-view-switch-new]')!.nextElementSibling).toBe(null);
    expect(row.querySelector('.ib-vsw-div')).not.toBeNull();
    expect(bar()).toBeNull();
  });

  test('New gives back the plain list from any view, and is not lit while one is on; the view again does the same', async () => {
    draw();
    const lit = () => $('[data-view-switch-new]')!.getAttribute('aria-pressed');
    await click(barButton('notSeen'));
    expect(lit()).toBe('false');
    await click($('[data-view-switch-new]')!);
    expect(pressed()).toEqual([]);
    expect(lit()).toBe('true');
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
    await click(barButton('recent'));
    barButton('recent').focus();
    await click(barButton('recent'));
    expect(lit()).toBe('true');
    expectFocusOn(barButton('recent'), 'the chip pressed');
  });

  const places = () => $$('[data-priority-place]').map((n) => n.getAttribute('data-priority-place'));

  test('a filter saved as "Needs you" or Priority opens the plain list; Priority picked, the threads agents ranked, none that only waits', async () => {
    const saved = { projects: [], updated: null, agents: [], pulls: [], notSeen: false, tags: [], routines: [] };
    latest = { ...LIST, ranking: [ranked('t-ledger', { blocks: ['Docs release'] }), ranked('t-harbor', { why: null })] } as unknown as ListModel;
    for (const old of [{ needsYou: true }, { priority: true }]) {
      stored.set(LIST_FILTER_COOKIE, JSON.stringify({ ...saved, ...old }));
      freshPage();
      draw();
      await settle();
      expect(pressed()).toEqual([]);
      expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
    }
    await click(barButton('priority'));
    expect(pressed()).toEqual(['priority']);
    expect(funnel().getAttribute('aria-label')).toBe('Filter, Priority on');
    expect(rowIds()).toEqual(['t-ledger', 't-harbor']);
    expect(places()).toEqual(['1', '2']);
    const reasons = $$('[data-priority-reason]').map((n) => n.textContent);
    expect(reasons[0]).toBe('Blocks 1 piece of work·The release waits on it.');
    // Its agent gave no reason: how long it has waited, and nothing made up.
    expect(reasons[1]).toBe('Waiting 1h');
    // Its agent takes the ranking back while its question waits: the row holds its place until the list settles. Answered, it leaves.
    latest = { ...latest, ranking: [ranked('t-ledger')] } as unknown as ListModel;
    draw();
    await settle();
    expect(rowIds()).toEqual(['t-ledger', 't-harbor']);
    latest = { ...latest, sections: [{ ...LIST.sections[0]!, threads: [LIST.sections[0]!.threads[0]!] }, { ...LIST.sections[1]!, threads: [{ ...LIST.sections[0]!.threads[1]!, section: 'sent' }, ...LIST.sections[1]!.threads] }] } as unknown as ListModel;
    draw();
    await settle();
    expect(rowIds()).toEqual(['t-ledger']);
  });

  const offered = () => [...$('[data-view-bar]')!.querySelectorAll('[data-view-switch-to]')].map((n) => n.getAttribute('data-view-switch-to'));

  test('Priority is offered only while something is in it; its last thread leaving while it is on keeps it until the person switches away', async () => {
    latest = withRanking();
    draw();
    expect(offered()).toEqual(['recent', 'notSeen']);
    await press(funnel());
    expect($('[data-list-filter-menu] [data-list-filter-recent]')).not.toBeNull();
    expect($('[data-list-filter-menu] [data-list-filter-priority]')).toBeNull();
    await press($('[data-list-filter-menu] [data-list-filter-recent]')!);
    latest = withRanking('t-ledger');
    draw();
    expect(offered()).toEqual(['priority', 'recent', 'notSeen']);
    await press(funnel());
    await press($('[data-list-filter-menu] [data-list-filter-priority]')!);
    expect(pressed()).toEqual(['priority']);
    expect(rowIds()).toEqual(['t-ledger']);
    latest = withRanking();
    draw();
    await settle();
    expect(rowIds()).toEqual([]);
    expect(pressed()).toEqual(['priority']);
    // Pressed again, the button leaves with its view: focus goes to New, never to the page.
    barButton('priority').focus();
    await click(barButton('priority'));
    expect(offered()).toEqual(['recent', 'notSeen']);
    expectFocusOn($('[data-view-switch-new]')!, 'New');
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
  });

  test("a project's list offers Priority for its own threads; a filter that hides them takes nothing away", async () => {
    latest = withRanking('t-ledger');
    draw({ ...INBOX, project: 'prj_harbor' } as Route);
    expect(offered()).toEqual(['recent', 'notSeen']);
    draw({ ...INBOX, project: 'prj_ledger' } as Route);
    expect(offered()).toEqual(['priority', 'recent', 'notSeen']);
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ projects: ['prj_harbor'], updated: null, agents: [], pulls: [], notSeen: false, tags: [], routines: [] }));
    freshPage();
    draw();
    await settle();
    expect(rowIds()).toEqual(['t-harbor']);
    expect(offered()).toEqual(['priority', 'recent', 'notSeen']);
  });

  test('Priority neither comes nor goes while a pointer is down on the row: the press lands on the view it began on', async () => {
    latest = withRanking();
    draw();
    const pointer = (type: string) => act(async () => void barButton('recent').dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerType: 'mouse' })));
    await pointer('pointerdown');
    latest = withRanking('t-ledger');
    draw();
    await settle();
    expect(offered()).toEqual(['recent', 'notSeen']);
    await pointer('pointerup');
    await settle();
    expect(offered()).toEqual(['priority', 'recent', 'notSeen']);
    await pointer('pointerdown');
    latest = withRanking();
    draw();
    await settle();
    expect(offered()).toEqual(['priority', 'recent', 'notSeen']);
    await pointer('pointerup');
    await settle();
    expect(offered()).toEqual(['recent', 'notSeen']);
  });

  test('two threads that block each other, one unknown: each row opens its own details and stops there', async () => {
    const [A, B] = ['msg_01ARZ3NDEKTSV4RRFFQ69G5FAA', 'msg_01ARZ3NDEKTSV4RRFFQ69G5FAB'];
    latest = { ...LIST, sections: [{ id: 'waiting', label: 'Waiting on you', threads: [row(A, 'harbor', 'waiting'), row(B, 'ledger', 'waiting')] }], ranking: [ranked(A, { blocks: [B], blocked_by: [B] }), ranked(B, { blocks: [A, `${A}/key`], blocked_by: ['msg_01ARZ3NDEKTSV4RRFFQ69G5FAZ'] })] } as unknown as ListModel;
    draw();
    await click(barButton('priority'));
    for (const arrow of $$('[data-priority-open]')) await click(arrow);
    const details = $$('[data-priority-details]').map((n) => n.textContent!);
    expect(details[0]).toContain('Unblocks 1 thread');
    expect(details[0]).toContain(`Blocked byThread ${B}`);
    expect(details[1]).toContain('1 thread· 1 decision');
    expect(details[1]).toContain('Blocked byA thread');
  });

  test('Last sent picked from the menu joins the chips at the end while on, New unlit; pressed again it leaves, focus on New', async () => {
    draw();
    await press(funnel());
    await press($('[data-list-filter-menu] [data-list-filter-sent]')!);
    const keys = () => [...$('[data-view-bar]')!.querySelectorAll('[data-view-switch-to]')].map((n) => n.getAttribute('data-view-switch-to'));
    expect(keys()).toEqual(['recent', 'notSeen', 'sent']);
    expect($('[data-view-switch-new]')!.getAttribute('aria-pressed')).toBe('false');
    await click(barButton('sent'));
    expect(keys()).toEqual(['recent', 'notSeen']);
    expectFocusOn($('[data-view-switch-new]')!, 'New');
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
  });

  test('"Filter row" in the menu hides the chips and shows them again, remembered across a reload; a view still works from the menu', async () => {
    draw();
    await press(funnel());
    const row = () => $('[data-list-filter-menu] [data-list-filter-chips]')!;
    expect(row().textContent).toContain('Filter row');
    expect(row().getAttribute('aria-checked')).toBe('true');
    await press(row());
    expect($('[data-view-bar]')).toBeNull();
    expect(stored.get(VIEW_CHIPS_COOKIE)).toBe('hidden');
    await press($('[data-list-filter-menu] [data-list-filter-not-seen]')!);
    expect(rowIds()).toEqual(['t-fern', 't-harbor']);
    expect(funnel().getAttribute('data-set')).toBe('');
    reload();
    await settle();
    expect($('[data-view-bar]')).toBeNull();
    await press(funnel());
    expect(row().getAttribute('aria-checked')).toBe('false');
    await press(row());
    expect($('[data-view-bar]')).not.toBeNull();
    expect(pressed()).toEqual([]);
  });

  test("the same short names at full width and beside a thread", async () => {
    sheet = document.createElement('style');
    sheet.textContent = readFileSync(join(import.meta.dir, 'recentView.css'), 'utf8');
    document.head.append(sheet);
    latest = withRanking('t-ledger');
    draw();
    await rest();
    await click(peekRow('recent'));
    const shown = () =>
      [...$('[data-view-bar]')!.querySelectorAll('.ib-vsw-t')].filter((n) => getComputedStyle(n).display !== 'none').map((n) => n.textContent);
    expect(shown()).toEqual(['New', 'Priority', 'Recent', 'Not seen']);
    // A thread opened beside it (drawn anew: happy-dom keeps an element's computed style when only an ancestor changes).
    act(() => root!.unmount());
    root = null;
    host?.remove();
    draw({ ...INBOX, thread: 't-fern' });
    expect(shown()).toEqual(['New', 'Priority', 'Recent', 'Not seen']);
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
  });
});

describe.skipIf(!hasDom)('a reload, and what is said', () => {
  test('every view ends with the page: a reload opens on New, unsaid', async () => {
    latest = withRanking('t-ledger');
    draw();
    await rest();
    await click(peekRow('notSeen'));
    await settle();
    expect(said()).toBe('Not seen');
    reload();
    await settle();
    expect(pressed()).toEqual([]);
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
    expect(said()).toBe('');
    await click(barButton('priority'));
    reload();
    expect(pressed()).toEqual([]);
    await rest();
    await click(peekRow('recent'));
    await settle();
    expect(said()).toContain('Recent activity');
    reload();
    expect(bar()).toBeNull();
    await rest();
    await click(peekRow('sent'));
    reload();
    expect(bar()).toBeNull();
    expect(rowIds()).toEqual(['t-fern', 't-harbor', 't-ledger', 't-quill']);
  });

  test('Not seen and Priority belong to the list they were turned on in: a thread opened and closed keeps them, another list opens on New, the picks kept', async () => {
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ agents: ['Claude Code'] }));
    freshPage();
    latest = withRanking('t-ledger');
    for (const key of ['notSeen', 'priority']) {
      draw(INBOX);
      await click(barButton(key));
      draw({ ...INBOX, thread: 't-fern' });
      draw(INBOX);
      expect(pressed()).toEqual([key]);
      draw({ ...INBOX, project: 'prj_ledger' });
      expect(pressed()).toEqual([]);
      expect(rowIds()).toEqual(['t-ledger', 't-quill']);
      await click(barButton(key));
      expect(pressed()).toEqual([key]);
      draw(INBOX);
      expect(pressed()).toEqual([]);
      expect(JSON.parse(stored.get(LIST_FILTER_COOKIE)!).agents).toEqual(['Claude Code']);
    }
  });

  test('the row draws no number: a view\'s tooltip says how many, and its name keeps the exact count', async () => {
    const many = Array.from({ length: 120 }, (_, i) => row(`t-many-${i}`, 'harbor', 'waiting', { unread: true }));
    latest = { ...LIST, sections: [{ id: 'waiting', label: 'Waiting on you', threads: many }] } as unknown as ListModel;
    draw();
    expect([...$('[data-view-bar]')!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['New', 'Recent', 'Not seen']);
    expect(barButton('notSeen').getAttribute('aria-label')).toBe('Not seen, 120');
    expect(viewTip('notSeen', 120)).toBe('120 threads with news you haven’t opened');
    expect(viewTip('priority', null)).toBe('Threads agents ranked for you');
    expect(viewTip('recent', null)).toBe('Threads you acted in, last 8 hours');
  });

  test("Not seen with nothing unseen: still a pick, no count on its button, the filter's own words in the list", async () => {
    latest = ALL_SEEN;
    draw();
    await rest();
    expect(peekRow('notSeen').querySelector('.ib-pmi-n')?.textContent).toBe('0');
    await click(peekRow('notSeen'));
    expect(pressed()).toEqual(['notSeen']);
    expect(barButton('notSeen').getAttribute('aria-label')).toBe('Not seen');
    expect(rowIds()).toEqual([]);
    expect($('[data-list-filter-empty]')).not.toBeNull();
  });
});
