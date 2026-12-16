/**
 * The Done pile on the window's own InboxList, fed as App feeds it (held.ts `listGroups`): in Smart groups a folded
 * "Done" band under the Snoozed band, its count today and this week, opening on its rows, the latest to end first,
 * each saying how it ended where its PR mark sits; in Simple list the done rows leave the run for one folded "Done"
 * line under Snoozed, counted for this week.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxRowDone } from '@plannotator/core/inbox-types';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { listGroups } from './held';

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
  stored.set('plannotator-inbox-list-view', 'grouped'); // Written for Smart groups (testing/smartGroups.ts).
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
const merged = (n: number, minutesAgo: number): InboxRowDone => ({ at: ago(minutesAgo), how: { kind: 'pulls', merged: [`github.com/acme/harbor#${n}`], closed: [] } });
const pulls = (n: number) => ({ pulls: { count: 1, headline: { key: `github.com/acme/harbor#${n}`, state: 'merged' as const } } });

// Today's two (just now and a second before), one three days ago, one twelve days ago (kept, below, not counted this week).
const LIST = listGroups({
  sections: [
    { id: 'new', label: 'New since you looked', threads: [row('news', 'new', { unread: true, unseen: 1, last_at: ago(2), last_agent_at: ago(2) })] },
    { id: 'sent', label: 'Sent', threads: [row('d-steps', 'sent', { done: { at: ago(1 / 60), how: { kind: 'steps', done: 3, total: 3 } } })] },
    {
      id: 'quiet',
      label: 'Quiet',
      threads: [row('d-214', 'quiet', { done: merged(214, 0), ...pulls(214) }), row('d-old', 'quiet', { done: merged(52, 12 * DAY), ...pulls(52) }), row('d-88', 'quiet', { done: merged(88, 3 * DAY), ...pulls(88) }), row('calm', 'quiet')],
    },
  ],
  snoozed: [row('zz', 'quiet', { snoozed: { until: ago(-600), at: ago(60) } })],
});

function render(sections = LIST): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <SidebarProvider>
        <InboxList title="Inbox" path={null} sections={sections} sort={{ epoch: 1, keep: null }} filtered={false} narrow={false} phone={false} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={() => {}} empty={<p data-test-empty="">Nothing here</p>} />
      </SidebarProvider>,
    ),
  );
  return host;
}

const bands = (el: HTMLElement) => [...el.querySelectorAll('.ib-lbody .ib-band')].map((node) => node.closest('[data-section-id]')!.getAttribute('data-section-id'));
const band = (el: HTMLElement, id: string) => el.querySelector<HTMLButtonElement>(`[data-section-id="${id}"] > .ib-band`)!;
const rowsIn = (el: HTMLElement, id: string) => [...el.querySelectorAll(`[data-section-id="${id}"] [data-thread-id]`)].map((node) => node.getAttribute('data-thread-id'));

describe.skipIf(!hasDom)('Smart groups', () => {
  test('a folded Done band under Snoozed, counted today and this week', () => {
    const el = render();
    expect(bands(el).slice(-2)).toEqual(['snoozed', 'done']);
    expect(band(el, 'done').getAttribute('aria-expanded')).toBe('false');
    expect(band(el, 'done').textContent).toContain('Done 2 today · 3 this week');
    expect(rowsIn(el, 'done')).toEqual([]);
    expect(rowsIn(el, 'quiet')).not.toContain('d-214');
  });

  test('opened, its rows the latest to end first, the older ones below, pull requests as the icon alone', () => {
    const el = render();
    act(() => band(el, 'done').click());
    expect(rowsIn(el, 'done')).toEqual(['d-214', 'd-steps', 'd-88', 'd-old']);
    const end = (id: string) => el.querySelector(`[data-thread-id="${id}"] [data-done-end] .ib-done-w`)?.textContent;
    expect(end('d-steps')).toBe('3 of 3 steps');
    // What ended through its PR shows the mark and nothing else: no number, no "Merged" (the owner, 2026-12-16).
    expect(el.querySelector('[data-thread-id="d-214"] [data-pr-mark]')).not.toBeNull();
    const seen = el.querySelector('[data-section-id="done"]')!.cloneNode(true) as HTMLElement;
    for (const hidden of seen.querySelectorAll('.ib-sr')) hidden.remove();
    expect(seen.textContent).not.toMatch(/Merged|Closed|#\d/);
    // A row that is not done keeps its place and its plain mark.
    expect(rowsIn(el, 'new')).toEqual(['news']);
  });
});

describe.skipIf(!hasDom)('Simple list', () => {
  test('done rows leave the run for one folded Done line under Snoozed, counted for this week', () => {
    stored.set(LIST_VIEW_COOKIE, 'list');
    const el = render();
    expect(rowsIn(el, 'list')).toEqual(['news', 'calm']);
    expect(bands(el)).toEqual(['snoozed', 'done']);
    expect(band(el, 'done').getAttribute('aria-expanded')).toBe('false');
    expect(band(el, 'done').textContent).toContain('Done 3 this week');
    act(() => band(el, 'done').click());
    expect(rowsIn(el, 'done')).toEqual(['d-214', 'd-steps', 'd-88', 'd-old']);
  });

  test('a list whose every row ended says it is clear above the folded Done line', () => {
    stored.set(LIST_VIEW_COOKIE, 'list');
    const el = render(listGroups({ sections: [{ id: 'quiet', label: 'Quiet', threads: [row('d-214', 'quiet', { done: merged(214, 0), ...pulls(214) })] }] }));
    expect(el.querySelector('[data-test-empty]')).not.toBeNull();
  });
});

describe.skipIf(!hasDom)('Agents view', () => {
  test('a scope whose threads all ended draws them under their agent, with no empty-list words above', () => {
    stored.set(LIST_VIEW_COOKIE, 'agents');
    const el = render(listGroups({ sections: [{ id: 'quiet', label: 'Quiet', threads: [row('d-214', 'quiet', { done: merged(214, 0), ...pulls(214) })] }] }));
    expect(el.querySelector('[data-agent="ses_1"] [data-agent-threads]')?.getAttribute('data-agent-threads')).toBe('1');
    expect(el.querySelector('[data-test-empty]')).toBeNull();
  });
});

describe.skipIf(!hasDom)('the return mark', () => {
  const backRow = (id: string, extra: Partial<InboxListRow>) =>
    row(id, 'new', { unread: true, unseen: 1, last_at: ago(1), last_agent_at: ago(1), done: { ...merged(214, 60), back: true, back_at: ago(1) }, ...pulls(214), ...extra });
  const mark = (el: HTMLElement, id: string) => el.querySelector(`[data-thread-id="${id}"] [data-done-back-mark]`);

  test('shows on the message that brought the thread back while unread; not once the agent wrote again, nor once read', () => {
    const later = new Date(NOW - 60_000 + 21 * DAY * 60_000).toISOString();
    const el = render(
      listGroups({
        sections: [
          {
            id: 'new',
            label: 'New since you looked',
            threads: [backRow('fresh', {}), backRow('weeks', { unseen: 1, last_at: later, last_agent_at: later })],
          },
          { id: 'quiet', label: 'Quiet', threads: [backRow('read', { section: 'quiet', unread: false, unseen: 0 })] },
        ],
      }),
    );
    act(() => band(el, 'quiet').click());
    expect(mark(el, 'fresh')).not.toBeNull();
    expect(mark(el, 'weeks')).toBeNull();
    expect(el.querySelector('[data-thread-id="read"]')).not.toBeNull();
    expect(mark(el, 'read')).toBeNull();
  });
});
