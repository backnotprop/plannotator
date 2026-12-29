/**
 * The Done list on the window's own InboxList, fed as App feeds it (held.ts `doneSections`): one list whatever the view,
 * the latest to end first, unread ones still bold, and Archive all in its ⋮ for exactly the rows it shows.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxRowDone } from '@plannotator/core/inbox-types';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { doneAt, doneSections, listGroups } from './held';
import { listArchiveAllRows } from './markAllRead';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { LIST_VIEW_COOKIE, resetListViewForTests } = await import('./listView');
const { resetListGroupsForTests } = await import('./listGroups');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const stored = new Map<string, string>();
let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  stored.clear();
  setStorageBackend({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value),
    removeItem: (key) => void stored.delete(key),
  });
  resetListViewForTests();
});
afterEach(() => {
  if (hasDom) {
    act(() => root?.unmount());
    host?.remove();
    document.body.innerHTML = '';
  }
  root = null;
  host = null;
  resetListGroupsForTests();
  resetListViewForTests();
  resetStorageBackend();
});

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const DAY = 24 * 60;

function row(id: string, section: InboxListRow['section'], extra: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_a',
    project: { id: 'prj_a', name: 'harbor' },
    subject: `Thread ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Claude Code' },
    created_at: ago(3 * DAY),
    last_at: ago(3 * DAY),
    last_agent_at: ago(3 * DAY),
    last_author: 'agent',
    message_count: 2,
    section,
    unread: false,
    unseen: 0,
    answered_not_sent: false,
    waiting_since: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    sent: null,
    resolved_at: null,
    priority: null,
    snoozed: null,
    ...extra,
  } as unknown as InboxListRow;
}
const merged = (n: number, minutesAgo: number): InboxRowDone => ({ at: ago(minutesAgo), end_known: true as const, how: { kind: 'pulls', merged: [`github.com/acme/harbor#${n}`], closed: [] } });
const pulls = (n: number) => ({ pulls: { count: 1, headline: { key: `github.com/acme/harbor#${n}`, state: 'merged' as const } } });

// Today's two (just now and a second before), one three days ago, one twelve days ago (kept, below, not counted this week).
const LIST = listGroups({
  sections: [
    { id: 'new', label: 'New since you looked', threads: [row('news', 'new', { unread: true, unseen: 1, last_at: ago(2), last_agent_at: ago(2) }), row('d-214', 'new', { unread: true, unseen: 1, done: merged(214, 0), ...pulls(214) })] },
    { id: 'sent', label: 'Sent', threads: [row('d-all', 'sent', { done: { at: ago(1 / 60), how: { kind: 'steps', done: 3, total: 3 } }, ...pulls(12) })] },
    {
      id: 'quiet',
      label: 'Quiet',
      threads: [row('d-old', 'quiet', { done: merged(52, 12 * DAY), ...pulls(52) }), row('d-88', 'quiet', { done: merged(88, 3 * DAY), ...pulls(88) }), row('calm', 'quiet')],
    },
  ],
  snoozed: [row('zz', 'quiet', { snoozed: { until: ago(-600), at: ago(60) } })],
});

function render(sections = doneSections(LIST)): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <InboxList title="Inbox" path={null} sections={sections} sort={{ epoch: 1, keep: null, by: doneAt }} filtered={false} narrow={false} phone={false} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}} empty={<p data-test-empty="">Nothing here</p>} />
      </SidebarProvider>,
    ),
  );
  return host;
}

const rowsIn = (el: HTMLElement) => [...new Set([...el.querySelectorAll('.ib-lbody [data-thread-id]')].map((node) => node.getAttribute('data-thread-id')))];

describe.skipIf(!hasDom)('the Done list', () => {
  for (const view of ['list', 'groups', 'agents']) {
    test(`in the ${view} look: one list, the latest to end first, no band`, () => {
      stored.set(LIST_VIEW_COOKIE, view);
      const el = render();
      expect(rowsIn(el)).toEqual(['d-214', 'd-all', 'd-88', 'd-old']);
      expect(el.querySelector('.ib-lbody [data-section-id="done"]')).toBeNull();
    });
  }

  test('Archive all takes exactly its rows, an unread one too', () => {
    expect(listArchiveAllRows(doneSections(LIST)).map((r) => r.thread_id).sort()).toEqual(['d-214', 'd-88', 'd-all', 'd-old']);
  });
});
