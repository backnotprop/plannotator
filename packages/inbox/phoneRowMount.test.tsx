/**
 * A phone's list draws its rows as the person scrolls to them (components/phoneRowMount.tsx), in the list as a phone
 * draws it (InboxList, phone rows) with 1,000 threads in one open group: 60 rows at first and a block holding the
 * rest's place; whenever the block is near the view the next rows are drawn, a bounded step at a time, until every row
 * is drawn, and no row drawn is ever taken away (not by a project switch, a window crossing the phone width, rows
 * arriving above, a fold, or Simple list). The open thread's row far down is drawn after the thread opens; a row Show
 * lights far down is drawn and lit; Select all picks all 1,000; a computer's list draws every row at once, as before.
 *
 * happy-dom has no layout, so this file says where things are: `place()` puts the list's scroller 800 px tall at the
 * top and the block's top where a test wants it (every other box is empty), and the IntersectionObserver is a stand-in.
 * Real scrolling and the fling are tests/e2e/inbox-phone-list-mount-webkit.spec.ts.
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
const { FIRST_ROWS, AROUND } = (hasDom ? await import('./components/phoneRowMount') : {}) as typeof import('./components/phoneRowMount');

const N = 1000;
/** The most rows one step draws (phoneRowMount.tsx `MAX_STEP`). */
const MAX_STEP = 240;

function row(n: number | string): InboxListRow {
  return {
    thread_id: `msg_${n}`,
    project_id: 'prj_1',
    subject: `Thread ${n}`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${n}`, name: null },
    created_at: '2026-10-10T10:00:00.000Z',
    last_at: typeof n === 'number' ? `2026-10-10T10:${String(59 - (Math.floor(n / 60) % 60)).padStart(2, '0')}:${String(59 - (n % 60)).padStart(2, '0')}.000Z` : '2026-10-10T11:00:00.000Z',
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

/** The stand-in IntersectionObserver: each records what it watches; `fire()` tells the live one the block is near. */
class StandInObserver {
  static made: StandInObserver[] = [];
  targets: Element[] = [];
  constructor(public callback: IntersectionObserverCallback, public options?: IntersectionObserverInit) {
    StandInObserver.made.push(this);
  }
  observe(el: Element) {
    this.targets.push(el);
  }
  unobserve() {}
  disconnect() {
    this.targets = [];
  }
  takeRecords() {
    return [];
  }
}

/** Where the block's top is, px from the top of an 800 px view; null: nothing laid out (every box empty). */
let blockTop: number | null = null;
/** Or the list scrolled to this far down, every row 90 px: the block's top follows the rows drawn above it. */
let scrolledTo: number | null = null;
const realRect = hasDom ? Element.prototype.getBoundingClientRect : null;
const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 390, width: 390, x: 0, y: top, toJSON() {} }) as DOMRect;
function place(top: number | null): void {
  blockTop = top;
}

let realObserver: typeof IntersectionObserver | undefined;
beforeEach(() => {
  if (!hasDom) return;
  realObserver = globalThis.IntersectionObserver;
  StandInObserver.made = [];
  globalThis.IntersectionObserver = StandInObserver as unknown as typeof IntersectionObserver;
  blockTop = null;
  scrolledTo = null;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (blockTop === null && scrolledTo === null) return box(0, 0);
    if (this.classList.contains('ib-lbody')) return box(0, 800);
    const top = scrolledTo === null ? blockTop! : Number(this.getAttribute('data-mount-from')) * 90 - scrolledTo;
    if (this.hasAttribute('data-mount-run')) return box(top, Number(this.getAttribute('data-mount-rest')) * 90);
    return box(0, 0);
  };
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
  Element.prototype.getBoundingClientRect = realRect!;
});

const bulk = {
  archive: async () => {},
  snooze: async () => {},
  markRead: async () => {},
  markUnread: async () => {},
  star: async () => {},
  priority: async () => {},
} as unknown as BulkWrites;

interface Lights {
  light: (ids: ReadonlySet<string>) => void;
}
interface Props {
  phone: boolean;
  selected?: string | null;
  covered?: boolean;
  sort?: ListSort;
  scope?: string | null;
  sections?: InboxListSection[];
}

const List = forwardRef<Lights, Props>(function List({ phone, selected = null, covered = false, sort, scope = null, sections = SECTIONS }, ref) {
  const { lit, light } = useShowLight();
  useImperativeHandle(ref, () => ({ light: (ids) => light(ids, 0, host!.querySelector<HTMLElement>('.ib-lbody')) }), [light]);
  return (
    <SidebarProvider>
      <div className="pn-inbox">
        <InboxList title="Inbox" path={null} sections={sections} filtered={false} narrow={false} selectedThreadId={selected} covered={covered} notice={null} onShowNew={() => {}} onOpen={() => {}} onRowAction={() => {}} bulk={bulk} pinned={new Set()} phone={phone} lit={lit} sort={sort} scope={scope} />
      </div>
    </SidebarProvider>
  );
});

let lights: Lights | null = null;
function draw(props: Props): void {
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
const list = () => host!.querySelector<HTMLElement>('.ib-lbody')!;
/** A frame's time (the list draws at most one step a frame, about 12 ms apart). */
const frame = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
/** The list scrolls (the browser's scroll event, which comes before the frame paints). */
const scroll = () => act(() => void list().dispatchEvent(new Event('scroll')));

/** Frames until nothing more is drawn; the counts after each, none ever lower than the one before. */
async function settle(limit = 200): Promise<number[]> {
  const counts: number[] = [drawnIds().length];
  for (let i = 0; i < limit; i++) {
    await frame();
    const n = drawnIds().length;
    counts.push(n);
    if (n === counts[counts.length - 2] && i > 2) break;
  }
  return counts;
}
const rising = (counts: number[]) => counts.every((n, i) => i === 0 || n >= counts[i - 1]!);

/** The rows each commit adds to the list (one MutationObserver batch per task, so per step). */
function watchSteps(): { steps: number[]; stop: () => void } {
  const steps: number[] = [];
  const watch = new MutationObserver((records) => {
    let added = 0;
    for (const r of records) for (const n of r.addedNodes) if (n instanceof Element && n.hasAttribute('data-thread-id')) added += 1;
    if (added) steps.push(added);
  });
  watch.observe(list(), { childList: true, subtree: true });
  return { steps, stop: () => watch.disconnect() };
}

test.skipIf(!hasDom)('a phone draws the first 60 rows; while the block is near the view it draws more, step by step, until all 1,000; none is ever taken away', async () => {
  draw({ phone: true });
  expect(FIRST_ROWS).toBe(60);
  await settle();
  expect(drawnIds()).toEqual(ROWS.slice(0, FIRST_ROWS).map((r) => r.thread_id));
  expect(rest()!.getAttribute('data-mount-rest')).toBe(String(N - FIRST_ROWS));
  expect(rest()!.getAttribute('aria-hidden')).toBe('true');
  expect(parseFloat(rest()!.style.height)).toBeGreaterThan(0);
  const first = rowEl('msg_0')!;
  const sixtieth = rowEl('msg_59')!;
  // The block comes near: the scroll event itself draws the next rows, before the frame paints.
  place(790);
  scroll();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
  const counts = await settle();
  expect(rising(counts)).toBe(true);
  expect(rest()).toBeNull();
  expect(drawnIds()).toEqual(ROWS.map((r) => r.thread_id));
  expect(rowEl('msg_0')).toBe(first);
  expect(rowEl('msg_59')).toBe(sixtieth);
});

test.skipIf(!hasDom)('the IntersectionObserver watches the block on the list two screens ahead, and draws a step in its own callback', () => {
  draw({ phone: true });
  const block = rest()!;
  const watching = StandInObserver.made.filter((o) => o.targets.includes(block));
  expect(watching.length).toBe(1);
  expect(watching[0]!.options?.root).toBe(list());
  expect(watching[0]!.options?.rootMargin).toBe('200% 0px 200% 0px');
  place(790);
  const entry = { isIntersecting: true, target: block } as unknown as IntersectionObserverEntry;
  act(() => watching[0]!.callback([entry], watching[0] as unknown as IntersectionObserver));
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
});

test.skipIf(!hasDom)('a block on screen is filled even with no scroll and no observer notice: no state leaves it empty', async () => {
  place(400);
  draw({ phone: true });
  await settle();
  expect(rest()).toBeNull();
  expect(drawnIds().length).toBe(N);
});

test.skipIf(!hasDom)('a jump far past the drawn rows (the scroll indicator dragged down) draws in bounded steps, a frame each, until the view is reached', async () => {
  draw({ phone: true });
  await settle();
  const watch = watchSteps();
  scrolledTo = N * 90 - 800;
  scroll();
  const first = drawnIds().length;
  expect(first - FIRST_ROWS).toBeGreaterThan(0);
  expect(first - FIRST_ROWS).toBeLessThanOrEqual(MAX_STEP);
  const counts = await settle();
  watch.stop();
  expect(rising(counts)).toBe(true);
  expect(watch.steps.length).toBeGreaterThan(3);
  for (const added of watch.steps) expect(added).toBeLessThanOrEqual(MAX_STEP);
  expect(drawnIds().length).toBe(N);
});

test.skipIf(!hasDom)('after a switch to another project the block still draws more rows (it reads the list shown now)', async () => {
  draw({ phone: true, scope: 'prj_a' });
  place(790);
  scroll();
  place(null);
  await settle();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
  draw({ phone: true, scope: 'prj_b' });
  await settle();
  expect(drawnIds().length).toBe(FIRST_ROWS);
  place(790);
  scroll();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
  const watching = StandInObserver.made.filter((o) => o.targets.includes(rest()!));
  expect(watching.length).toBe(1);
});

test.skipIf(!hasDom)('a list that drew every row (a wider window) keeps every row when it becomes a phone’s', async () => {
  // A phone draws its own row (InboxList), so the elements change; every row is still there, so the scroll keeps its place.
  draw({ phone: false });
  draw({ phone: true });
  expect(drawnIds().length).toBe(N);
  expect(rest()).toBeNull();
  await settle();
  expect(drawnIds().length).toBe(N);
  // And back: a computer's list draws every row.
  draw({ phone: false });
  expect(drawnIds().length).toBe(N);
});

test.skipIf(!hasDom)('rows arriving at the top keep the last drawn row drawn, the same element', async () => {
  draw({ phone: true });
  place(790);
  scroll();
  place(null);
  await settle();
  const drawn = drawnIds();
  const lastId = drawn[drawn.length - 1]!;
  const lastEl = rowEl(lastId)!;
  const arrived = ['a', 'b', 'c', 'd', 'e'].map((k) => row(`new_${k}`));
  draw({ phone: true, sections: [{ id: 'new', label: 'New', threads: [...arrived, ...ROWS] }] });
  await settle();
  expect(rowEl(lastId)).toBe(lastEl);
  expect(drawnIds().length).toBe(drawn.length + arrived.length);
});

test.skipIf(!hasDom)('a folded group opens again at its first rows, and draws on as its block nears', async () => {
  draw({ phone: true });
  place(790);
  scroll();
  place(null);
  await settle();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
  const band = () => host!.querySelector<HTMLButtonElement>('.ib-lbody [aria-expanded]')!;
  act(() => band().click());
  expect(drawnIds().length).toBe(0);
  act(() => band().click());
  await settle();
  expect(drawnIds().length).toBe(FIRST_ROWS);
  place(790);
  scroll();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
});

test.skipIf(!hasDom)('Simple list draws its first 60 rows and more as its block nears; back to groups, the group keeps what it drew', async () => {
  draw({ phone: true });
  place(790);
  scroll();
  place(null);
  await settle();
  const grouped = drawnIds().length;
  const sort: ListSort = { epoch: 1, keep: null, by: (r) => r.last_at };
  draw({ phone: true, sort });
  await settle();
  expect(host!.querySelector('[data-flat-list]')).not.toBeNull();
  expect(drawnIds().length).toBe(FIRST_ROWS);
  place(790);
  scroll();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
  place(null);
  draw({ phone: true });
  await settle();
  expect(host!.querySelector('[data-flat-list]')).toBeNull();
  expect(drawnIds().length).toBe(grouped);
});

test.skipIf(!hasDom)("a thread opened far down opens first; its row and the rows past it are drawn after, a bounded step a frame; Back keeps it", async () => {
  draw({ phone: true });
  await settle();
  const watch = watchSteps();
  draw({ phone: true, selected: 'msg_900', covered: true });
  // The navigation itself drew nothing more.
  expect(drawnIds().length).toBe(FIRST_ROWS);
  await settle();
  watch.stop();
  expect(watch.steps.length).toBeGreaterThan(3);
  for (const added of watch.steps) expect(added).toBeLessThanOrEqual(MAX_STEP);
  expect(rowEl('msg_900')).not.toBeNull();
  expect(rowEl(`msg_${900 + AROUND}`)).not.toBeNull();
  expect(drawnIds()).toEqual(ROWS.slice(0, 901 + AROUND).map((r) => r.thread_id));
  const opened = rowEl('msg_900')!;
  draw({ phone: true, selected: null, covered: false });
  expect(rowEl('msg_900')).toBe(opened);
  act(() => opened.focus());
  expectFocusOn(opened, 'the row of the thread just left');
});

test.skipIf(!hasDom)('nothing more is drawn while a thread covers the list, even with the block near; it draws once the list shows', async () => {
  draw({ phone: true, selected: 'msg_3', covered: true });
  await settle();
  place(790);
  scroll();
  await settle();
  expect(drawnIds().length).toBe(FIRST_ROWS);
  draw({ phone: true, selected: null, covered: false });
  await frame();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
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

test.skipIf(!hasDom)('↓ on the last row drawn moves to the next row, drawn for it; End draws every row and goes to the last', () => {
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

test.skipIf(!hasDom)("a computer's list draws every row at once, as before, and watches nothing", () => {
  draw({ phone: false });
  expect(drawnIds().length).toBe(N);
  expect(rest()).toBeNull();
  expect(StandInObserver.made.length).toBe(0);
});
