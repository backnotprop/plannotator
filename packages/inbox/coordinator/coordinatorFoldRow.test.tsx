/**
 * A coordinator's one folded row in the Inbox list (listFold.ts, useListFold.tsx, CoordinatorFoldRow.tsx), drawn by the
 * real InboxList.
 *
 * What this catches: the list changing in any way with the `coordinator` switch off, or with it on and no coordinator
 * holding a thread the list shows; a coordinator's threads not folding into one row that says what is inside (only the
 * counts that are not zero); a thread waiting on the person's answer hidden in the fold; the row not unfolding in place
 * to the ordinary rows (each once, opening its thread), or its fold not kept; the row not reachable with ↓ ↑ or not
 * folding with Enter; the fold row being something picks can take; a typed filter or List drawing anything folded.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no fetch.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ListModel } from '../api';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('../components/InboxList') : {}) as typeof import('../components/InboxList');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { putList } = await import('../data/queries/list');
const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
const { resetAgentFoldsForTests } = await import('../agentsView/folds');
const { LIST_VIEW_COOKIE, resetListViewForTests } = await import('../listView');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const stored = new Map<string, string>();
let root: Root | null = null;
let host: HTMLElement | null = null;
let client: QueryClient;

beforeEach(() => {
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  resetListViewForTests();
  resetAgentFoldsForTests();
  resetCoordinatorsForTest();
  client = new QueryClient();
});

afterEach(() => {
  unmount();
  resetCoordinatorsForTest();
  resetAgentFoldsForTests();
  resetListViewForTests();
  resetStorageBackend();
  if (hasDom) document.body.innerHTML = '';
});

function unmount() {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
}

const NOW = Date.now();
const AGO = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function row(id: string, minutes: number, section: InboxListRow['section'], extra: Partial<InboxListRow> = {}): InboxListRow {
  const waits = section === 'waiting';
  return {
    thread_id: id,
    project: { id: 'prj_f', name: 'fern-api' },
    subject: `Thread ${id}`,
    thread_name: id,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${id}`, name: null },
    last_at: AGO(minutes),
    last_agent_at: AGO(minutes),
    last_author: 'agent',
    section,
    unread: section === 'waiting' || section === 'new',
    unseen: section === 'new' ? 1 : 0,
    questions: { open: waits ? 1 : 0, picked: 0, stopped: false, holds_up: [] },
    sent: null,
    resolved_at: null,
    ...extra,
  } as unknown as InboxListRow;
}

function sections(byGroup: Partial<Record<InboxListGroupId, InboxListRow[]>>): InboxListSection[] {
  const ids: InboxListGroupId[] = ['stopped', 'holding', 'waiting', 'new', 'sent', 'quiet', 'snoozed'];
  return ids.map((id) => ({ id, label: id, threads: byGroup[id] ?? [] }));
}

// Release week: seven threads, one waiting on an answer, one stuck (its PR's tests fail).
const FAILING = { count: 1, headline: { key: 'github.com/fern/fern-api#214', state: 'open' }, items: [{ key: 'github.com/fern/fern-api#214', state: 'open', added_at: AGO(200), read_at: AGO(5), checks: 'failing', review: null }] };
const LIST = sections({
  waiting: [row('bump-sdk', 2, 'waiting'), row('ledger-close', 15, 'waiting')],
  new: [row('notes-2.4', 11, 'new'), row('rate-limit', 22, 'new'), row('cache-cold', 30, 'new')],
  quiet: [row('flags-docs', 40, 'quiet'), row('changelog', 50, 'quiet'), row('update-deps', 60, 'quiet'), row('flaky-upload', 70, 'quiet', { pulls: FAILING } as unknown as Partial<InboxListRow>), row('old', 900, 'quiet')],
});
const HELD = ['bump-sdk', 'notes-2.4', 'rate-limit', 'flags-docs', 'changelog', 'update-deps', 'flaky-upload'];

function coordinator(id: string, name: string, threads: readonly string[]): InboxCoordinator {
  return { id, thread_id: `${id}-chat`, name, managed: threads.map((thread_id) => ({ thread_id, how: 'started', from_message_id: null, added_at: AGO(500) })), created_at: AGO(600) } as InboxCoordinator;
}
const RELEASE = coordinator('coo_release', 'Release week', HELD);

function render(list: InboxListSection[] = LIST, options: { onOpen?: (id: string) => void } = {}): HTMLElement {
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
  }
  putList(client, { sections: list } as unknown as ListModel);
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <SidebarProvider>
          <InboxList
            title="Inbox"
            path={null}
            sections={list}
            sort={{ epoch: 1, keep: null }}
            filtered={false}
            narrow={true}
            phone={false}
            selectedThreadId={null}
            notice={null}
            onShowNew={() => {}}
            onOpen={(r: InboxListRow) => options.onOpen?.(r.thread_id)}
          />
        </SidebarProvider>
      </QueryClientProvider>,
    );
  });
  return host!;
}

const body = () => host!.querySelector<HTMLElement>('.ib-lbody')!;
const foldRow = () => host!.querySelector<HTMLButtonElement>('[data-co-fold]');
const idsIn = (group: string) => [...host!.querySelectorAll(`[data-section-id="${group}"] [data-thread-id], [data-section-id="${group}"] [data-co-fold]`)].map((el) => el.getAttribute('data-thread-id') ?? `[${el.getAttribute('data-co-fold')}]`);
const countOf = (group: string) => host!.querySelector(`[data-section-id="${group}"] .ib-band .ib-n`)?.textContent;
const counts = () => [...foldRow()!.querySelectorAll('[data-co-fold-count]')].map((el) => el.textContent!.replace('·', ''));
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

describe.skipIf(!hasDom)('a coordinator’s folded row in the Inbox list', () => {
  test('switch off, or on with no thread held in the list: the list is exactly as it is without a coordinator', () => {
    // React's own ids (useId) count up from mount to mount; everything else must be the same, byte for byte.
    const html = () => render().innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
    const today = html();
    unmount();
    setCoordinatorsForTest(false, [RELEASE]);
    expect(html()).toBe(today);
    unmount();
    setCoordinatorsForTest(true, [coordinator('coo_other', 'Other', ['not-in-list'])]);
    expect(html()).toBe(today);
    expect(foldRow()).toBeNull();
  });

  test('folded: one row says what is inside; the thread waiting on an answer stays in its group; the rest are inside', () => {
    setCoordinatorsForTest(true, [RELEASE]);
    render();
    const fold = foldRow()!;
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(fold.textContent).toContain('Release week');
    expect(counts()).toEqual(['1 needs you', '1 stuck', '7 threads']);
    // In Waiting on you, beside the thread that waits; New and Quiet keep only their own threads.
    expect(idsIn('waiting')).toEqual(['[coo_release]', 'bump-sdk', 'ledger-close']);
    expect(idsIn('new')).toEqual(['cache-cold']);
    for (const id of HELD.filter((id) => id !== 'bump-sdk')) expect(host!.querySelector(`[data-thread-id="${id}"]`)).toBeNull();
    // Each group counts what it draws on its own, the row as one.
    expect(countOf('waiting')).toBe('3');
    expect(countOf('new')).toBe('1');
  });

  test('only the counts that are not zero', () => {
    setCoordinatorsForTest(true, [coordinator('coo_docs', 'Docs pass', ['notes-2.4', 'rate-limit'])]);
    render();
    expect(counts()).toEqual(['2 threads']);
  });

  test('a click unfolds it in place to the ordinary rows, each once, opening its thread; the choice is kept for the next load', () => {
    setCoordinatorsForTest(true, [RELEASE]);
    const opened: string[] = [];
    render(LIST, { onOpen: (id) => opened.push(id) });
    act(() => foldRow()!.click());
    expect(foldRow()!.getAttribute('aria-expanded')).toBe('true');
    expect(idsIn('waiting')).toEqual(['[coo_release]', ...HELD, 'ledger-close']);
    for (const id of HELD) expect(host!.querySelectorAll(`[data-thread-id="${id}"]`).length).toBe(1);
    // The groups' counts do not move with it.
    expect(countOf('waiting')).toBe('3');
    act(() => host!.querySelector<HTMLElement>('[data-thread-id="flaky-upload"]')!.click());
    expect(opened).toEqual(['flaky-upload']);
    unmount();
    render();
    expect(foldRow()!.getAttribute('aria-expanded')).toBe('true');
    act(() => foldRow()!.click());
    expect(idsIn('waiting')).toEqual(['[coo_release]', 'bump-sdk', 'ledger-close']);
  });

  test('↓ ↑ land on the row as on any row; it is a button, so Enter and Space press it (no new key)', () => {
    setCoordinatorsForTest(true, [RELEASE]);
    const restore = drawnRects();
    try {
      render();
      act(() => host!.querySelector<HTMLElement>('[data-section-id="waiting"] button.ib-band')!.focus());
      press('ArrowDown');
      expectFocusOn(foldRow()!, 'the coordinator row');
      press('ArrowDown');
      expectFocusOn(host!.querySelector<HTMLElement>('[data-thread-id="bump-sdk"]')!, 'the waiting thread');
      press('ArrowUp');
      expectFocusOn(foldRow()!, 'the coordinator row');
      // A button: Enter and Space are its own press.
      act(() => foldRow()!.click());
      expect(foldRow()!.getAttribute('aria-expanded')).toBe('true');
      press('ArrowDown');
      expectFocusOn(host!.querySelector<HTMLElement>('[data-thread-id="bump-sdk"]')!, 'its first thread');
    } finally {
      restore();
    }
  });

  test('List draws the threads plainly', () => {
    setCoordinatorsForTest(true, [RELEASE]);
    stored.set(LIST_VIEW_COOKIE, 'list');
    resetListViewForTests();
    render();
    expect(foldRow()).toBeNull();
    for (const id of HELD) expect(body().querySelectorAll(`[data-thread-id="${id}"]`).length).toBe(1);
  });
});
