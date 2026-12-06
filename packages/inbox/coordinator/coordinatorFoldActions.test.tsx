/**
 * A coordinator's folded row in the real InboxList (useListFold.tsx, CoordinatorFoldRow.tsx), around what the list
 * does with it: actions, the open thread, Show, the coordinators' own events.
 *
 * What this catches: rows vanishing or appearing under the pointer when a coordinator takes on or lets go of a thread
 * (and the whole list drawn again on each coordinators event) while the list itself holds still; the folded row not
 * carrying the open look over the open thread, or J K saying the open thread is not in the list; the list's ⋮ Mark all
 * as read leaving out an unread thread inside a folded row; a band's Archive all, Re-ask all or box taking another
 * group's threads drawn under an unfolded row in it; Show bringing a thread into a folded row and nothing to see; the
 * row not in the wrapper every row has on a computer, or Compact rows' row a line taller; the Grid pass over the whole
 * list run once per folded row instead of once per list read.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no fetch.
 */
import { drawsDuring } from '../../../tests/helpers/react-draws';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InboxListRow, InboxListSection, InboxTidyPlan } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ListModel } from '../api';
import type { BulkWrites } from '../bulkWrites';
import type { TidyController } from '../components/Tidy';
import type { ListNotice } from '../components/HeldNoticeLine';

const hasDom = typeof document !== 'undefined';
const { createRoot } = (hasDom ? await import('react-dom/client') : {}) as typeof import('react-dom/client');
const { InboxList } = (hasDom ? await import('../components/InboxList') : {}) as typeof import('../components/InboxList');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { listStep } = (hasDom ? await import('../threadStep') : {}) as typeof import('../threadStep');
const { putList } = await import('../data/queries/list');
const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('./coordinatorStore');
const { foldFactsPasses } = await import('./foldFacts');
const { resetAgentFoldsForTests } = await import('../agentsView/folds');
const { resetListGroupsForTests } = await import('../listGroups');
const { resetListViewForTests } = await import('../listView');
const { ROWS_COOKIE, resetListLookForTests } = await import('../listLook');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const stored = new Map<string, string>();
let root: Root | null = null;
let host: HTMLElement | null = null;
let client: QueryClient;

beforeEach(() => {
  stored.clear();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  resetListViewForTests();
  resetListLookForTests();
  resetAgentFoldsForTests();
  resetCoordinatorsForTest();
  client = new QueryClient();
  calls.length = 0;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetCoordinatorsForTest();
  resetAgentFoldsForTests();
  resetListGroupsForTests();
  resetListLookForTests();
  resetListViewForTests();
  resetStorageBackend();
  document.body.innerHTML = '';
});

const AGO = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ASKS = { open: 1, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 };

function row(id: string, minutes: number, section: InboxListRow['section'], over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_h',
    subject: `Thread ${id}`,
    author: { kind: 'agent', host: 'claude-code', session: `ses_${id}`, name: null },
    created_at: AGO(minutes),
    last_at: AGO(minutes),
    last_agent_at: AGO(minutes),
    last_author: 'agent',
    message_count: 1,
    resolved_at: null,
    questions: section === 'waiting' ? ASKS : { ...ASKS, open: 0 },
    waiting_on_person: section === 'waiting',
    project: { id: 'prj_h', name: 'harbor' },
    thread_name: id,
    section,
    unread: section !== 'quiet',
    answered_not_sent: false,
    waiting_since: null,
    unseen: section === 'new' ? 1 : 0,
    sent: null,
    guide: false,
    priority: null,
    ...over,
  } as InboxListRow;
}

// Waiting on you: a thread of its own, then one the coordinator holds (it waits on an answer: drawn on its own too).
// New: one of its own, one held (unread, and an agent's question open in it). Quiet: one held, one of its own.
const BASE: Record<'stopped' | 'waiting' | 'new' | 'quiet', InboxListRow[]> = {
  stopped: [row('s-own', 1, 'stopped')],
  waiting: [row('w-own', 3, 'waiting'), row('w-held', 4, 'waiting')],
  new: [row('n-own', 5, 'new'), row('n-held', 6, 'new', { questions: ASKS })],
  quiet: [row('q-held', 30, 'quiet'), row('q-own', 40, 'quiet')],
};
function list(extra: Partial<Record<keyof typeof BASE, InboxListRow[]>> = {}): InboxListSection[] {
  const labels = { stopped: 'Stopped on you', waiting: 'Waiting on you', new: 'New since you looked', quiet: 'Quiet' } as const;
  return (Object.keys(BASE) as (keyof typeof BASE)[]).map((id) => ({ id, label: labels[id], threads: [...BASE[id], ...(extra[id] ?? [])] }));
}

function coordinator(id: string, name: string, threads: readonly string[]): InboxCoordinator {
  return { id, thread_id: `${id}-chat`, name, managed: threads.map((thread_id) => ({ thread_id, how: 'started', from_message_id: null, added_at: AGO(500) })), created_at: AGO(600) } as InboxCoordinator;
}
const HARBOR = coordinator('coo_harbor', 'Harbor release', ['w-held', 'n-held', 'q-held']);

const calls: { via: string; ids: string[] }[] = [];
const record = (via: string) => async (rows: readonly InboxListRow[]) => (calls.push({ via, ids: rows.map((r) => r.thread_id) }), true);
const bulk = {
  archive: async () => {},
  snooze: async () => {},
  markRead: record('picks'),
  markAllRead: record('all'),
  archiveAll: record('archive'),
  reaskAll: record('reask'),
  markUnread: async () => {},
  star: async () => {},
  priority: async () => {},
  hidePulls: async () => {},
} as unknown as BulkWrites;
const tidy: TidyController = { surface: 'list', scope: null, plan: { serverSession: 's', count: 0, agents: [], run: null } as unknown as InboxTidyPlan as TidyController['plan'], run: null, start: async () => null, refresh: () => {} };

interface Draw {
  sections?: InboxListSection[];
  selected?: string | null;
  narrow?: boolean;
  notice?: ListNotice | null;
  onShowNew?: () => void;
}
function draw({ sections = list(), selected = null, narrow = true, notice = null, onShowNew = () => {} }: Draw = {}): void {
  if (!host) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  putList(client, { sections } as unknown as ListModel);
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <SidebarProvider>
          <div className="pn-inbox">
            <InboxList title="Inbox" path={null} scope={null} sections={sections} sort={{ epoch: 1, keep: null }} filtered={false} narrow={narrow} phone={false} selectedThreadId={selected} notice={notice} onShowNew={onShowNew} onOpen={() => {}} onRowAction={() => {}} bulk={bulk} pinned={new Set()} tidy={tidy} />
          </div>
        </SidebarProvider>
      </QueryClientProvider>,
    );
  });
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const foldRow = (id = 'coo_harbor') => host!.querySelector<HTMLButtonElement>(`[data-co-fold="${id}"]`);
const has = (id: string) => host!.querySelector(`.ib-lbody [data-thread-id="${id}"]`) !== null;
const body = () => host!.querySelector<HTMLElement>('.ib-lbody')!;
const band = (id: string) => host!.querySelector<HTMLButtonElement>(`[data-section-id="${id}"] button.ib-band`)!;
async function bandAction(id: string, action: 'read' | 'archive' | 'reask') {
  act(() => void band(id).querySelector('.ib-n')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 20 })));
  await settle();
  const item = document.querySelector<HTMLElement>(`[data-band-menu] [data-band-action="${action}"]`);
  if (!item) return false;
  act(() => item.click());
  await settle();
  return true;
}

describe.skipIf(!hasDom)('a coordinator’s folded row and what the list does around it', () => {
  test('a coordinator taking on or letting go of a thread moves no row and does not draw the list again, until the list’s own rows change', async () => {
    setCoordinatorsForTest(true, [HARBOR]);
    draw();
    expect(has('n-held')).toBe(false);
    expect(has('n-own')).toBe(true);
    // It takes on New's own thread and lets go of its held one: nothing moves under the pointer, nothing is drawn.
    const draws = await drawsDuring(() => act(() => setCoordinatorsForTest(true, [coordinator('coo_harbor', 'Harbor release', ['w-held', 'n-own', 'q-held'])])));
    expect(draws.get('InboxList') ?? 0).toBe(0);
    expect(has('n-own')).toBe(true);
    expect(has('n-held')).toBe(false);
    // The list's rows change (a Show, a refresh): the coordinators are taken as they are now.
    draw({ sections: list() });
    expect(has('n-own')).toBe(false);
    expect(has('n-held')).toBe(true);
  });

  test('the open thread inside a folded row: the row carries the open look, and J K step to the row’s neighbours', () => {
    setCoordinatorsForTest(true, [HARBOR]);
    draw({ selected: 'n-held' });
    const fold = foldRow()!;
    expect(fold.classList.contains('ib-sel')).toBe(true);
    expect(fold.getAttribute('aria-current')).toBe('true');
    // Waiting on you draws its own thread, then the coordinator's row, then the thread waiting on an answer.
    expect(listStep(body(), 'n-held', -1)).toEqual({ to: 'w-own' });
    expect(listStep(body(), 'n-held', 1)).toEqual({ to: 'w-held' });
    // Nothing unfolded, no choice kept.
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect([...stored.values()].some((value) => value.includes('coo_harbor'))).toBe(false);
    // The thread that waits on an answer is drawn on its own: its row has the open look, not the coordinator's.
    draw({ selected: 'w-held' });
    expect(foldRow()!.classList.contains('ib-sel')).toBe(false);
    expect(foldRow()!.hasAttribute('aria-current')).toBe(false);
  });

  test('the list’s ⋮ Mark all as read takes the unread threads inside a folded row too', async () => {
    setCoordinatorsForTest(true, [HARBOR]);
    draw();
    act(() => host!.querySelector<HTMLButtonElement>('[data-tidy-menu]')!.click());
    await settle();
    act(() => document.querySelector<HTMLElement>('[data-tidy-menu-popup] [data-list-mark-all-read]')!.click());
    await settle();
    expect(calls.length).toBe(1);
    expect(calls[0]!.via).toBe('all');
    expect(calls[0]!.ids).toContain('n-held');
  });

  test('unfolded in a band: the band’s Archive all, Re-ask all and box take only that band’s own threads', async () => {
    setCoordinatorsForTest(true, [HARBOR]);
    draw();
    act(() => foldRow()!.click());
    // Under the row in Waiting on you: New's and Quiet's held threads too.
    expect(has('n-held')).toBe(true);
    expect(host!.querySelector('[data-section-id="waiting"] [data-thread-id="n-held"]')).not.toBeNull();
    expect(await bandAction('waiting', 'archive')).toBe(true);
    expect(calls.at(-1)).toEqual({ via: 'archive', ids: ['w-own', 'w-held'] });
    // Re-ask all on Waiting on you: its own two threads with a question open, never New's held one drawn under the row.
    expect(await bandAction('waiting', 'reask')).toBe(true);
    expect(calls.at(-1)).toEqual({ via: 'reask', ids: ['w-own', 'w-held'] });
    // The band's box, while picking: its own threads.
    act(() => void host!.querySelector('[data-thread-id="s-own"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })));
    act(() => host!.querySelector<HTMLElement>('[data-section-id="waiting"] [data-pick-box=""]')!.click());
    const picked = [...host!.querySelectorAll('.ib-lbody [data-thread-id][aria-pressed="true"]')].map((el) => el.getAttribute('data-thread-id')).sort();
    expect(picked).toEqual(['s-own', 'w-held', 'w-own']);
  });

  test('Show bringing a thread into a folded row unfolds that row for this view, keeping no choice', () => {
    setCoordinatorsForTest(true, [coordinator('coo_harbor', 'Harbor release', ['w-held', 'n-held', 'q-held', 'n-came'])]);
    const later = list({ new: [row('n-came', 0, 'new')] });
    let pressed = 0;
    draw({ notice: { count: 1 }, onShowNew: () => void (pressed += 1) });
    expect(foldRow()!.getAttribute('aria-expanded')).toBe('false');
    act(() => host!.querySelector<HTMLButtonElement>('[data-inbox-notice]')!.click());
    expect(pressed).toBe(1);
    // The window reads the held rows in (App's Show).
    draw({ sections: later });
    expect(foldRow()!.getAttribute('aria-expanded')).toBe('true');
    expect(has('n-came')).toBe(true);
    expect([...stored.values()].some((value) => value.includes('coo_harbor'))).toBe(false);
    // For this view only: a press folds it again, and a new load starts folded.
    act(() => foldRow()!.click());
    expect(has('n-came')).toBe(false);
    expect([...stored.values()].some((value) => value.includes('coo_harbor'))).toBe(false);
    act(() => root!.unmount());
    host!.remove();
    host = null;
    draw({ sections: later });
    expect(foldRow()!.getAttribute('aria-expanded')).toBe('false');
  });

  test('a computer draws the row in the wrapper every row has; Compact rows put its name on line 1, as a thread’s', () => {
    setCoordinatorsForTest(true, [HARBOR]);
    draw({ narrow: false });
    const wrap = foldRow()!.parentElement!;
    expect(wrap.classList.contains('ib-rw')).toBe(true);
    expect(wrap.parentElement!.classList.contains('ib-group')).toBe(true);
    expect(wrap.getAttribute('data-run-id')).toBe('co:coo_harbor');
    act(() => root!.unmount());
    host!.remove();
    host = null;
    stored.set(ROWS_COOKIE, 'compact');
    resetListLookForTests();
    draw();
    const fold = foldRow()!;
    expect(fold.parentElement!.classList.contains('ib-rw')).toBe(true);
    expect(fold.querySelector('.ib-l2')).toBeNull();
    expect(fold.querySelector('.ib-l1 .ib-title')?.textContent).toBe('Harbor release');
    // A thread's compact row: the same lines.
    const thread = host!.querySelector('.ib-lbody [data-thread-id="w-own"]')!;
    expect(thread.querySelector('.ib-l2')).toBeNull();
  });

  test('unfolded, its threads (and only they) are set in a little; folded, nothing is', () => {
    setCoordinatorsForTest(true, [HARBOR]);
    draw({ narrow: false });
    expect(host!.querySelector('style[data-co-indent]')).toBeNull();
    act(() => foldRow()!.click());
    const css = host!.querySelector('style[data-co-indent]')!.textContent!;
    // Every rule's rows, as the list draws them: the coordinator's three threads, each in its own row's shape.
    const matched = new Set<string>();
    for (const rule of css.split('\n')) for (const el of host!.querySelectorAll(rule.slice(0, rule.indexOf('{')))) matched.add(el.closest('[data-row]')?.getAttribute('data-row') ?? el.getAttribute('data-thread-id')!);
    expect([...matched].sort()).toEqual(['n-held', 'q-held', 'w-held']);
    expect(css).toContain('padding-left');
    expect(css).not.toMatch(/border|outline|box-shadow|background/);
    act(() => foldRow()!.click());
    expect(host!.querySelector('style[data-co-indent]')).toBeNull();
  });

  test('two folded rows read the list as Grid does once per list read, not once each', () => {
    setCoordinatorsForTest(true, [coordinator('coo_a', 'Harbor release', ['n-held']), coordinator('coo_b', 'Docs pass', ['s-own'])]);
    const before = foldFactsPasses();
    draw();
    expect(foldRow('coo_a')).not.toBeNull();
    expect(foldRow('coo_b')).not.toBeNull();
    expect(foldFactsPasses() - before).toBe(1);
    // A list read with a change (one with none keeps the model as it was: listSame.ts): one pass more, for both rows.
    draw({ sections: list({ new: [row('n-came', 0, 'new')] }) });
    expect(foldFactsPasses() - before).toBe(2);
  });
});
