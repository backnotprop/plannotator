/**
 * A coordinator's folded row in a phone's list (components/phoneRowMount.tsx draws a group's rows in steps as the list
 * is scrolled, finding the last row it drew straight in its group; CoordinatorFoldRow.tsx is drawn in that run with
 * `data-run-id`, not a thread's id).
 *
 * What this catches: the folded row, drawn last in a step, stopping its group from growing, so rows below it are never
 * drawn however far the list is scrolled (a group longer than the first step); the list's order of threads (J K, a
 * Shift range) leaving out the rows not drawn yet after it, or holding the row's own `co:` id; ↑ from below handing
 * that id on as a thread.
 *
 * happy-dom has no layout, so this file says where things are: the list's scroller is 800 px tall at the top and each
 * row straight in a group is 90 px, one after another, the list scrolled `scrolledTo` down.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no fetch.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ListModel } from '../api';

const hasDom = typeof document !== 'undefined';
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxList } = (hasDom ? await import('../components/InboxList') : {}) as typeof import('../components/InboxList');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { FIRST_ROWS, listRowOrder, runEndPast } = (hasDom ? await import('../components/phoneRowMount') : {}) as typeof import('../components/phoneRowMount');
const { putList } = await import('../data/queries/list');
const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
const { resetAgentFoldsForTests } = await import('../agentsView/folds');
const { resetListGroupsForTests } = await import('../listGroups');

const VIEW = 800;
const ROW = 90;
const N = 200;
const RUN_ROW = '.ib-group > :is([data-thread-id], [data-run-id])';

let scrolledTo: number | null = null;
const realRect = hasDom ? Element.prototype.getBoundingClientRect : null;
const realFromPoint = hasDom ? document.elementFromPoint : null;
const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 390, width: 390, x: 0, y: top, toJSON() {} }) as DOMRect;
let root: Root | null = null;
let host: HTMLElement | null = null;
let running = false;
let inFrame: PromiseLike<void> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  running = true;
  scrolledTo = null;
  resetCoordinatorsForTest();
  resetAgentFoldsForTests();
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (scrolledTo === null || !host) return box(0, 0);
    if (this.classList.contains('ib-lbody')) return box(0, VIEW);
    if (this.matches(RUN_ROW)) return box([...host.querySelectorAll(RUN_ROW)].indexOf(this) * ROW - scrolledTo, ROW);
    return box(0, 0);
  };
  document.elementFromPoint = (_x: number, y: number) => (scrolledTo === null || !host ? null : (host.querySelectorAll(RUN_ROW)[Math.floor((y + scrolledTo) / ROW)] ?? null));
});

afterEach(async () => {
  if (!hasDom) return;
  running = false;
  try {
    await inFrame;
  } catch {}
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  Element.prototype.getBoundingClientRect = realRect!;
  document.elementFromPoint = realFromPoint!;
  resetCoordinatorsForTest();
  resetAgentFoldsForTests();
  resetListGroupsForTests();
});

function row(i: number): InboxListRow {
  return {
    thread_id: `msg_${i}`,
    project_id: 'prj_q',
    subject: `Thread ${i}`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${i}`, name: null },
    created_at: '2026-12-05T10:00:00.000Z',
    last_at: new Date(Date.parse('2026-12-06T10:00:00.000Z') - i * 60_000).toISOString(),
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: false,
    project: { id: 'prj_q', name: 'quill-docs' },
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
const SECTIONS: InboxListSection[] = [{ id: 'new', label: 'New since you looked', threads: ROWS }];

function coordinator(held: readonly string[]): InboxCoordinator {
  return { id: 'coo_docs', thread_id: 'coo_docs-chat', name: 'Docs pass', managed: held.map((thread_id) => ({ thread_id, how: 'started', from_message_id: null, added_at: '2026-12-05T09:00:00.000Z' })), created_at: '2026-12-05T09:00:00.000Z' } as InboxCoordinator;
}

function draw(): void {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient();
  putList(client, { sections: SECTIONS } as unknown as ListModel);
  act(() =>
    root!.render(
      <QueryClientProvider client={client}>
        <SidebarProvider>
          <div className="pn-inbox">
            <InboxList title="Inbox" path={null} sections={SECTIONS} sort={{ epoch: 1, keep: null }} filtered={false} narrow={false} phone={true} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}} />
          </div>
        </SidebarProvider>
      </QueryClientProvider>,
    ),
  );
}

const list = () => host!.querySelector<HTMLElement>('.ib-lbody')!;
const drawn = () => [...host!.querySelectorAll(RUN_ROW)].map((el) => el.getAttribute('data-thread-id') ?? el.getAttribute('data-run-id'));
const frame = (): PromiseLike<void> => {
  if (!running) return new Promise<void>(() => {});
  inFrame = act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  return inFrame;
};
const scrollTo = (px: number) => {
  scrolledTo = px;
  const el = list();
  if (!Object.getOwnPropertyDescriptor(el, 'scrollTop')) {
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrolledTo ?? 0, set: (to: number) => void (scrolledTo = Math.max(0, Math.min(to, el.scrollHeight - VIEW))) });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => VIEW });
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => el.querySelectorAll(RUN_ROW).length * ROW });
  }
  act(() => void el.dispatchEvent(new Event('scroll')));
};
async function settle(limit = 60) {
  let was = -1;
  for (let i = 0; i < limit; i++) {
    await frame();
    const n = drawn().length;
    if (n === was && i > 2) return;
    was = n;
  }
}

// The folded row's place in the group's run: the first row, the last of the first step, the first after it, deep in,
// and the last. Each time the coordinator holds three threads from that place on, folded into its one row.
const PLACES = [0, FIRST_ROWS - 1, FIRST_ROWS, 150, N - 3];

describe.skipIf(!hasDom)('a coordinator’s folded row in a phone’s long group', () => {
  for (const at of PLACES) {
    test(`folded row at ${at}: every row is reached by scrolling, in order, nothing but rows; the list's order is threads only`, async () => {
      const held = [at, at + 1, at + 2].map((i) => `msg_${i}`);
      setCoordinatorsForTest(true, [coordinator(held)]);
      draw();
      const all = ROWS.map((r) => r.thread_id).filter((id) => !held.includes(id));
      const items = [...all.slice(0, at), 'co:coo_docs', ...all.slice(at)];
      expect(drawn()).toEqual(items.slice(0, FIRST_ROWS));
      // Before any scroll: the list's order is every thread, those not drawn yet too, and never the row's own id.
      expect(listRowOrder(list())).toEqual(all);
      // ↑ onto the last drawn row of the run goes to the run's last thread, never to the folded row's id.
      const lastDrawn = items[FIRST_ROWS - 1]!;
      expect(runEndPast(list(), lastDrawn)).toBe(all[all.length - 1]!);
      // Down a screen at a time to the end: the group grows past the folded row to its last row.
      for (let top = 0; top <= items.length * ROW; top += VIEW) {
        scrollTo(Math.min(top, Math.max(0, drawn().length * ROW - VIEW)));
        await frame();
      }
      scrollTo(Math.max(0, items.length * ROW - VIEW));
      await settle();
      expect(drawn()).toEqual(items);
      expect(listRowOrder(list())).toEqual(all);
      // Nothing but the band and rows in the group: no stand-in, no empty space.
      const group = host!.querySelector('[data-section-id="new"]')!;
      expect([...group.children].every((el) => el.matches('[data-thread-id], [data-run-id]') || el.querySelector('button.ib-band') !== null || el.matches('button.ib-band'))).toBe(true);
    }, 20_000);
  }
});
