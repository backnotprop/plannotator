/**
 * A phone's list draws its rows as the person scrolls to them (components/phoneRowMount.tsx), in the list as a phone
 * draws it (InboxList, phone rows) with 1,000 threads in one open group: about 60 rows at first and a block holding the
 * rest's place; the block coming near the view draws the next rows, again and again until every row is drawn, and no
 * row drawn is ever taken away; Simple list's one run does the same. The open thread's row far down is drawn and can
 * take focus, and stays drawn after Back; a row Show lights far down is drawn and lit; Select all picks all 1,000; a
 * computer's list draws every row at once, as before.
 *
 * happy-dom has no layout, so the IntersectionObserver is a stand-in this file drives: `near()` says the block is
 * within two screens of the view, as the browser's would. Real scrolling, the fling and the timings are
 * tests/e2e/inbox-phone-list-mount-webkit.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useImperativeHandle, forwardRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { BulkWrites } from './bulkWrites';
import type { ListSort } from './listView';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { useShowLight } = (hasDom ? await import('./showLight') : {}) as typeof import('./showLight');
const { FIRST_ROWS, MORE_ROWS, AROUND } = (hasDom ? await import('./components/phoneRowMount') : {}) as typeof import('./components/phoneRowMount');

const N = 1000;

function row(n: number): InboxListRow {
  return {
    thread_id: `msg_${n}`,
    project_id: 'prj_1',
    subject: `Thread ${n}`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${n}`, name: null },
    created_at: '2026-10-10T10:00:00.000Z',
    last_at: `2026-10-10T10:${String(59 - Math.floor(n / 60) % 60).padStart(2, '0')}:${String(59 - (n % 60)).padStart(2, '0')}.000Z`,
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: false,
    project: { id: 'prj_1', name: 'harbor' },
    thread_name: null,
    section: 'new',
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
  } as InboxListRow;
}

const ROWS = Array.from({ length: N }, (_, i) => row(i));
const SECTIONS: InboxListSection[] = [{ id: 'new', label: 'New', threads: ROWS }];

/** The stand-in IntersectionObserver: each one records what it watches; `near()` fires the live one on the block. */
class StandInObserver {
  static made: StandInObserver[] = [];
  targets: Element[] = [];
  off = false;
  constructor(public callback: IntersectionObserverCallback, public options?: IntersectionObserverInit) {
    StandInObserver.made.push(this);
  }
  observe(el: Element) {
    this.targets.push(el);
  }
  unobserve() {}
  disconnect() {
    this.off = true;
  }
  takeRecords() {
    return [];
  }
}

let realObserver: typeof IntersectionObserver | undefined;
beforeEach(() => {
  if (!hasDom) return;
  realObserver = globalThis.IntersectionObserver;
  StandInObserver.made = [];
  globalThis.IntersectionObserver = StandInObserver as unknown as typeof IntersectionObserver;
});

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.IntersectionObserver = realObserver as typeof IntersectionObserver;
});

const calls: string[][] = [];
const bulk = {
  archive: async (rows: readonly InboxListRow[]) => void calls.push(rows.map((r) => r.thread_id)),
  snooze: async () => {},
  markRead: async () => {},
  markUnread: async () => {},
  star: async () => {},
  priority: async () => {},
} as unknown as BulkWrites;

interface Lights {
  light: (ids: ReadonlySet<string>) => void;
}

const List = forwardRef<Lights, { phone: boolean; selected?: string | null; covered?: boolean; sort?: ListSort }>(function List({ phone, selected = null, covered = false, sort }, ref) {
  const { lit, light } = useShowLight();
  useImperativeHandle(ref, () => ({ light: (ids) => light(ids, 0, host!.querySelector<HTMLElement>('.ib-lbody')) }), [light]);
  return (
    <SidebarProvider>
      <div className="pn-inbox">
        <InboxList title="Inbox" path={null} sections={SECTIONS} filtered={false} narrow={false} selectedThreadId={selected} covered={covered} notice={null} onShowNew={() => {}} onOpen={() => {}} onRowAction={() => {}} bulk={bulk} pinned={new Set()} phone={phone} lit={lit} sort={sort} />
      </div>
    </SidebarProvider>
  );
});

let lights: Lights | null = null;
function draw(props: { phone: boolean; selected?: string | null; covered?: boolean; sort?: ListSort }): void {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<List ref={(r) => void (lights = r)} {...props} />));
}

const drawnIds = () => [...host!.querySelectorAll('.ib-lbody [data-thread-id]')].map((el) => el.getAttribute('data-thread-id'));
const rowEl = (id: string) => host!.querySelector<HTMLElement>(`.ib-lbody [data-thread-id="${id}"]`);
const rest = () => host!.querySelector<HTMLElement>('.ib-lbody [data-mount-rest]');

/** The browser says the block is within two screens of the view: a view 800 px tall, the block's top 10 px above its foot. */
function near(): void {
  const block = rest();
  expect(block).not.toBeNull();
  const live = StandInObserver.made.filter((o) => !o.off && o.targets.includes(block!));
  expect(live.length).toBe(1);
  const observer = live[0]!;
  // Watched on the list's scroller, two screens ahead of the view.
  expect(observer.options?.root).toBe(host!.querySelector('.ib-lbody'));
  expect(observer.options?.rootMargin).toBe('200% 0px 200% 0px');
  const view = { top: 0, bottom: 800, height: 800, left: 0, right: 390, width: 390, x: 0, y: 0 } as DOMRectReadOnly;
  const box = { top: 790, bottom: 790 + 1000, height: 1000, left: 0, right: 390, width: 390, x: 0, y: 790 } as DOMRectReadOnly;
  act(() => observer.callback([{ isIntersecting: true, target: block!, rootBounds: view, boundingClientRect: box, intersectionRatio: 0.1, intersectionRect: box, time: 0 } as IntersectionObserverEntry], observer as unknown as IntersectionObserver));
}

test.skipIf(!hasDom)('a phone draws the first 60 rows of a 1,000-row group, then the next ones each time the block nears the view, until all 1,000; none is ever taken away', () => {
  draw({ phone: true });
  expect(FIRST_ROWS).toBe(60);
  expect(drawnIds()).toEqual(ROWS.slice(0, FIRST_ROWS).map((r) => r.thread_id));
  // The rest hold their place, empty and hidden from assistive technology.
  expect(rest()!.getAttribute('data-mount-rest')).toBe(String(N - FIRST_ROWS));
  expect(rest()!.getAttribute('aria-hidden')).toBe('true');
  expect(parseFloat(rest()!.style.height)).toBeGreaterThan(0);
  const first = rowEl('msg_0')!;
  const sixtieth = rowEl('msg_59')!;
  near();
  expect(drawnIds().length).toBe(FIRST_ROWS + MORE_ROWS);
  expect(rowEl('msg_0')).toBe(first);
  expect(rowEl('msg_59')).toBe(sixtieth);
  let steps = 1;
  while (rest() && steps < 40) {
    const before = drawnIds().length;
    near();
    expect(drawnIds().length).toBeGreaterThan(before);
    steps += 1;
  }
  expect(rest()).toBeNull();
  expect(drawnIds()).toEqual(ROWS.map((r) => r.thread_id));
  // The same elements throughout: nothing was drawn again or taken away.
  expect(rowEl('msg_0')).toBe(first);
  expect(rowEl('msg_59')).toBe(sixtieth);
  expect(first.isConnected).toBe(true);
});

test.skipIf(!hasDom)("Simple list's one run draws its first 60 rows and the next ones as its block nears the view", () => {
  draw({ phone: true, sort: { epoch: 1, keep: null, by: (r) => r.last_at } });
  expect(host!.querySelector('[data-flat-list]')).not.toBeNull();
  expect(drawnIds().length).toBe(FIRST_ROWS);
  near();
  expect(drawnIds().length).toBe(FIRST_ROWS + MORE_ROWS);
});

test.skipIf(!hasDom)("the open thread's row far down is drawn and takes focus, with rows past it; Back keeps it drawn and focusable", () => {
  draw({ phone: true });
  expect(rowEl('msg_900')).toBeNull();
  // A deep link or the sidebar opens it: the thread covers the list.
  draw({ phone: true, selected: 'msg_900', covered: true });
  expect(rowEl('msg_900')).not.toBeNull();
  // The next rows are there too (J, an archive's next row).
  expect(rowEl(`msg_${900 + AROUND}`)).not.toBeNull();
  expect(drawnIds()).toEqual(ROWS.slice(0, 901 + AROUND).map((r) => r.thread_id));
  const opened = rowEl('msg_900')!;
  // Back: the list shows again with no thread open; the row is the same element, and focus can go to it.
  draw({ phone: true, selected: null, covered: false });
  expect(rowEl('msg_900')).toBe(opened);
  act(() => opened.focus());
  expectFocusOn(opened, 'the row of the thread just left');
});

test.skipIf(!hasDom)('nothing more is drawn while a thread covers the list; the block watches again once the list shows', () => {
  draw({ phone: true, selected: 'msg_3', covered: true });
  const watching = () => StandInObserver.made.filter((o) => !o.off && o.targets.includes(rest()!)).length;
  expect(watching()).toBe(0);
  draw({ phone: true, selected: null, covered: false });
  expect(watching()).toBe(1);
});

test.skipIf(!hasDom)('a row Show lights far down is drawn and lit', async () => {
  draw({ phone: true });
  expect(rowEl('msg_850')).toBeNull();
  act(() => lights!.light(new Set(['msg_850'])));
  await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  const lit = rowEl('msg_850');
  expect(lit).not.toBeNull();
  // happy-dom lays nothing out, so the list counts every row as in view: lit at once.
  expect(lit!.hasAttribute('data-lit')).toBe(true);
  act(() => lit!.focus());
  expectFocusOn(lit, 'the lit row');
});

test.skipIf(!hasDom)('↓ on the last row drawn moves to the next row, drawn for it; End draws every row and goes to the last', async () => {
  draw({ phone: true });
  const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
  const last = rowEl(`msg_${FIRST_ROWS - 1}`)!;
  act(() => last.focus());
  key(last, 'ArrowDown');
  expectFocusOn(rowEl(`msg_${FIRST_ROWS}`), 'the row after the last one drawn');
  key(document.activeElement!, 'End');
  expect(drawnIds().length).toBe(N);
  expectFocusOn(rowEl(`msg_${N - 1}`), 'the last row');
});

test.skipIf(!hasDom)('Select all picks all 1,000 threads, not only the rows drawn', () => {
  draw({ phone: true });
  act(() => void rowEl('msg_0')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })));
  const all = host!.querySelector<HTMLElement>('[data-pick-bar] [aria-label="Select all"]')!;
  act(() => all.click());
  expect(host!.querySelector('[data-pick-bar] [data-pick-count]')!.getAttribute('data-pick-count')).toBe(String(N));
  expect(drawnIds().length).toBe(FIRST_ROWS);
});

test.skipIf(!hasDom)("a computer's list draws every row at once, as before", () => {
  draw({ phone: false });
  expect(drawnIds().length).toBe(N);
  expect(rest()).toBeNull();
});
