/**
 * The list's folded bands (Snoozed, Shipping, Done) close and open by a click on their header (approval
 * "inbox-list-groups-close"). What is proved, on the window's own InboxList: a band's header is a button with
 * aria-expanded that hides and shows its rows; its only chevron is a decorative one that shows at once while the
 * pointer is on the header, or on keyboard focus, never on a touch (owner, 2026-11-08: no wait, as the sidebar's
 * sections); every band starts closed; the choice is this browser's (storage) and survives a remount, while the tour's
 * list ignores it, and a cookie naming the removed groups changes nothing; something new inside a closed band bolds
 * its count without opening it; focus in a row of the band that closes goes to its header; with cookies that are not
 * kept, a header still toggles its band. A closed header looks exactly as an open one (owner's correction): same fill,
 * words and weight, no outline; only a count with something new goes bold. The list's keys: ↓ ↑ stop on the headers,
 * while Home End and J K (no thread open) go to threads only.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListGroupId, InboxListRow, InboxListSection, InboxSectionId } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { LIST_GROUPS_COOKIE } = await import('./listGroups');
const { listKeyTarget, LIST_STOPS } = await import('./listKeys');
const { listStops, stopElement } = await import('./listRows');
const { loadCascade } = await import('./cssCascade.testing');
const CSS = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

let root: Root | null = null;
let host: HTMLElement | null = null;
// The choice persists through Plannotator's storage (cookies in the app); a map stands in for them here.
const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  setStorageBackend({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value),
    removeItem: (key) => void stored.delete(key),
  });
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
  resetStorageBackend();
});

const LONG_AGO = '2026-10-10T10:00:00.000Z';
function row(id: string, section: InboxSectionId, extra: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_1',
    subject: `Thread ${id}`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${id}`, name: null },
    created_at: LONG_AGO,
    last_at: LONG_AGO,
    last_agent_at: LONG_AGO,
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open: section === 'quiet' ? 0 : 1, picked: 0, stopped: section === 'stopped', holds_up: section === 'holding' ? ['x'] : [], prompt: null, actions: 0 },
    waiting_on_person: section !== 'quiet',
    project: { id: 'prj_1', name: 'alpha' },
    thread_name: null,
    section,
    unread: section !== 'quiet',
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
    ...extra,
  } as InboxListRow;
}

const LABELS = { snoozed: 'Snoozed', shipping: 'Shipping', done: 'Done' } as const;
type Band = keyof typeof LABELS;
const GROUPS = Object.keys(LABELS) as Band[];
/** Three rows in the list, one in every band (the Snoozed band's a snoozed Stopped row), plus `more` rows by band. */
function sections(more: Partial<Record<Band, InboxListRow[]>> = {}): InboxListSection[] {
  return [
    { id: 'stopped', label: 'Stopped on you', threads: [row('t_stopped', 'stopped')] },
    { id: 'waiting', label: 'Waiting on you', threads: [row('t_waiting', 'waiting')] },
    { id: 'quiet', label: 'Quiet', threads: [row('t_quiet', 'quiet')] },
    ...GROUPS.map((id) => ({ id, label: LABELS[id], threads: [row(`t_${id}`, id === 'snoozed' ? 'stopped' : 'quiet'), ...(more[id] ?? [])] })),
  ];
}

function draw(list: InboxListSection[], opts: { remember?: boolean } = {}): void {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => {
    root!.render(
      <SidebarProvider>
        <div className="pn-inbox">
          <InboxList
            title="Inbox"
            path={null}
            sections={list}
            filtered={false}
            narrow={false}
            selectedThreadId={null}
            notice={null}
            onShowNew={() => {}}
            onOpen={() => {}}
            rememberLook={opts.remember}
          />
        </div>
      </SidebarProvider>,
    );
  });
}
function remount(list: InboxListSection[], opts: { remember?: boolean } = {}): void {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
  draw(list, opts);
}

const group = (id: InboxListGroupId | 'list') => host!.querySelector<HTMLElement>(`[data-section-id="${id}"]`)!;
const header = (id: InboxListGroupId) => group(id).querySelector<HTMLButtonElement>('button.ib-band')!;
const isOpen = (id: InboxListGroupId) => header(id).getAttribute('aria-expanded') === 'true';
const rowsIn = (id: InboxListGroupId) => group(id).querySelectorAll('[data-thread-id]').length;
const count = (id: InboxListGroupId) => header(id).querySelector<HTMLElement>('.ib-n')!;
const click = (el: HTMLElement) => act(() => el.click());
/** The header's icons but the closed group's warning triangle and its decorative chevron. */
const otherIcons = (id: InboxListGroupId) => [...header(id).querySelectorAll('svg')].filter((svg) => !svg.closest('.ib-zband-tri') && !svg.classList.contains('ib-band-chev'));

test.skipIf(!hasDom)('every header is a button that closes and opens its band; all start closed', () => {
  if (!hasDom) return;
  draw(sections());
  expect(GROUPS.filter(isOpen)).toEqual([]);
  for (const id of GROUPS) {
    const band = header(id);
    expect(band.tagName).toBe('BUTTON');
    expect(band.getAttribute('type')).toBe('button');
    // One chevron, hidden from a screen reader (aria-expanded says open or closed).
    expect(otherIcons(id)).toHaveLength(0);
    const chevs = band.querySelectorAll('svg.ib-band-chev');
    expect(chevs).toHaveLength(1);
    expect(chevs[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(rowsIn(id)).toBe(0);
    click(header(id));
    expect(isOpen(id)).toBe(true);
    expect(rowsIn(id)).toBe(1);
    click(header(id));
    expect(isOpen(id)).toBe(false);
    expect(rowsIn(id)).toBe(0);
  }
  // A snoozed row that is stopped on the person draws the triangle while its band is folded.
  expect(header('snoozed').querySelector('[data-snooze-blocker][data-stopped]')).not.toBeNull();
});

/** The header's chevron is showing (inbox.css fades it in on `data-chev`). */
const chevShown = (id: InboxListGroupId) => header(id).hasAttribute('data-chev');
// React's onPointerEnter and onPointerLeave listen for pointerover and pointerout, with where the pointer came from or went.
const pointer = (el: HTMLElement, type: 'pointerover' | 'pointerout', pointerType = 'mouse') =>
  act(() => {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, relatedTarget: document.body }));
  });
const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

test.skipIf(!hasDom)('a header shows its chevron at once while the pointer is on it, at once on keyboard focus, never on a touch', () => {
  if (!hasDom) return;
  jest.useFakeTimers();
  try {
    draw(sections());
    const cascade = loadCascade(CSS);
    const chev = (id: InboxListGroupId) => header(id).querySelector('svg.ib-band-chev')!;
    // The pointer on the header: shown with no wait, and drawn (opacity 1), closed or open; gone on leave.
    pointer(header('done'), 'pointerover');
    expect(chevShown('done')).toBe(true);
    expect(cascade.resolved(chev('done'), 'opacity')).toBe('1');
    expect(chevShown('snoozed')).toBe(false);
    click(header('done'));
    expect(isOpen('done')).toBe(true);
    expect(chevShown('done')).toBe(true);
    pointer(header('done'), 'pointerout');
    expect(chevShown('done')).toBe(false);
    // A touch shows nothing, however long.
    pointer(header('snoozed'), 'pointerover', 'touch');
    wait(2000);
    expect(chevShown('snoozed')).toBe(false);
    // Keyboard focus: at once; gone when focus leaves.
    act(() => header('shipping').focus());
    expect(chevShown('shipping')).toBe(true);
    act(() => header('shipping').blur());
    expect(chevShown('shipping')).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

test.skipIf(!hasDom)('the chevron is hidden until shown, and points right on a closed band and down on an open one', () => {
  if (!hasDom) return;
  draw(sections());
  click(header('done'));
  const cascade = loadCascade(CSS);
  const chev = (id: InboxListGroupId) => header(id).querySelector('svg.ib-band-chev')!;
  expect(cascade.resolved(chev('done'), 'opacity')).toBe('0');
  expect(cascade.resolved(chev('done'), 'rotate')).toBe('90deg');
  expect(cascade.resolved(chev('snoozed'), 'rotate') ?? 'none').not.toBe('90deg');
});

test.skipIf(!hasDom)('the open bands are this browser’s, kept across a remount; the tour ignores them; a cookie naming the removed groups hides no row', () => {
  if (!hasDom) return;
  stored.set(LIST_GROUPS_COOKIE, 'waiting:1762400000000,quiet:open');
  draw(sections());
  expect(group('list').querySelectorAll('[data-thread-id]')).toHaveLength(3);
  click(header('done'));
  expect(stored.get(LIST_GROUPS_COOKIE)).toContain('done:open');
  remount(sections());
  expect(GROUPS.filter(isOpen)).toEqual(['done']);
  expect(rowsIn('done')).toBe(1);
  // The tour draws every band closed whatever this browser chose, and does not keep its toggles.
  const before = stored.get(LIST_GROUPS_COOKIE);
  remount(sections(), { remember: false });
  expect(GROUPS.filter(isOpen)).toEqual([]);
  click(header('snoozed'));
  expect(isOpen('snoozed')).toBe(true);
  expect(stored.get(LIST_GROUPS_COOKIE)).toBe(before);
});

test.skipIf(!hasDom)('something new inside a closed band bolds its count and never opens it', () => {
  if (!hasDom) return;
  draw(sections());
  expect(count('done').hasAttribute('data-new')).toBe(false);
  const now = new Date(Date.now() + 1000).toISOString();
  // Done: an agent's message. Shipping: only an old row the person marked unread (no new message).
  const news = { done: [row('t_news', 'new', { last_at: now, last_agent_at: now })], shipping: [row('t_old', 'waiting', { last_at: now })] };
  draw(sections(news));
  expect(isOpen('done')).toBe(false);
  expect(rowsIn('done')).toBe(0);
  expect(count('done').hasAttribute('data-new')).toBe(true);
  expect(count('shipping').hasAttribute('data-new')).toBe(false);
  click(header('done'));
  expect(count('done').hasAttribute('data-new')).toBe(false);
  expect(rowsIn('done')).toBe(2);
});

test.skipIf(!hasDom)('focus in a row of the band that closes moves to its header', () => {
  if (!hasDom) return;
  draw(sections());
  click(header('done'));
  act(() => group('done').querySelector<HTMLElement>('[data-thread-id]')!.focus());
  // A click that does not move focus itself (Safari does not focus a clicked button).
  click(header('done'));
  expect(isOpen('done')).toBe(false);
  expectFocusOn(header('done'), 'the Done header');
  // Focus elsewhere stays where it is.
  const other = group('list').querySelector<HTMLElement>('[data-thread-id]')!;
  act(() => other.focus());
  click(header('snoozed'));
  expectFocusOn(other, 'a list row');
});

test.skipIf(!hasDom)('with storage that keeps nothing (cookies blocked), a header still opens and closes its band', () => {
  if (!hasDom) return;
  setStorageBackend({ getItem: () => null, setItem: () => {}, removeItem: () => {} });
  draw(sections());
  click(header('done'));
  expect(isOpen('done')).toBe(true);
  expect(rowsIn('done')).toBe(1);
  click(header('done'));
  expect(isOpen('done')).toBe(false);
});

/** What a list key reaches from `from`, in words. */
function described(el: Element | null): string {
  if (!el) return 'nothing';
  const row = el.getAttribute('data-thread-id');
  if (row) return `row ${row}`;
  return `header ${el.closest('[data-section-id]')?.getAttribute('data-section-id')}`;
}
const rowEl = (id: string) => host!.querySelector<HTMLElement>(`.ib-lbody [data-thread-id="${id}"]`)!;
const press = (key: string) =>
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
// happy-dom has no layout: every element counts as drawn (`listStops` keeps what has a box).
const drawnRects = () => {
  const real = Element.prototype.getClientRects;
  Element.prototype.getClientRects = function () {
    return [{ width: 1, height: 1 }] as unknown as DOMRectList;
  };
  return () => void (Element.prototype.getClientRects = real);
};

test.skipIf(!hasDom)('↓ ↑ stop on the headers; Home and End go to the first and last thread, past the closed bands’ headers', () => {
  if (!hasDom) return;
  const restore = drawnRects();
  try {
    draw(sections());
    const ids = [...group('list').querySelectorAll('[data-thread-id]')].map((el) => el.getAttribute('data-thread-id')!);
    act(() => rowEl(ids[1]!).focus());
    press('End');
    expectFocusOn(rowEl(ids[2]!));
    press('ArrowDown');
    expectFocusOn(header('snoozed'), 'the Snoozed header');
    press('ArrowUp');
    expectFocusOn(rowEl(ids[2]!));
    press('Home');
    expectFocusOn(rowEl(ids[0]!));
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('the order as data is the order drawn, bands closed and open', () => {
  const restore = drawnRects();
  try {
    draw(sections({ shipping: [row('t_second', 'quiet')] }));
    const body = host!.querySelector<HTMLElement>('.ib-lbody')!;
    for (const open of [null, 'snoozed', 'shipping'] as const) {
      if (open) click(header(open));
      expect(listStops(body).map((stop) => stopElement(body, stop))).toEqual([...body.querySelectorAll<HTMLElement>(LIST_STOPS)]);
    }
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('J K with no thread open go along the threads only: past a header, and from a header to its first thread', () => {
  if (!hasDom) return;
  const restore = drawnRects();
  try {
    draw(sections());
    const body = host!.querySelector<HTMLElement>('.ib-lbody')!;
    const last = [...group('list').querySelectorAll('[data-thread-id]')].at(-1)!;
    // No wrap, and nothing past the last thread (every band below it closed); ↓ still reaches the first header.
    expect(described(listKeyTarget(body, last, 'j'))).toBe('nothing');
    expect(described(listKeyTarget(body, last, 'down'))).toBe('header snoozed');
    click(header('shipping'));
    expect(described(listKeyTarget(body, last, 'j'))).toBe('row t_shipping');
    expect(described(listKeyTarget(body, header('shipping'), 'j'))).toBe('row t_shipping');
    expect(described(listKeyTarget(body, header('shipping'), 'k'))).toBe(`row ${last.getAttribute('data-thread-id')}`);
  } finally {
    restore();
  }
});

test.skipIf(!hasDom)('a closed header looks as an open one: same fill, words, weight and no outline; only a new count is bold', () => {
  if (!hasDom) return;
  draw(sections());
  click(header('snoozed'));
  const now = new Date(Date.now() + 1000).toISOString();
  draw(sections({ done: [row('t_news', 'new', { last_at: now, last_agent_at: now })] }));
  expect(GROUPS.filter(isOpen)).toEqual(['snoozed']);
  const cascade = loadCascade(CSS);
  const look = (el: Element) =>
    ['background', 'background-color', 'color', 'font-weight', 'box-shadow', 'border', 'outline', 'opacity'].map((prop) => `${prop}: ${cascade.resolved(el, prop) ?? '-'}`);
  // Closed (Shipping), and closed with something new inside (Done), against open Snoozed.
  for (const id of ['shipping', 'done'] as const) expect(look(header(id))).toEqual(look(header('snoozed')));
  expect(look(count('shipping'))).toEqual(look(count('snoozed')));
  expect(cascade.resolved(count('done'), 'font-weight')).toBe('700');
  expect(cascade.resolved(count('snoozed'), 'font-weight')).not.toBe('700');
});
