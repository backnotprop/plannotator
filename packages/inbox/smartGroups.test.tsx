/**
 * Smart groups on the window's own InboxList (smartGroups.ts), fed as App feeds it. What regresses: a tab that draws
 * groups, or All that does not; and Show leaving the rows it brings in inside a group the person closed (the owner,
 * 2026-11-08: "I want it to open up whatever groups they appear in").
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow, InboxListSection, InboxSectionId } from '@plannotator/core/inbox-types';
import type { ListSort } from './listView';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { LIST_VIEW_COOKIE, resetListViewForTests } = await import('./listView');
const { heldNotice } = await import('./held');
const { landsIn } = await import('./smartGroups');
const { resetListGroupsForTests } = await import('./listGroups');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

let root: Root | null = null;
let host: HTMLElement;
const stored = new Map<string, string>();

beforeEach(() => {
  if (!hasDom) return;
  stored.clear();
  stored.set(LIST_VIEW_COOKIE, 'smart');
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  resetListViewForTests();
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  resetListGroupsForTests();
  resetStorageBackend();
  resetListViewForTests();
});

function row(id: string, section: InboxSectionId, at: string): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_1',
    project: { id: 'prj_1', name: 'alpha' },
    subject: `Thread ${id}`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${id}`, name: null },
    created_at: at,
    last_at: at,
    last_agent_at: at,
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: { open: section === 'waiting' ? 1 : 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 },
    waiting_on_person: section === 'waiting',
    thread_name: null,
    section,
    unread: section !== 'quiet',
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
  } as InboxListRow;
}

const OLD = '2026-10-10T10:00:00.000Z';
const ORDER: InboxSectionId[] = ['waiting', 'new', 'quiet'];
const sections = (rows: InboxListRow[]): InboxListSection[] => ORDER.map((id) => ({ id, label: id, threads: rows.filter((r) => r.section === id) }));
const START = [row('t_wait', 'waiting', OLD), row('t_new', 'new', OLD), row('t_quiet', 'quiet', OLD)];

/** The rows drawn in the commit Show makes, where App picks the row the focus goes to. */
let drawnWithShow: string[] = [];
let arrive: (row: InboxListRow) => void = () => {};
let sortBy: (sort: ListSort) => void = () => {};
function Held() {
  const [shown, setShown] = useState(() => sections(START));
  const [latest, setLatest] = useState(shown);
  const [sort, setSort] = useState<ListSort>({ epoch: 0, keep: null, whole: true });
  arrive = (next) => act(() => setLatest((was) => sections([...was.flatMap((s) => s.threads), next])));
  sortBy = (next) => act(() => setSort(next));
  const held = heldNotice(shown, latest);
  useLayoutEffect(() => {
    if (shown === latest) drawnWithShow = [...host.querySelectorAll('.ib-lbody [data-thread-id]')].map((el) => el.getAttribute('data-thread-id')!);
  }, [shown]);
  return (
    <SidebarProvider>
      <div className="pn-inbox">
        <InboxList title="Inbox" path={null} sections={shown} filtered={false} narrow={false} selectedThreadId={null} sort={sort} notice={held.text ? { count: held.count, project: held.project ?? null, lands: () => landsIn(shown, latest) } : null} onShowNew={() => setShown(latest)} onOpen={() => {}} />
      </div>
    </SidebarProvider>
  );
}
function draw() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Held />));
}
const bands = () => [...host.querySelectorAll('.ib-lbody [role="group"][data-section-id]')].map((el) => `${el.getAttribute('data-section-id')}:${el.querySelector('.ib-band')!.getAttribute('aria-expanded') === 'true' ? 'open' : 'closed'}`);
const press = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());

test.skipIf(!hasDom)('All draws the groups, Quiet closed; another tab draws one list', () => {
  draw();
  expect(bands()).toEqual(['waiting:open', 'new:open', 'quiet:closed']);
  expect(host.querySelector('[data-flat-list]')).toBeNull();
  sortBy({ epoch: 0, keep: null });
  expect(bands()).toEqual([]);
  expect(host.querySelectorAll('[data-flat-list] [data-thread-id]')).toHaveLength(3);
});

test.skipIf(!hasDom)('Show opens the closed group its rows land in, and no other closed group', () => {
  draw();
  press('[data-section-id="waiting"] .ib-band');
  press('[data-section-id="new"] .ib-band');
  expect(bands()).toEqual(['waiting:closed', 'new:closed', 'quiet:closed']);
  arrive(row('t_late', 'new', '2026-11-08T10:00:00.000Z'));
  expect(bands()).toEqual(['waiting:closed', 'new:closed', 'quiet:closed']);
  press('[data-inbox-notice]');
  expect(bands()).toEqual(['waiting:closed', 'new:open', 'quiet:closed']);
  expect(drawnWithShow).toContain('t_late');
});
