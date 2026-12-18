/**
 * A phone's list grows as the person nears its end (components/phoneRowMount.tsx), in the list as a phone draws it
 * (InboxList, phone rows) with 1,000 threads in one open group: its first rows at first, then, a bounded step a frame,
 * rows until its last drawn row is several screens past the view's foot, and no more; scrolling on draws on, to the
 * last row. Nothing but rows is ever in the group (no placeholder). A step renders only its new rows: not the list,
 * not a row already drawn. No row drawn is taken away (not by rows arriving above, a window crossing the phone width,
 * Simple list and back). What must reach a row draws up to it first: the open thread's (a link), Show's, ↓ past the
 * last drawn row, End. The indicator dragged to the bottom reaches the last row in one drag, also when the list gets
 * shorter under it or the view moves up with no input of the person's (rows taking their real height), and the person's
 * scroll up (the finger still on the indicator moving, a mouse held on it, a key, a touch, a wheel) stops that at once. ↑, J and K step, and a Shift range picks, by the list's whole order, the rows not drawn
 * too. Select all picks all 1,000. A computer's list draws its first rows (and the open thread's), then every row in
 * tasks with no scroll, the rest held by one block until then; after that every row at once, as before.
 *
 * happy-dom has no layout, so this file says where things are: with `scrollTo(px)` the list's scroller is 800 px tall
 * at the top and every row 90 px, one after another, the list scrolled `px` down; before it, every box is empty.
 * Real scrolling and the fling are tests/e2e/inbox-phone-list-mount-webkit.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { drawsDuring } from '../../tests/helpers/react-draws';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useImperativeHandle, forwardRef } from 'react';
import type { Root } from 'react-dom/client';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { BulkWrites } from './bulkWrites';
import type { ListSort } from './listView';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { useShowLight } = (hasDom ? await import('./showLight') : {}) as typeof import('./showLight');
const { FIRST_ROWS, AROUND } = (hasDom ? await import('./components/phoneRowMount') : {}) as typeof import('./components/phoneRowMount');
const { listOrder, listStep } = (hasDom ? await import('./threadStep') : {}) as typeof import('./threadStep');
const { LIST_GROUPS_COOKIE, resetListGroupsForTests } = (hasDom ? await import('./listGroups') : {}) as typeof import('./listGroups');
const { setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');
const { openTitleFilter, resetTitleFilterForTests } = (hasDom ? await import('./listTitleFilterStore') : {}) as typeof import('./listTitleFilterStore');
const { NO_LIST_FILTER } = (hasDom ? await import('./listFilter') : {}) as typeof import('./listFilter');

const N = 1000;
/** The most rows one step draws (phoneRowMount.tsx `MAX_STEP`). */
const MAX_STEP = 120;
/** The view, and how far past its foot the drawn end is kept (phoneRowMount.tsx `AHEAD`, 8 screens). */
const VIEW = 800;
const ROW = 90;
const AHEAD_PX = 8 * VIEW;
/** More rows than the drawn end can reach before a scroll ((VIEW + AHEAD_PX) / ROW + MAX_STEP, about 200). */
const SHORT = 300;
/** The timeout of a test that steps through many frames (each a real 20 ms): over a second here, more on a loaded runner. */
const LONG = 20_000;
/** The list a jump crosses: more rows past the settled drawn end (at most about 200) than 3 of the biggest steps. */
const JUMP_ROWS = 600;

function row(n: number | string, section = 'new'): InboxListRow {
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
    section,
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
  } as InboxListRow;
}

const ROWS = Array.from({ length: N }, (_, i) => row(i));
// New, then Quiet (folded: its band is the next stop after New's last row).
const SECTIONS: InboxListSection[] = [
  { id: 'new', label: 'New', threads: ROWS },
  { id: 'quiet', label: 'Quiet', threads: [row('q1', 'quiet'), row('q2', 'quiet')] },
];

/** How far the list is scrolled; null: nothing laid out (every box empty). */
let scrolledTo: number | null = null;
/** The rows take no height (a run's last row cannot be measured), the list still laid out. */
let flat = false;
/** How much shorter the list is than its rows at 90 px (rows that came into view took their real, shorter height). */
let shorter = 0;
/** The list's view height (`VIEW`, a phone held upright; a test sets it shorter). */
let view = VIEW;
const realRect = hasDom ? Element.prototype.getBoundingClientRect : null;
const realFromPoint = hasDom ? document.elementFromPoint : null;
const [realRaf, realCaf] = hasDom ? [window.requestAnimationFrame, window.cancelAnimationFrame] : [null, null];
/**
 * Frames asked for and not over: a frame's callbacks, then the task it queued (the list's step). `settle` waits for
 * them: a step slower than a 20 ms frame on a loaded runner had it take the list for done with 600 of 1,000 rows drawn.
 */
const pending = new Set<number>();
const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 390, width: 390, x: 0, y: top, toJSON() {} }) as DOMRect;

beforeEach(() => {
  if (!hasDom) return;
  scrolledTo = null;
  flat = false;
  shorter = 0;
  view = VIEW;
  pending.clear();
  window.requestAnimationFrame = (cb) => {
    const id = realRaf!((t) => (cb(t), setTimeout(() => pending.delete(id), 0)));
    pending.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => (pending.delete(id), realCaf!(id));
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (scrolledTo === null || !host) return box(0, 0);
    if (this.classList.contains('ib-lbody')) return box(0, view);
    if (flat) return box(0, 0);
    if (this.matches('.ib-group > [data-thread-id]')) return box([...host.querySelectorAll('.ib-group > [data-thread-id]')].indexOf(this) * ROW - scrolledTo, ROW);
    return box(0, 0);
  };
  // The row at a point of the view, from the same layout (worked out, not a box asked of every row: that cost a step a
  // query of all the rows per row before the point, seconds over a long list).
  document.elementFromPoint = (_x: number, y: number) => (scrolledTo === null || !host || flat ? null : host.querySelectorAll('.ib-group > [data-thread-id]')[Math.floor((y + scrolledTo) / ROW)] ?? null);
});

let root: Root | null = null;
let host: HTMLElement | null = null;
/**
 * A test cut off by its timeout runs on in the background. Its open `act` (a frame) kept the next test's renders from
 * being flushed, so every later test failed: once a test is over, its next frame never comes. Also when the frame it
 * waits on ends only after the next test began (a frame's act flushes as long as the list has work): a frame begun
 * in an earlier test never resolves.
 */
let running = false;
let testId = 0;
let inFrame: Promise<void> | null = null;
beforeEach(async () => {
  running = true;
  testId += 1;
  try {
    await inFrame;
  } catch {}
});
afterEach(async () => {
  if (!hasDom) return;
  running = false;
  testId += 1;
  try {
    await inFrame;
  } catch {}
  inFrame = null;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  Element.prototype.getBoundingClientRect = realRect!;
  document.elementFromPoint = realFromPoint!;
  window.requestAnimationFrame = realRaf!;
  window.cancelAnimationFrame = realCaf!;
  resetListGroupsForTests();
  resetTitleFilterForTests();
});

const bulk = {
  archive: async () => {},
  snooze: async () => {},
  markRead: async () => {},
  markUnread: async () => {},
  star: async () => {},
  priority: async () => {},
} as unknown as BulkWrites;

const NO_NAMES = new Map<string, string>();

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
  /** The list has its filter (App): the funnel, and Filter by typing; `picks` the menu's picks. */
  search?: boolean;
  picks?: typeof NO_LIST_FILTER;
}

const List = forwardRef<Lights, Props>(function List({ phone, selected = null, covered = false, sort, scope = null, sections = SECTIONS, search = false, picks = NO_LIST_FILTER }, ref) {
  const { lit, light } = useShowLight();
  useImperativeHandle(ref, () => ({ light: (ids) => light(ids, 0, host!.querySelector<HTMLElement>('.ib-lbody')) }), [light]);
  return (
    <SidebarProvider>
      <div className="pn-inbox">
        <InboxList title="Inbox" path={null} sections={sections} filtered={false} narrow={false} selectedThreadId={selected} covered={covered} notice={null} onShowNew={() => {}} onOpen={() => {}} onRowAction={() => {}} bulk={bulk} pinned={new Set()} phone={phone} lit={lit} sort={sort} scope={scope} listFilter={search ? { rows: [], scoped: false, names: NO_NAMES, filter: picks, onChange: () => {}, place: 'inbox' } : undefined} />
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

const drawnIds = () => [...host!.querySelectorAll('.ib-lbody [data-section-id="new"] [data-thread-id], .ib-lbody [data-flat-list] [data-thread-id]')].map((el) => el.getAttribute('data-thread-id'));
const rowEl = (id: string) => host!.querySelector<HTMLElement>(`.ib-lbody [data-thread-id="${id}"]`);
const list = () => host!.querySelector<HTMLElement>('.ib-lbody')!;
/** An async act, as the frame waited on (React's act gives a thenable whose every `then` closes its scope again: one). */
const actFrame = (run: () => Promise<void>): Promise<void> => (inFrame = new Promise<void>((resolve, reject) => void act(run).then(resolve, reject)));
/** A frame's time (the list draws at most one step a frame). */
const frame = (): PromiseLike<void> => {
  if (!running) return new Promise<void>(() => {});
  const mine = testId;
  return actFrame(() => new Promise<void>((done) => setTimeout(done, 20))).then(() => (mine === testId ? undefined : new Promise<void>(() => {})));
};
/**
 * The list scrolled to `px` (the browser's scroll event comes before the frame paints). The list's own `scrollTop =`
 * is cut short at its end, as a browser's is, and fires no event here: a test sends it with `scrollTo(scrolledTo!)`.
 */
const scrollTo = (px: number) => {
  scrolledTo = px;
  const el = list();
  if (!Object.getOwnPropertyDescriptor(el, 'scrollTop')) {
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrolledTo ?? 0, set: (px: number) => void (scrolledTo = Math.max(0, Math.min(px, el.scrollHeight - view))) });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => view });
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => el.querySelectorAll('.ib-group > [data-thread-id]').length * ROW - shorter });
  }
  act(() => void el.dispatchEvent(new Event('scroll')));
};

/** Frames until nothing more is drawn and no frame of the list's is pending; the counts after each. */
async function settle(limit = 200): Promise<number[]> {
  const counts: number[] = [drawnIds().length];
  for (let i = 0; i < limit; i++) {
    await frame();
    const n = drawnIds().length;
    counts.push(n);
    if (n === counts[counts.length - 2] && pending.size === 0 && i > 2) break;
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

/** The group holds its band and rows only: nothing that stands in for rows not drawn. */
const onlyRows = () => [...host!.querySelector('.ib-lbody [data-section-id="new"]')!.children].every((el) => el.hasAttribute('data-thread-id') || el.classList.contains('ib-band') || el.querySelector('button.ib-band'));

test.skipIf(!hasDom)('a phone draws its first rows, then rows until the drawn end is 8 screens past the view, and no more; scrolling on draws to the last row; none is ever taken away', async () => {
  // A list just longer than the drawn end can be (8 screens and a step: about 200 rows), so scrolling it through is
  // some 34 frames, not 111 (1,000 rows took 3 s here and timed out on a loaded CI runner).
  const rows = ROWS.slice(0, SHORT);
  draw({ phone: true, sections: [{ id: 'new', label: 'New', threads: rows }, SECTIONS[1]!] });
  expect(drawnIds()).toEqual(rows.slice(0, FIRST_ROWS).map((r) => r.thread_id));
  expect(onlyRows()).toBe(true);
  scrollTo(0);
  const counts = await settle();
  const ahead = drawnIds().length;
  // The drawn end is at least 8 screens past the view's foot, and the list stopped there, short of its last row.
  expect(ahead * ROW).toBeGreaterThanOrEqual(VIEW + AHEAD_PX);
  expect(ahead).toBeLessThanOrEqual(Math.ceil((VIEW + AHEAD_PX) / ROW) + MAX_STEP);
  expect(ahead).toBeLessThan(SHORT);
  expect(rising(counts)).toBe(true);
  expect(onlyRows()).toBe(true);
  const first = rowEl('msg_0')!;
  const lastDrawn = rowEl(`msg_${ahead - 1}`)!;
  // Down a screen at a time: after each scroll event the drawn end is past the view's foot, and the last row comes.
  for (let top = VIEW; top <= SHORT * ROW - VIEW; top += VIEW) {
    scrollTo(top);
    expect(drawnIds().length * ROW).toBeGreaterThan(top + VIEW);
    await frame();
  }
  scrollTo(SHORT * ROW - VIEW);
  await settle();
  expect(drawnIds()).toEqual(rows.map((r) => r.thread_id));
  expect(rowEl('msg_0')).toBe(first);
  expect(rowEl(`msg_${ahead - 1}`)).toBe(lastDrawn);
  expect(onlyRows()).toBe(true);
}, LONG);

test.skipIf(!hasDom)('a step renders its new rows only: not the list, not one row already drawn', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  const before = drawnIds().length;
  // Near the drawn end: the scroll event itself draws a step.
  const draws = await drawsDuring(() => scrollTo(before * ROW - VIEW - ROW));
  const added = drawnIds().length - before;
  expect(added).toBeGreaterThan(0);
  expect(added).toBeLessThanOrEqual(MAX_STEP);
  expect(draws.get('InboxList') ?? 0).toBe(0);
  expect(draws.get('ListRow') ?? 0).toBe(added);
});

test.skipIf(!hasDom)('a jump far past the drawn rows (the scroll indicator dragged down) draws in bounded steps, a frame each, until the view is reached', async () => {
  // A step's size follows how long rows took to render, so a slow runner draws smaller steps, more frames of a real
  // 20 ms each: 1,000 rows took 5.2 s on a loaded CI runner (0.3 s here). 600 rows still leave at least 400 to draw
  // after the drawn end settles (it is at most about 200), more than 3 of the biggest steps.
  const rows = ROWS.slice(0, JUMP_ROWS);
  draw({ phone: true, sections: [{ id: 'new', label: 'New', threads: rows }, SECTIONS[1]!] });
  scrollTo(0);
  await settle();
  const left = JUMP_ROWS - drawnIds().length;
  expect(left).toBeGreaterThan(3 * MAX_STEP);
  const watch = watchSteps();
  scrollTo(JUMP_ROWS * ROW - VIEW);
  const counts = await settle();
  watch.stop();
  expect(rising(counts)).toBe(true);
  expect(watch.steps.length).toBeGreaterThan(3);
  for (const added of watch.steps) expect(added).toBeLessThanOrEqual(MAX_STEP);
  expect(drawnIds()).toEqual(rows.map((r) => r.thread_id));
}, LONG);

test.skipIf(!hasDom)('a scroll that jumps to a row from the drawn end at once draws ahead by its jump too, so the next jump goes about twice as far', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  for (let drag = 0; drag < 2; drag++) {
    const ahead = drawnIds().length;
    const from = scrolledTo!;
    const jumpTo = ahead * ROW - VIEW - ROW;
    scrollTo(jumpTo);
    await settle();
    // The drawn end is past the view's foot by 8 screens or by the jump, whichever is more.
    expect(drawnIds().length * ROW).toBeGreaterThanOrEqual(jumpTo + VIEW + Math.max(AHEAD_PX, jumpTo - from));
  }
  const jumpTo = scrolledTo!;
  // A small scroll after it adds no boost of its own: back to 8 screens past the view.
  const now = drawnIds().length;
  scrollTo(jumpTo + ROW);
  await settle();
  expect(drawnIds().length).toBe(now);
});

test.skipIf(!hasDom)('after a switch to another project the list starts at its first rows and grows again', async () => {
  draw({ phone: true, scope: 'prj_a' });
  scrollTo(0);
  await settle();
  const grown = drawnIds().length;
  expect(grown).toBeGreaterThan(FIRST_ROWS);
  scrolledTo = null;
  draw({ phone: true, scope: 'prj_b' });
  expect(drawnIds().length).toBe(FIRST_ROWS);
  scrollTo(0);
  await settle();
  expect(drawnIds().length * ROW).toBeGreaterThanOrEqual(VIEW + AHEAD_PX);
});

test.skipIf(!hasDom)('a list that drew every row (a wider window) keeps every row when it becomes a phone’s', async () => {
  // A phone draws its own row (InboxList), so the elements change; every row is still there, so the scroll keeps its place.
  draw({ phone: false });
  await settle();
  expect(drawnIds().length).toBe(N);
  draw({ phone: true });
  expect(drawnIds().length).toBe(N);
  await settle();
  expect(drawnIds().length).toBe(N);
  draw({ phone: false });
  expect(drawnIds().length).toBe(N);
}, LONG);

test.skipIf(!hasDom)('rows arriving at the top keep the last drawn row drawn, the same element', async () => {
  draw({ phone: true });
  const drawn = drawnIds();
  const lastId = drawn[drawn.length - 1]!;
  const lastEl = rowEl(lastId)!;
  const arrived = ['a', 'b', 'c', 'd', 'e'].map((k) => row(`new_${k}`));
  draw({ phone: true, sections: [{ id: 'new', label: 'New', threads: [...arrived, ...ROWS] }] });
  expect(rowEl(lastId)).toBe(lastEl);
  expect(drawnIds().length).toBe(drawn.length + arrived.length);
});

test.skipIf(!hasDom)('a folded group opens again at its first rows, and grows', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
  const band = () => host!.querySelector<HTMLButtonElement>('.ib-lbody [data-section-id="new"] [aria-expanded]')!;
  act(() => band().click());
  expect(drawnIds().length).toBe(0);
  scrolledTo = null;
  act(() => band().click());
  expect(drawnIds().length).toBe(FIRST_ROWS);
  scrollTo(0);
  await settle();
  expect(drawnIds().length * ROW).toBeGreaterThanOrEqual(VIEW + AHEAD_PX);
});

test.skipIf(!hasDom)('groups → Simple list → groups keeps the list’s place: each view draws at once the rows the other drew', async () => {
  draw({ phone: true });
  scrollTo(400 * ROW);
  await settle();
  const grouped = drawnIds().length;
  expect(grouped * ROW).toBeGreaterThan(400 * ROW + VIEW);
  const sort: ListSort = { epoch: 1, keep: null, by: (r) => r.last_at };
  draw({ phone: true, sort });
  expect(host!.querySelector('[data-flat-list]')).not.toBeNull();
  // In the same render: the list is as tall as before, so its scroll is not cut short.
  expect(drawnIds().length).toBeGreaterThanOrEqual(grouped);
  scrollTo(700 * ROW);
  await settle();
  const simple = drawnIds().length;
  expect(simple * ROW).toBeGreaterThan(700 * ROW + VIEW);
  draw({ phone: true });
  expect(host!.querySelector('[data-flat-list]')).toBeNull();
  expect(drawnIds().length).toBeGreaterThanOrEqual(simple);
}, LONG);

test.skipIf(!hasDom)('a project switch from deep in the list is no jump of the person’s: the new list draws its usual rows, not a jump’s worth', async () => {
  draw({ phone: true, scope: 'prj_a' });
  for (let top = 0; top <= 600 * ROW; top += VIEW) {
    scrollTo(top);
    await frame();
  }
  await settle();
  expect(drawnIds().length).toBeGreaterThan(600);
  // The list sends itself to its top (InboxList) and the browser says it scrolled.
  draw({ phone: true, scope: 'prj_b' });
  expect(scrolledTo).toBe(0);
  scrollTo(0);
  await settle();
  expect(drawnIds().length).toBeLessThanOrEqual(Math.ceil((VIEW + AHEAD_PX) / ROW) + MAX_STEP);
}, LONG);

test.skipIf(!hasDom)('rows drawn into a group above the view do not move the rows in view', async () => {
  const two: InboxListSection[] = [
    { id: 'waiting', label: 'Waiting on you', threads: ROWS.slice(0, 500).map((r) => ({ ...r, section: 'waiting' })) },
    { id: 'new', label: 'New', threads: ROWS.slice(500) },
  ];
  draw({ phone: true, sections: two });
  scrollTo(0);
  await settle();
  const all = () => [...host!.querySelectorAll('.ib-group > [data-thread-id]')];
  const waitingDrawn = host!.querySelectorAll('[data-section-id="waiting"] > [data-thread-id]').length;
  expect(waitingDrawn).toBeLessThan(500);
  // A fling past Waiting's drawn end, into New's rows; Waiting then grows above the view.
  const held = all()[waitingDrawn + 14]!.getAttribute('data-thread-id')!;
  expect(held).toBe('msg_514');
  scrollTo((waitingDrawn + 10) * ROW);
  const top = () => rowEl(held)!.getBoundingClientRect().top;
  const was = 4 * ROW;
  expect(top()).toBe(was);
  for (let i = 0; i < 40; i++) {
    await frame();
    expect(top()).toBe(was);
  }
  expect(host!.querySelectorAll('[data-section-id="waiting"] > [data-thread-id]').length).toBeGreaterThan(waitingDrawn);
}, LONG);

test.skipIf(!hasDom)('a thread opened far down by its link opens first; its row and the rows past it are drawn after, a bounded step a frame; Back keeps it', async () => {
  draw({ phone: true });
  const watch = watchSteps();
  draw({ phone: true, selected: 'msg_900', covered: true });
  // The navigation itself drew nothing more.
  expect(drawnIds().length).toBe(FIRST_ROWS);
  await settle();
  watch.stop();
  expect(watch.steps.length).toBeGreaterThan(3);
  for (const added of watch.steps) expect(added).toBeLessThanOrEqual(MAX_STEP);
  expect(drawnIds()).toEqual(ROWS.slice(0, 901 + AROUND).map((r) => r.thread_id));
  const opened = rowEl('msg_900')!;
  draw({ phone: true, selected: null, covered: false });
  expect(rowEl('msg_900')).toBe(opened);
  act(() => opened.focus());
  expectFocusOn(opened, 'the row of the thread just left');
}, LONG);

test.skipIf(!hasDom)('nothing more is drawn for the view while a thread covers the list; it grows once the list shows', async () => {
  draw({ phone: true, selected: 'msg_40', covered: true });
  scrollTo(0);
  await settle();
  // The open thread's row and the rows past it only (fewer than the view and its 8 screens ahead would draw).
  expect(drawnIds().length).toBe(41 + AROUND);
  draw({ phone: true, selected: null, covered: false });
  await settle();
  expect(drawnIds().length * ROW).toBeGreaterThanOrEqual(VIEW + AHEAD_PX);
});

test.skipIf(!hasDom)('a row Show lights far down is drawn, in steps, and lit', async () => {
  draw({ phone: true });
  expect(rowEl('msg_850')).toBeNull();
  act(() => lights!.light(new Set(['msg_850'])));
  await settle();
  const lit = rowEl('msg_850');
  expect(lit).not.toBeNull();
  // happy-dom lays nothing out, so the list counts every row as in view: lit once drawn.
  expect(lit!.hasAttribute('data-lit')).toBe(true);
  expect(drawnIds().length).toBe(851 + AROUND);
}, LONG);

test.skipIf(!hasDom)('↓ on the last row drawn moves to the next row, not the next group; End draws every row in steps and goes to the last', async () => {
  draw({ phone: true });
  const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
  const last = rowEl(`msg_${FIRST_ROWS - 1}`)!;
  act(() => last.focus());
  key(last, 'ArrowDown');
  expectFocusOn(rowEl(`msg_${FIRST_ROWS}`), 'the row after the last one drawn');
  const watch = watchSteps();
  key(document.activeElement!, 'End');
  expect(drawnIds().length).toBeLessThan(N);
  await settle();
  watch.stop();
  for (const added of watch.steps) expect(added).toBeLessThanOrEqual(MAX_STEP);
  expect(drawnIds().length).toBe(N);
  expectFocusOn(rowEl(`msg_${N - 1}`), 'the last row');
}, LONG);

test.skipIf(!hasDom)('Select all picks all 1,000 threads, not only the rows drawn', () => {
  draw({ phone: true, sections: [SECTIONS[0]!] });
  act(() => void rowEl('msg_0')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })));
  const all = host!.querySelector<HTMLElement>('[data-pick-bar] [aria-label="Select all"]')!;
  act(() => all.click());
  expect(host!.querySelector('[data-pick-bar] [data-pick-count]')!.getAttribute('data-pick-count')).toBe(String(N));
  expect(drawnIds().length).toBe(FIRST_ROWS);
});

test.skipIf(!hasDom)("a computer's short list (a rest no longer than the first rows) is drawn whole in its first commit, with no block", () => {
  const short = Array.from({ length: FIRST_ROWS * 2 }, (_, i) => row(i));
  draw({ phone: false, sections: [{ ...SECTIONS[0]!, threads: short }, SECTIONS[1]!] });
  expect(drawnIds()).toEqual(short.map((r) => r.thread_id));
  expect(host!.querySelector('[data-rows-rest]')).toBeNull();
});

test.skipIf(!hasDom)("a computer's list draws its first rows, then every row in tasks with no scroll, its rest held by one block; then rows that come are drawn at once and a scroll renders nothing", async () => {
  draw({ phone: false });
  // The first commit: the first rows, and one block for the rest (no row, no thread id), so the indicator is as long.
  expect(drawnIds().length).toBe(FIRST_ROWS);
  expect(host!.querySelectorAll('[data-section-id="new"] [data-rows-rest]').length).toBe(1);
  // Nothing scrolled, nothing pressed: every row, and the block gone.
  await settle();
  expect(drawnIds()).toEqual(ROWS.map((r) => r.thread_id));
  expect(host!.querySelector('[data-rows-rest]')).toBeNull();
  // Done: rows that come are drawn at once (no step), and a scroll renders nothing.
  draw({ phone: false, sections: [{ ...SECTIONS[0]!, threads: [...Array.from({ length: 200 }, (_, i) => row(`n${i}`)), ...ROWS] }, SECTIONS[1]!] });
  expect(drawnIds().length).toBe(N + 200);
  const after = await drawsDuring(async () => {
    scrollTo(N * ROW - VIEW);
    await settle(5);
  });
  expect(after.get('InboxList') ?? 0).toBe(0);
  expect(after.get('ListRow') ?? 0).toBe(0);
}, LONG);

test.skipIf(!hasDom)("a computer's Select all, pressed before the rest are drawn, picks all 1,000; J and K step by all of them", () => {
  draw({ phone: false, sections: [SECTIONS[0]!] });
  expect(drawnIds().length).toBe(FIRST_ROWS);
  // A computer's row is in its box (`.ib-rw[data-row]`): the rows not drawn yet are in the order after the last drawn.
  expect(listOrder(list())).toEqual(ROWS.map((r) => r.thread_id));
  act(() => void rowEl('msg_0')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })));
  act(() => host!.querySelector<HTMLElement>('[data-pick-bar] [aria-label="Select all"]')!.click());
  expect(host!.querySelector('[data-pick-bar] [data-pick-count]')!.getAttribute('data-pick-count')).toBe(String(N));
});

test.skipIf(!hasDom)("a computer's list opened on a thread far down draws its row and AROUND past it in the first commit", () => {
  draw({ phone: false, selected: 'msg_700' });
  expect(drawnIds().length).toBe(700 + 1 + AROUND);
  expect(rowEl('msg_700')).not.toBeNull();
});

test.skipIf(!hasDom)('the scroll indicator dragged to the bottom at once: the list draws on in bounded steps, the view kept at its growing end, to the last row', async () => {
  draw({ phone: true });
  // Laid out at its top, never scrolled: the drag is the list's first scroll.
  scrolledTo = 0;
  await settle();
  const ahead = drawnIds().length;
  const watch = watchSteps();
  // The very end of the rows drawn.
  scrollTo(ahead * ROW - VIEW);
  await settle();
  watch.stop();
  expect(drawnIds().length).toBe(N);
  expect(watch.steps.length).toBeGreaterThan(3);
  for (const added of watch.steps) expect(added).toBeLessThanOrEqual(MAX_STEP);
  // One drag: the view is at the true end, the last row in view.
  expect(scrolledTo).toBe(N * ROW - VIEW);
}, LONG);

test.skipIf(!hasDom)('a scroll that stops short of the drawn end, or a slow one down to it, keeps the view where it is', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  const ahead = drawnIds().length;
  scrollTo(ahead * ROW - VIEW - ROW);
  const short = scrolledTo;
  await settle();
  expect(scrolledTo).toBe(short);
  // A screen a frame, for 30 screens.
  for (let i = 0; i < 30; i++) {
    scrollTo(Math.min(scrolledTo! + VIEW, drawnIds().length * ROW - VIEW));
    await frame();
  }
  const slow = scrolledTo;
  await settle();
  expect(scrolledTo).toBe(slow);
  expect(drawnIds().length).toBeLessThan(N);
}, LONG);

/** An input's event, to the list only (a row's own touch handlers want real touches); a key's lands on the window. */
const send = (el: EventTarget, type: string, init: Record<string, unknown> = {}) => act(() => void el.dispatchEvent(Object.assign(new Event(type), init)));
/** The person's scroll up after such a drag: what came before the drag (a finger or mouse on the indicator), what at the scroll up. */
const PERSON = {
  'the finger still on the indicator, moved up': { before: 'touchstart', up: 'touchmove', scrolls: true },
  'a mouse still held on the scrollbar, moved up': { before: 'pointerdown', up: null, scrolls: true },
  'a key': { before: null, up: 'keydown', scrolls: true },
  'a touch': { before: null, up: 'touchstart', scrolls: false },
  'a wheel': { before: null, up: 'wheel', scrolls: false },
} as const;
for (const [how, { before, up, scrolls }] of Object.entries(PERSON)) {
  test.skipIf(!hasDom)(`${how} after such a drag stops the list keeping the view at its end, at once`, async () => {
    draw({ phone: true });
    scrollTo(0);
    await settle();
    if (before) send(list(), before, { pointerType: 'mouse' });
    scrollTo(drawnIds().length * ROW - VIEW);
    await frame();
    await frame();
    // Kept at the growing end so far.
    expect(scrolledTo).toBe(drawnIds().length * ROW - VIEW);
    if (up) send(up === 'keydown' ? window : list(), up);
    if (scrolls) scrollTo(scrolledTo! - 3 * ROW);
    const left = scrolledTo;
    await settle();
    expect(scrolledTo).toBe(left);
    expect(drawnIds().length).toBeLessThan(N);
  });
}

test.skipIf(!hasDom)('the view moved up under such a drag with no input of the person’s (rows above it shorter, rows in it taller) is kept at the end, to the last row', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  // The finger that dragged the indicator lifted before the view moved.
  send(list(), 'touchstart');
  send(list(), 'touchend');
  scrollTo(drawnIds().length * ROW - VIEW);
  await frame();
  expect(scrolledTo).toBe(drawnIds().length * ROW - VIEW);
  // Rows just above the view came out 40 px shorter and the browser moved the view up inside the shorter list; rows in
  // view came out 40 px taller, so the end moved down again: the view is 40 px short of it, and its event comes.
  scrollTo(scrolledTo! - 40);
  await settle();
  expect(drawnIds().length).toBe(N);
  expect(scrolledTo).toBe(N * ROW - VIEW);
}, LONG);

test.skipIf(!hasDom)('the list getting shorter under such a drag (rows in view took their real height) keeps the view at the end, to the last row', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  scrollTo(drawnIds().length * ROW - VIEW);
  await frame();
  expect(scrolledTo).toBe(drawnIds().length * ROW - VIEW);
  // Nine rows in view came out 26 px shorter than their estimate: the browser keeps the scroll inside the shorter list,
  // and its scroll event comes before the next step (a busy phone).
  shorter = 9 * 26;
  scrollTo(drawnIds().length * ROW - shorter - VIEW);
  await settle();
  expect(drawnIds().length).toBe(N);
  expect(scrolledTo).toBe(N * ROW - shorter - VIEW);
}, LONG);

test.skipIf(!hasDom)('rows at the end that take their real height a frame after the last row is drawn (taller than their estimate) still leave the view at the last row', async () => {
  // Frames as a browser runs them: every callback asked for before a frame runs in it, one asked for during a frame
  // in the next, and a task queued in a frame runs before the next one. They run when this test says, as in the test
  // below: frames on a real 16 ms timer raced `settle`'s own 20 ms frames, so on a loaded runner (a step a frame
  // taking longer to draw) a 20 ms frame passed with no step, `settle` took the list for done, and the test looked
  // with 342 of the 1,000 rows drawn, the list still drawing on (CI).
  const [raf, caf] = [window.requestAnimationFrame, window.cancelAnimationFrame];
  let queued = new Map<number, FrameRequestCallback>();
  let next = 1;
  window.requestAnimationFrame = (cb) => (queued.set(next, cb), next++);
  window.cancelAnimationFrame = (id) => void queued.delete(id);
  /** One frame: the callbacks asked for before it, then the step each queued in its own task. False: none was asked for. */
  const paint = async () => {
    if (!running || queued.size === 0) return false;
    const now = queued;
    queued = new Map();
    await actFrame(async () => {
      now.forEach((f) => f(performance.now()));
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    });
    return true;
  };
  /** Frames until neither the list nor the late heights ask for one (a drag's keeping asks for the next step while it lasts). */
  const idle = async () => {
    for (let i = 0; i < 500 && (await paint()); i++);
    expect(queued.size).toBe(0);
  };
  try {
    draw({ phone: true });
    scrollTo(0);
    await idle();
    // The rows the last step brings into view take their real height two frames later (a browser finds them in view
    // in the first and lays them out in the next): a name on two lines, 35 px taller in all. No scroll event comes
    // (the list grew below the view).
    const last = new MutationObserver(() => {
      if (drawnIds().length < N) return;
      last.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => void (shorter = -35)));
    });
    last.observe(list(), { childList: true, subtree: true });
    scrollTo(drawnIds().length * ROW - VIEW);
    await idle();
    last.disconnect();
    expect(drawnIds().length).toBe(N);
    expect(shorter).toBe(-35);
    expect(scrolledTo).toBe(N * ROW + 35 - VIEW);
  } finally {
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = caf;
  }
}, LONG);

test.skipIf(!hasDom)('rows arriving at the bottom while the view sits at the last row after such a drag are drawn below it; the view stays', async () => {
  // Frames run when this test says. The drag keeps the view at the end until the end has stood still a step with
  // every row drawn (`SETTLE`): two steps after the last row. Frames of wall time (`settle`) could end before those
  // two steps on a loaded runner, so the rows arrived while the view was still kept at the end and it followed them
  // (CI: 89,650, five rows down). Here the rows arrive once the list asks for no more frames: the keeping is over.
  const [raf, caf] = [window.requestAnimationFrame, window.cancelAnimationFrame];
  let queued = new Map<number, FrameRequestCallback>();
  let next = 1;
  window.requestAnimationFrame = (cb) => (queued.set(next, cb), next++);
  window.cancelAnimationFrame = (id) => void queued.delete(id);
  /** One frame: the callbacks asked for before it, then the step each queued in its own task. False: none was asked for. */
  const paint = async () => {
    if (!running || queued.size === 0) return false;
    const now = queued;
    queued = new Map();
    await actFrame(async () => {
      now.forEach((f) => f(performance.now()));
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    });
    return true;
  };
  /** Frames until the list asks for none (a drag's keeping always asks for the next step while it lasts). */
  const idle = async () => {
    for (let i = 0; i < 500 && (await paint()); i++);
    expect(queued.size).toBe(0);
  };
  try {
    draw({ phone: true });
    scrollTo(0);
    await idle();
    expect(drawnIds().length).toBeLessThan(N);
    scrollTo(drawnIds().length * ROW - VIEW);
    await idle();
    expect(drawnIds().length).toBe(N);
    expect(scrolledTo).toBe(N * ROW - VIEW);
    const arrived = ['a', 'b', 'c', 'd', 'e'].map((k) => row(`old_${k}`));
    draw({ phone: true, sections: [{ id: 'new', label: 'New', threads: [...ROWS, ...arrived] }] });
    await idle();
    expect(drawnIds().length).toBe(N + arrived.length);
    expect(scrolledTo).toBe(N * ROW - VIEW);
  } finally {
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = caf;
  }
}, LONG);

test.skipIf(!hasDom)('a scroll up after such a drag whose event comes after the next step is not pulled back to the end', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  send(list(), 'touchstart');
  scrollTo(drawnIds().length * ROW - VIEW);
  await frame();
  expect(scrolledTo).toBe(drawnIds().length * ROW - VIEW);
  // Up three rows (the finger still on the indicator moves); a step draws before the scroll event comes.
  send(list(), 'touchmove');
  scrolledTo = scrolledTo! - 3 * ROW;
  const left = scrolledTo;
  await frame();
  expect(scrolledTo).toBe(left);
  scrollTo(left);
  await settle();
  expect(scrolledTo).toBe(left);
  expect(drawnIds().length).toBeLessThan(N);
});

/** The indicator dragged to the bottom, the finger lifted (no input of the person's after): the list keeps the view at its end. */
async function dragToBottom(sections?: InboxListSection[]) {
  draw({ phone: true, sections });
  scrollTo(0);
  await settle();
  send(list(), 'touchstart');
  send(list(), 'touchend');
  scrollTo(drawnIds().length * ROW - view);
  await frame();
  expect(scrolledTo).toBe(drawnIds().length * ROW - view);
  expect(drawnIds().length).toBeLessThan(N);
}

// A screen reader's scroll, find in page, a scrollbar dragged in a browser that tells the page no press: no input.
for (const event of ['before the next step', 'after the next step'] as const) {
  test.skipIf(!hasDom)(`a scroll up of a few rows after such a drag with no input of the person’s, its event ${event}, ends the keeping; the view is not pulled back`, async () => {
    await dragToBottom();
    const left = scrolledTo! - 3 * ROW;
    if (event === 'before the next step') scrollTo(left);
    else {
      scrolledTo = left;
      await frame();
      expect(scrolledTo).toBe(left);
      scrollTo(left);
    }
    await settle();
    expect(scrolledTo).toBe(left);
    expect(drawnIds().length).toBeLessThan(N);
  });
}

test.skipIf(!hasDom)('a slow scroll up after such a drag with no input of the person’s (15 px a frame) is free within five frames, and never pulled back after', async () => {
  await dragToBottom();
  const pulled: number[] = [];
  for (let i = 0; i < 12; i++) {
    const want = scrolledTo! - 15;
    scrollTo(want);
    await frame();
    if (scrolledTo !== want) pulled.push(i);
  }
  expect(pulled.length).toBeGreaterThan(0);
  expect(pulled.every((i) => i < 5)).toBe(true);
  const left = scrolledTo!;
  await settle();
  expect(scrolledTo).toBe(left);
}, LONG);

test.skipIf(!hasDom)('such a drag keeps the view at the end no longer than its time limit, whatever happens', async () => {
  const realNow = performance.now.bind(performance);
  let skew = 0;
  performance.now = () => realNow() + skew;
  try {
    await dragToBottom();
    // Still kept: the view moved up a little with no input (rows taking their height) is put back.
    scrollTo(scrolledTo! - 20);
    await frame();
    expect(scrolledTo).toBe(drawnIds().length * ROW - VIEW);
    // Three seconds on, the same move is left where it is.
    skew = 3_001;
    const left = scrolledTo! - 20;
    scrollTo(left);
    await settle();
    expect(scrolledTo).toBe(left);
  } finally {
    performance.now = realNow;
  }
}, LONG);

test.skipIf(!hasDom)('on a slow phone still drawing rows past three seconds such a drag keeps the view at the end, until ten seconds from the drag', async () => {
  const realNow = performance.now.bind(performance);
  let skew = 0;
  performance.now = () => realNow() + skew;
  try {
    // More rows than the steps of ten seconds here draw.
    const rows = Array.from({ length: 4 * N }, (_, i) => row(i));
    await dragToBottom([{ id: 'new', label: 'New', threads: rows }]);
    /** The view moved up 20 px with no input: true when the keeping put it back. */
    const kept = async () => {
      const left = scrolledTo! - 20;
      scrollTo(left);
      await frame();
      return scrolledTo !== left;
    };
    // Each step on this phone comes 2.5 s after the one before (each draws rows), so the list keeps drawing.
    skew = 2_500;
    await frame();
    skew = 5_000;
    expect(await kept()).toBe(true);
    skew = 7_500;
    await frame();
    expect(drawnIds().length).toBeLessThan(rows.length);
    skew = 10_001;
    expect(await kept()).toBe(false);
  } finally {
    performance.now = realNow;
  }
}, LONG);

test.skipIf(!hasDom)('on a short view (a phone held sideways) resize noise added up does not end such a drag’s keeping; a scroll up a little larger does', async () => {
  view = 280;
  await dragToBottom();
  // Rows taking their real height move the view up 10 px, twice a frame apart: 20 px in all (more than 6% of 280 px).
  for (let i = 0; i < 2; i++) {
    scrollTo(scrolledTo! - 10);
    await frame();
    expect(scrolledTo).toBe(list().scrollHeight - view);
  }
  // A screen reader's scroll up of 40 px: left where it is.
  const left = scrolledTo! - 40;
  scrollTo(left);
  await settle();
  expect(scrolledTo).toBe(left);
  expect(drawnIds().length).toBeLessThan(N);
}, LONG);

test.skipIf(!hasDom)('such a drag keeps the view at the end only a few steps after every row is drawn, though the rows at the end go on moving it', async () => {
  await dragToBottom();
  // The end moves down at every frame (rows in view taking their height, a frame after), here past the last row drawn.
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = (cb) => raf((t) => ((shorter -= 5), cb(t)));
  try {
    for (let i = 0; i < 200 && drawnIds().length < N; i++) await frame();
    expect(drawnIds().length).toBe(N);
    for (let i = 0; i < 8; i++) await frame();
    const left = scrolledTo;
    for (let i = 0; i < 4; i++) await frame();
    expect(scrolledTo).toBe(left);
    expect(scrolledTo).toBeLessThan(list().scrollHeight - VIEW);
  } finally {
    window.requestAnimationFrame = raf;
  }
}, LONG);

test.skipIf(!hasDom)('a phone’s list that stops growing during such a drag (a wider window) takes away every listener it added, and nothing pulls the view after', async () => {
  // What the list adds to its scroller and the window, and takes away.
  const added: [EventTarget, string, unknown][] = [];
  const removed: [EventTarget, string, unknown][] = [];
  const TYPES = ['scroll', 'touchstart', 'touchmove', 'touchcancel', 'wheel', 'pointerdown', 'keydown', 'pointerup', 'pointercancel'];
  // The prototypes that hold the DOM's addEventListener (happy-dom's, not the runtime's own EventTarget).
  const owner = (o: object) => {
    let p: object | null = o;
    while (p && !Object.prototype.hasOwnProperty.call(p, 'addEventListener')) p = Object.getPrototypeOf(p);
    return p as EventTarget;
  };
  const protos = [...new Set([owner(document.createElement('div')), owner(window)])];
  const real = protos.map((p) => [p.addEventListener, p.removeEventListener] as const);
  protos.forEach((p, i) => {
    const [add, remove] = real[i]!;
    p.addEventListener = function (this: EventTarget, type: string, fn: unknown, ...rest: unknown[]) {
      if (TYPES.includes(type) && (this === window || (this as Element).classList?.contains('ib-lbody'))) added.push([this, type, fn]);
      return (add as (...a: unknown[]) => void).call(this, type, fn, ...rest);
    } as typeof add;
    p.removeEventListener = function (this: EventTarget, type: string, fn: unknown, ...rest: unknown[]) {
      removed.push([this, type, fn]);
      return (remove as (...a: unknown[]) => void).call(this, type, fn, ...rest);
    } as typeof remove;
  });
  try {
    await dragToBottom();
    const el = list();
    // The driver's (a row's swipe listens on the scroller too): its input, the one listener on both the scroller and the
    // window, and its scroll, added just before it.
    const input = added.find(([target, , fn]) => target === el && added.some(([t, , f]) => t === window && f === fn))?.[2];
    const first = added.findIndex(([target, , fn]) => target === el && fn === input);
    const ours = [added[first - 1]!, ...added.filter(([, , fn]) => fn === input)];
    expect(ours[0][0] === el && ours[0][1] === 'scroll').toBe(true);
    for (const type of TYPES) expect(ours.some(([, ty]) => ty === type)).toBe(true);
    draw({ phone: false });
    for (const [target, type, fn] of ours) expect(removed.some(([t, ty, f]) => t === target && ty === type && f === fn)).toBe(true);
  } finally {
    protos.forEach((p, i) => ([p.addEventListener, p.removeEventListener] = real[i]!));
  }
  const left = scrolledTo! - 3 * ROW;
  scrollTo(left);
  await settle();
  expect(scrolledTo).toBe(left);
}, LONG);

/** Two open groups: Waiting's 300 rows (a phone draws its first ones), then New's 10. */
const TWO: InboxListSection[] = [
  { id: 'waiting', label: 'Waiting on you', threads: ROWS.slice(0, 300).map((r) => ({ ...r, section: 'waiting' })) },
  { id: 'new', label: 'New', threads: ROWS.slice(300, 310) },
];
const press = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));

test.skipIf(!hasDom)('↑ from the group below goes to the last row of a group drawn only in part, drawn first, as on a computer', () => {
  draw({ phone: true, sections: TWO });
  expect(rowEl('msg_299')).toBeNull();
  const band = host!.querySelector<HTMLElement>('.ib-lbody [data-section-id="new"] button.ib-band')!;
  act(() => band.focus());
  press(band, 'ArrowUp');
  expectFocusOn(rowEl('msg_299'), 'the last row of Waiting on you');
});

test.skipIf(!hasDom)('J and K with a thread open step by the list’s whole order: K from the group below opens the last row of a group drawn only in part, drawn first', () => {
  draw({ phone: true, sections: TWO, selected: 'msg_300' });
  const body = list();
  expect(rowEl('msg_299')).toBeNull();
  expect(listOrder(body)).toEqual(ROWS.slice(0, 310).map((r) => r.thread_id));
  expect(listStep(body, 'msg_300', -1)).toEqual({ to: 'msg_299' });
  expect(rowEl('msg_299')).not.toBeNull();
  expect(listStep(body, 'msg_299', 1)).toEqual({ to: 'msg_300' });
});

test.skipIf(!hasDom)('a Shift range across groups picks every row between its ends, the rows not drawn yet too, and an action takes them all', () => {
  const archived: string[][] = [];
  const spy = { ...bulk, archive: async (rows: readonly InboxListRow[]) => void archived.push(rows.map((r) => r.thread_id)) } as unknown as BulkWrites;
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(<SidebarProvider><div className="pn-inbox"><InboxList title="Inbox" path={null} sections={TWO} filtered={false} narrow={false} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}} onRowAction={() => {}} bulk={spy} pinned={new Set()} phone /></div></SidebarProvider>));
  const click = (id: string, init: MouseEventInit) => act(() => void rowEl(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
  click('msg_0', { metaKey: true });
  click('msg_305', { shiftKey: true });
  expect(host!.querySelector('[data-pick-bar] [data-pick-count]')!.getAttribute('data-pick-count')).toBe('306');
  act(() => host!.querySelector<HTMLElement>('[data-pick-sheet] [data-bulk-action="archive"]')!.click());
  expect(archived).toEqual([ROWS.slice(0, 306).map((r) => r.thread_id)]);
});

test.skipIf(!hasDom)('a group folded by another path than its band (another window of the list) opens again at its first rows', async () => {
  const stored = new Map<string, string>();
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  try {
    draw({ phone: true });
    scrollTo(0);
    await settle();
    expect(drawnIds().length).toBeGreaterThan(FIRST_ROWS);
    // Another list in this browser folds New: the groups' cookie changes, this list draws again.
    stored.set(LIST_GROUPS_COOKIE, `new:${Date.now()}`);
    draw({ phone: true });
    expect(drawnIds().length).toBe(0);
    scrolledTo = null;
    stored.delete(LIST_GROUPS_COOKIE);
    draw({ phone: true });
    expect(drawnIds().length).toBe(FIRST_ROWS);
  } finally {
    resetStorageBackend();
  }
});

/** Waiting's 30 rows (the first titled Lighthouse), then New's 1,000. */
const DEEP: InboxListSection[] = [
  { id: 'waiting', label: 'Waiting on you', threads: Array.from({ length: 30 }, (_, i) => ({ ...row(`w${i}`, 'waiting'), subject: i === 0 ? 'Lighthouse' : `Waiting ${i}` })) },
  { id: 'new', label: 'New', threads: ROWS },
];
/** Scrolled a screen a frame down to New's row 300 at the view's top. */
async function deepInNew() {
  draw({ phone: true, sections: DEEP, search: true });
  for (let top = 0; top <= 330 * ROW; top += VIEW) {
    scrollTo(top);
    await frame();
  }
  scrollTo(330 * ROW);
  await settle();
}
const atTop = () => document.elementFromPoint(0, 1)?.getAttribute('data-thread-id');
/** Typed into Filter by typing, as a key does; the browser then says the list scrolled (the field sends it to its top). */
async function typeWords(text: string) {
  act(() => {
    const input = host!.querySelector<HTMLInputElement>('[data-title-filter-input]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  scrollTo(scrolledTo!);
  await settle();
}
/** The field's ×; the browser then says the list scrolled (back to its place). */
async function closeWords() {
  act(() => host!.querySelector<HTMLElement>('[data-title-filter-close]')!.click());
  scrollTo(scrolledTo!);
  await settle();
}

for (const [words, how] of [['zzz', 'nothing'], ['lighthouse', 'only a row in another group']] as const) {
  test.skipIf(!hasDom)(`Filter by typing closed after words matching ${how} puts the list back where it was, the same row in view, nothing drawn to the end`, async () => {
    await deepInNew();
    expect(atTop()).toBe('msg_300');
    act(() => openTitleFilter(list().scrollTop, 'inbox'));
    await typeWords(words);
    expect(drawnIds()).toEqual([]);
    await closeWords();
    expect(scrolledTo).toBe(330 * ROW);
    expect(atTop()).toBe('msg_300');
    expect(drawnIds().length).toBeLessThan(N);
  }, LONG);
}

test.skipIf(!hasDom)('Filter by typing closed after a reload with words in it draws the rows up to its place first, then puts it back', async () => {
  await deepInNew();
  act(() => openTitleFilter(list().scrollTop, 'inbox'));
  await typeWords('zzz');
  // A reload: a new page with the field and its words still there (this tab's storage), only the first rows drawn.
  act(() => root!.unmount());
  host!.remove();
  host = null;
  root = null;
  scrolledTo = null;
  draw({ phone: true, sections: DEEP, search: true });
  scrollTo(0);
  await settle();
  // One larger step, not many small ones: the close draws each run, then one commit draws them to the place. Counted in
  // the click alone: its act is not awaited, as awaiting it yields a task, in which the driver's next step (a frame
  // later, its size from the time rows took to render) could land and be counted too.
  const draws = await drawsDuring(() => {
    act(() => host!.querySelector<HTMLElement>('[data-title-filter-close]')!.click());
  });
  // The list's own scroll reached its place in that click: the rows up to it were drawn first, not in later steps.
  expect(list().scrollTop).toBe(330 * ROW);
  // Waiting's run and New's drawn by the close, then New's once more by the one commit that reaches the place.
  expect(draws.get('Run') ?? 0).toBeLessThanOrEqual(3);
  scrollTo(scrolledTo!);
  await settle();
  expect(list().scrollTop).toBe(330 * ROW);
  expect(atTop()).toBe('msg_300');
  expect(drawnIds().length).toBeLessThan(N);
}, LONG);

test.skipIf(!hasDom)('a row the typed words match keeps its element across the first key, clearing the words and the close, so the filter’s motion glides it', async () => {
  draw({ phone: true, sections: DEEP, search: true });
  scrollTo(0);
  await settle();
  const matched = rowEl('msg_1')!;
  act(() => openTitleFilter(list().scrollTop, 'inbox'));
  await typeWords('Thread 1');
  expect(rowEl('msg_2')).toBeNull();
  expect(rowEl('msg_1')).toBe(matched);
  await typeWords('');
  expect(rowEl('msg_2')).not.toBeNull();
  expect(rowEl('msg_1')).toBe(matched);
  await typeWords('Thread 1');
  expect(rowEl('msg_1')).toBe(matched);
  await closeWords();
  expect(rowEl('msg_2')).not.toBeNull();
  expect(rowEl('msg_1')).toBe(matched);
});

test.skipIf(!hasDom)('another pick of the filter menu ends a drag’s keeping the view at the end', async () => {
  draw({ phone: true, search: true });
  scrollTo(0);
  await settle();
  scrollTo(drawnIds().length * ROW - VIEW);
  await frame();
  await frame();
  expect(scrolledTo).toBe(drawnIds().length * ROW - VIEW);
  draw({ phone: true, search: true, picks: { ...NO_LIST_FILTER, notSeen: true } });
  const left = scrolledTo;
  await settle();
  expect(scrolledTo).toBe(left);
  expect(drawnIds().length).toBeLessThan(N);
});

test.skipIf(!hasDom)('a drag’s keeping the view at the end stops when a step there draws nothing, so a later step does not pull the view to the end', async () => {
  draw({ phone: true });
  scrollTo(0);
  await settle();
  scrollTo(drawnIds().length * ROW - VIEW);
  await frame();
  // The rows cannot be measured for a frame: the step at the end draws nothing.
  flat = true;
  await frame();
  await frame();
  flat = false;
  expect(drawnIds().length).toBeLessThan(N);
  // The list's own scroll (no event), then a step for something else (a resize).
  act(() => void (list().scrollTop = 100 * ROW));
  act(() => void window.dispatchEvent(new Event('resize')));
  await settle();
  expect(scrolledTo).toBe(100 * ROW);
});

test.skipIf(!hasDom)('leaving picking after a range that ends at the last row drawn focuses the row after it in the list’s order, drawn first', async () => {
  draw({ phone: true, sections: TWO });
  const click = (id: string, init: MouseEventInit) => act(() => void rowEl(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
  click('msg_5', { metaKey: true });
  click(`msg_${FIRST_ROWS - 1}`, { shiftKey: true });
  expect(rowEl(`msg_${FIRST_ROWS}`)).toBeNull();
  act(() => host!.querySelector<HTMLElement>('[data-pick-done]')!.click());
  await frame();
  expectFocusOn(rowEl(`msg_${FIRST_ROWS}`), 'the row after the last pick');
});
