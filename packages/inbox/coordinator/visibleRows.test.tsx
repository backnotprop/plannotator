/**
 * The Threads panel's long lists draw the rows in view only (VisibleRows.tsx). What this catches: a list of hundreds
 * drawing every row again; a short list losing rows, or getting blanks; the scrolled height changing as rows come and
 * go (a jumping scrollbar); and the rows that must outlive a scroll being taken away: the focused one with its
 * neighbours (Tab), the open drop-down's, the one the coordinator points at. Also a list that grows past the limit
 * dropping the focus, rows above the view moving what is read, a step count gone stale on a row that scrolls in, and an ask whose thread is not drawn reading as one that has none.
 *
 * happy-dom lays nothing out, so a small stand-in stacks the list's children: a blank by its style, a row 32 px.
 * DOM-gated: runs under DOM_TESTS=1, from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { CoordinatorLine } from './useCoordinatorLines';
import { useListPlace } from './listPlace';
import { DRAW_ALL, VisibleRows } from './VisibleRows';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const ROW = 32;
const VIEW = 640;

let root: Root | null = null;
let host: HTMLElement | null = null;
const undo: (() => void)[] = [];

const heightOf = (el: Element): number => (el.classList.contains('ib-co-gap') ? parseFloat((el as HTMLElement).style.height) : ROW);
function fake(proto: object, name: string, value: PropertyDescriptor) {
  const had = Object.getOwnPropertyDescriptor(proto, name);
  Object.defineProperty(proto, name, { configurable: true, ...value });
  undo.push(() => (had ? Object.defineProperty(proto, name, had) : delete (proto as Record<string, unknown>)[name]));
}

beforeEach(() => {
  if (!hasDom) return;
  fake(HTMLElement.prototype, 'clientHeight', { get(this: HTMLElement) { return this.classList.contains('ib-co-scroll') ? VIEW : 0; } });
  fake(HTMLElement.prototype, 'getBoundingClientRect', {
    value(this: Element) {
      let top = 0;
      let height = VIEW;
      const list = this.parentElement;
      if (this.tagName === 'LI' && list) {
        height = heightOf(this);
        for (const el of list.children) {
          if (el === this) break;
          top += heightOf(el);
        }
        top -= this.closest('.ib-co-scroll')?.scrollTop ?? 0;
      }
      return { top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => '' };
    },
  });
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  for (const back of undo.splice(0).reverse()) back();
});

async function draw(node: ReactNode) {
  if (!root) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(node));
}
const ids = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);
const same = (id: string) => id;
const Panel = ({ children }: { children: ReactNode }) => {
  const scroller = useRef<HTMLDivElement>(null);
  useListPlace(scroller);
  return <div className="ib-co-scroll" ref={scroller}>{children}</div>;
};
const list = (items: string[], keep: string[] = []) => (
  <Panel><div className="ib-co-rows"><ul>
    <VisibleRows items={items} idOf={same} keep={keep}>
      {(id, place) => <li ref={place.ref} aria-posinset={place.at} aria-setsize={place.of} data-row={id}><button type="button">{id}</button></li>}
    </VisibleRows>
  </ul></div></Panel>
);
const drawn = () => [...host!.querySelectorAll<HTMLElement>('[data-row]')].map((r) => r.dataset.row!);
const row = (id: string) => host!.querySelector<HTMLElement>(`[data-row="${id}"]`);
const total = () => [...host!.querySelector('ul')!.children].reduce((sum, el) => sum + heightOf(el), 0);
const scrollTo = (top: number) => act(async () => {
  const scroller = host!.querySelector('.ib-co-scroll')!;
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event('scroll'));
});

test.if(hasDom)('a list at the limit draws every row and no blank; one row more draws only those near the view', async () => {
  await draw(list(ids(DRAW_ALL)));
  expect(drawn()).toEqual(ids(DRAW_ALL));
  expect(host!.querySelector('.ib-co-gap, [aria-setsize]')).toBeNull();
  const focused = row('r3')!.querySelector('button')!;
  focused.focus();
  // It grows past the limit: the same elements, and the focus, stay.
  await draw(list(ids(1000)));
  expect(row('r3')!.querySelector('button')).toBe(focused);
  expectFocusOn(focused);
  expect(drawn().length).toBeLessThan(90);
  expect(row('r2')!.getAttribute('aria-posinset')).toBe('3');
  expect(row('r2')!.getAttribute('aria-setsize')).toBe('1000');
});

test.if(hasDom)('scrolled anywhere, the view is full of rows in order and the list stays as tall as all of them', async () => {
  await draw(list(ids(1000)));
  for (const top of [0, 300, 5000, 16_000, 1000 * ROW - VIEW, 9000, 0]) {
    await scrollTo(top);
    const first = Math.floor(top / ROW);
    const inView = ids(1000).slice(first, first + VIEW / ROW);
    expect(drawn().filter((id) => inView.includes(id))).toEqual(inView);
    expect(drawn().length).toBeLessThan(90);
    expect(total()).toBe(1000 * ROW);
  }
});

// The panel went blank here: just past a list, in the group or the Asks under it, its range never settled (React's error 185).
test.if(hasDom)('scrolled from the end of a list to any place past it, it settles', async () => {
  await draw(list(ids(1000)));
  for (let past = 0; past <= 2 * VIEW; past += VIEW / 8) {
    await scrollTo(1000 * ROW - VIEW);
    await scrollTo(1000 * ROW + past);
    expect(total(), `${past} px past the end`).toBe(1000 * ROW);
  }
});

// The jump draws at once, and with it an update still waiting: here one that takes the list's first row away.
test.if(hasDom)('a far jump while the first row is on its way out: the view is drawn and nothing throws', async () => {
  const errors: unknown[] = [];
  const onError = (event: Event) => void errors.push((event as ErrorEvent).error ?? event);
  window.addEventListener('error', onError);
  undo.push(() => window.removeEventListener('error', onError));
  const Leaving = () => {
    const [items, setItems] = useState(ids(1000));
    const jump = () => {
      setItems((now) => now.slice(1));
      const scroller = host!.querySelector('.ib-co-scroll')!;
      scroller.scrollTop = 16_000;
      try { scroller.dispatchEvent(new Event('scroll')); } catch (error) { errors.push(error); }
      expect(row('r0'), 'gone within the jump itself').toBeNull();
    };
    return <><button type="button" id="jump" onClick={jump} />{list(items)}</>;
  };
  await draw(<Leaving />);
  await act(async () => host!.querySelector<HTMLElement>('#jump')!.click());
  expect(errors).toEqual([]);
  expect(row('r0')).toBeNull();
  expect(row('r505')).not.toBeNull();
});

test.if(hasDom)('scrolled far away, the focused row with its neighbours, the kept row and both ends are still there', async () => {
  await draw(list(ids(1000), ['r700']));
  await scrollTo(3200);
  const focused = row('r105')!.querySelector('button')!;
  await act(async () => focused.focus());
  await scrollTo(16_000);
  expectFocusOn(focused);
  for (const id of ['r0', 'r104', 'r105', 'r106', 'r700', 'r999']) expect(row(id), id).not.toBeNull();
  expect(row('r110')).toBeNull();
  expect(total()).toBe(1000 * ROW);
});

test.if(hasDom)("Safari's engine: rows that come or leave above the view do not move what is read, nor does the top row moving away; a scroll under way is left alone", async () => {
  const vendor = Object.getOwnPropertyDescriptor(navigator, 'vendor');
  Object.defineProperty(navigator, 'vendor', { configurable: true, value: 'Apple Computer, Inc.' });
  try {
    const all = ids(1000);
    await draw(list(all));
    await scrollTo(6380);
    await scrollTo(6400);
    const scroller = document.querySelector<HTMLElement>('.ib-co-scroll')!;
    // One scroll event after another: setting `scrollTop` now would stop a smooth scroll.
    await draw(list(['new0', ...all]));
    expect(scroller.scrollTop).toBe(6400);
    await act(() => new Promise((done) => setTimeout(done, 200)));
    // A single jump is over at once: an update right behind it is held.
    await scrollTo(6400);
    const seen = () => row('r203')!.getBoundingClientRect().top;
    const was = seen();
    await draw(list(['new1', 'new2', 'new0', ...all]));
    expect(seen()).toBe(was);
    await draw(list(all.slice(5)));
    expect(seen()).toBe(was);
    // The row at the view's very top goes to the head of the list, as one with news does.
    await draw(list(['r200', ...all.slice(5).filter((id) => id !== 'r200')]));
    expect(seen()).toBe(was);
  } finally {
    if (vendor) Object.defineProperty(navigator, 'vendor', vendor);
    else delete (navigator as { vendor?: string }).vendor;
  }
});

const at = new Date().toISOString();
function line(i: number): CoordinatorLine {
  const id = `msg_${i}`;
  return {
    id, machine: null, entry: { thread_id: id, how: 'started', from_message_id: null, added_at: at },
    row: { thread_id: id, thread_name: `Worker ${i}`, subject: `Worker ${i}`, last_at: at, questions: { open: 0 } } as unknown as InboxListRow,
    thread: { id, agent: null } as unknown as CoordinatorLine['thread'],
    place: { group: 'working', mark: 'working', why: null, steps: null, pr: null, at: 0 } as unknown as CoordinatorLine['place'],
  };
}

test.if(hasDom)('the coordinator points at a thread far down: its row is drawn and scrolled to', async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const lines = Array.from({ length: 400 }, (_, i) => line(i));
  const coordinator: InboxCoordinator = {
    id: 'coo_1', thread_id: 'msg_chat', name: 'Desk', created_at: at, managed: lines.map((l) => l.entry), activity: [],
  };
  const all = { lines, groups: [{ group: 'working' as const, lines }], byId: new Map(lines.map((l) => [l.id, l])) };
  const went: (string | null)[] = [];
  fake(Element.prototype, 'scrollIntoView', { value(this: Element) { went.push(this.getAttribute('data-co-row')); } });
  const panel = (pointed?: InboxCoordinator['pointed']) => <CoordinatorList coordinator={{ ...coordinator, pointed }} lines={all} onOpen={() => {}} onJumpToAsk={() => {}} />;
  await draw(panel());
  const worker = (i: number) => host!.querySelector(`[data-co-row="msg_${i}"]`);
  expect(worker(300)).toBeNull();

  await draw(panel({ thread_id: 'msg_300', at: new Date().toISOString() } as InboxCoordinator['pointed']));
  await act(async () => void (await new Promise((done) => requestAnimationFrame(done))));
  expect(worker(300)).not.toBeNull();
  expect(went).toEqual(['msg_300']);
});

test.if(hasDom)("a worker's new step count shows at once in view, and on a row out of view when it scrolls in; rows nothing changed on read nothing", async () => {
  const { CoordinatorList } = await import('./CoordinatorList');
  const { PanelSteps, usePanelSteps } = await import('./coordinatorStepChanges');
  const { createStepsBus } = await import('../steps/useThreadSteps');
  const bus = createStepsBus();
  const lines = Array.from({ length: 400 }, (_, i) => {
    const made = line(i);
    return { ...made, place: { ...made.place, steps: { done: 0, total: 2 } } as CoordinatorLine['place'] };
  });
  const coordinator: InboxCoordinator = { id: 'coo_1', thread_id: 'msg_chat', name: 'Desk', created_at: at, managed: lines.map((l) => l.entry), activity: [] };
  const all = { lines, groups: [{ group: 'working' as const, lines }], byId: new Map(lines.map((l) => [l.id, l])) };
  const Steps = () => (
    <PanelSteps.Provider value={usePanelSteps(all.byId, true, bus.subscribe)}><CoordinatorList coordinator={coordinator} lines={all} onOpen={() => {}} /></PanelSteps.Provider>
  );
  const reads: string[] = [];
  const steps = [{ id: 'stp_1', presence: 'working', updated_at: at, agent: { kind: 'agent', host: 'codex', session: 's', name: null }, steps: [{ step: 'A', status: 'done', note: null, at }, { step: 'B', status: 'doing', note: null, at }] }];
  const was = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    reads.push(String(input));
    return Response.json({ on: true, steps });
  }) as typeof fetch;
  undo.push(() => void (globalThis.fetch = was));
  const count = (i: number) => host!.querySelector(`[data-co-row="msg_${i}"] .ib-co-steps`)?.textContent;
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
  await draw(<Steps />);
  expect([count(3), count(300)]).toEqual(['0/2', undefined]);
  await act(async () => {
    bus.emit('msg_3');
    bus.emit('msg_300');
  });
  await settle();
  expect(count(3)).toBe('1/2');
  expect(reads).toEqual(['/api/inbox/threads/msg_3/steps']);
  await scrollTo(300 * ROW);
  await settle();
  expect([count(300), count(301)]).toEqual(['1/2', '0/2']);
  expect(reads.slice(1)).toEqual(['/api/inbox/threads/msg_300/steps']);
});

test.if(hasDom)('Review draws a slice of 1,000 results and opens work without asking for approval', async () => {
  const { ReviewWall } = await import('./ReviewWall');
  const tile = (id: string) => ({ id, title: id, views: [] });
  let opened = '';
  await draw(<ReviewWall waiting={[tile('waiting')]} other={[tile('not-picked')]} seen={[]}
    fresh={[tile('not-merged'), ...ids(999).map(tile)]} open={id => { opened = id; }} />);
  const buttons = () => host!.querySelectorAll<HTMLButtonElement>('[data-review-tile]');
  expect(buttons().length).toBeLessThan(150);
  await scrollTo(250 * ROW);
  const middle = host!.querySelector<HTMLButtonElement>('[data-review-tile=r500]')!;
  act(() => middle.click());
  expect(opened).toBe('r500');
  expect(host!.querySelector('.ib-review-all')).toBeNull();
});
