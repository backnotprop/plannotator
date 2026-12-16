/**
 * The List view in the list (approval "inbox-list-view", 2026-11-05): its ⋮ menu choice, what List draws, "N new ·
 * Show" in its place above the rows in both views, and an archived row the list is given drawn faded, left out of its
 * count (Archive itself takes its row out of the list at once, the owner, 2026-11-29).
 *
 * What this catches: a menu choice a screen reader does not hear as one of three with its state; List hiding a thread
 * the grouped view shows (folded Quiet, Sent) or drawing section bands; a choice forgotten on the next load; the tour
 * following this browser's choice; List losing "N new · Show" or moving it; an archived row the list draws that reads
 * as live (not faded, counted in its group) or an Archive all that never shows the project's empty state.
 * Rows not moving in a real browser (their tops measured before and after news), keyboard steps through List and the
 * phone are proved against the compiled binary by tests/e2e/inbox-list-view.spec.ts.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { TidyController } from './components/Tidy';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { LIST_VIEW_COOKIE, resetListViewForTests } = await import('./listView');
import type { ListSort } from './listView';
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
  resetStorageBackend();
  resetListViewForTests();
  if (!hasDom) return;
  unmount();
  document.body.innerHTML = '';
});

function unmount() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

const TIDY: TidyController = { surface: 'list', scope: null, plan: null, run: null, start: async () => null, refresh: () => {} };
const T = (minute: number) => `2026-11-05T10:${String(minute).padStart(2, '0')}:00Z`;

function row(id: string, last_at: string, section: InboxListRow['section'], extra: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project: { id: 'prj_a', name: 'billing-svc' },
    subject: `Thread ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Claude Code' },
    last_at,
    last_agent_at: last_at,
    last_author: 'agent',
    section,
    unread: section !== 'quiet' && section !== 'sent',
    unseen: 0,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [] },
    sent: null,
    resolved_at: null,
    ...extra,
  } as unknown as InboxListRow;
}

function sections(byGroup: Partial<Record<InboxListGroupId, InboxListRow[]>>): InboxListSection[] {
  const ids: InboxListGroupId[] = ['stopped', 'holding', 'waiting', 'new', 'sent', 'quiet', 'snoozed'];
  return ids.map((id) => ({ id, label: id === 'quiet' ? 'Quiet' : id === 'snoozed' ? 'Snoozed' : id, threads: byGroup[id] ?? [] })) as InboxListSection[];
}

const LIST = sections({
  waiting: [row('wait', T(9), 'waiting', { questions: { open: 1, picked: 0, stopped: false, holds_up: [] } } as unknown as Partial<InboxListRow>)],
  new: [row('new2', T(8), 'new'), row('new1', T(3), 'new')],
  sent: [row('sent', T(7), 'sent', { last_author: 'person' })],
  quiet: [row('q2', T(6), 'quiet'), row('q1', T(2), 'quiet')],
  snoozed: [row('zz', T(5), 'new', { snoozed: { until: '2026-11-06T09:00:00Z', at: T(4) } } as unknown as Partial<InboxListRow>)],
});

type RenderOptions = { covered?: boolean; notice?: { count: number; project?: string | null } | null; rememberLook?: boolean; onShowNew?: () => void; sections?: InboxListSection[]; empty?: ReactNode; sort?: ListSort };

function tree(options: RenderOptions) {
  return (
    <SidebarProvider>
      <InboxList
        title="Inbox"
        path={null}
        sections={options.sections ?? LIST}
        empty={options.empty}
        sort={options.sort ?? { epoch: 1, keep: null }}
        filtered={false}
        covered={options.covered}
        narrow={false}
        phone={false}
        selectedThreadId={null}
        notice={options.notice ?? null}
        onShowNew={options.onShowNew ?? (() => {})}
        onOpen={() => {}}
        tidy={TIDY}
        rememberLook={options.rememberLook}
      />
    </SidebarProvider>
  );
}

function render(options: RenderOptions = {}): HTMLElement {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(tree(options)));
  return host;
}

const renderSections = (sections: InboxListSection[], empty?: ReactNode) => render({ sections, empty });

async function openMenu(el: HTMLElement): Promise<HTMLElement> {
  act(() => el.querySelector<HTMLButtonElement>('[data-tidy-menu]')!.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return document.querySelector<HTMLElement>('[data-tidy-menu-popup]')!;
}

async function pick(popup: HTMLElement, value: 'grouped' | 'list') {
  await act(async () => {
    popup.querySelector<HTMLElement>(`[data-list-view="${value}"]`)!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const rowIds = (el: HTMLElement) => [...el.querySelectorAll('.ib-lbody [data-thread-id]')].map((node) => node.getAttribute('data-thread-id'));
const bands = (el: HTMLElement) => [...el.querySelectorAll('.ib-lbody .ib-band')].map((node) => node.closest('[data-section-id]')!.getAttribute('data-section-id'));

describe.skipIf(!hasDom)('the ⋮ menu choice', () => {
  test('three choices a screen reader hears with their state, Simple list chosen in an untouched browser', async () => {
    const popup = await openMenu(render());
    const radios = [...popup.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    // Smart groups carries the Experimental mark (2026-12-16), inside its own item so a screen reader hears it with it.
    expect(radios.map((radio) => radio.textContent)).toEqual(['Smart groupsExperimental', 'Simple list', 'Agents']);
    expect(radios.map((radio) => radio.querySelector('[data-list-view-experimental]') !== null)).toEqual([true, false, false]);
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    // Under its own label, before the rows' options, as the menu's other groups are.
    const group = radios[0]!.closest('[role="group"]')!;
    expect(document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent).toBe('View');
    expect(popup.textContent!.indexOf('View')).toBeLessThan(popup.textContent!.indexOf('Rows'));
  });

  test('List draws one run of rows, newest first, no bands but the Snoozed one; every thread the groups show is in it', async () => {
    stored.set(LIST_VIEW_COOKIE, 'grouped');
    const el = render();
    // Grouped: Quiet starts folded; open it to count every thread the groups show.
    const grouped = new Set(LIST.filter((s) => s.id !== 'snoozed').flatMap((s) => s.threads.map((r) => r.thread_id)));
    const popup = await openMenu(el);
    await pick(popup, 'list');
    expect(rowIds(el)).toEqual(['wait', 'new2', 'sent', 'q2', 'new1', 'q1']);
    expect(new Set(rowIds(el))).toEqual(grouped);
    expect(bands(el)).toEqual(['snoozed']);
    // The snoozed thread keeps the grouped view's rule: folded in its band.
    expect(el.querySelector('[data-thread-id="zz"]')).toBeNull();
    expect([...popup.querySelectorAll('[role="menuitemradio"]')].map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    // The menu stays open, as a tick leaves it.
    expect(document.querySelector('[data-tidy-menu-popup]')).not.toBeNull();
  });

  test('the choice is remembered: a new load draws List; Grouped again is remembered over the default', async () => {
    stored.set(LIST_VIEW_COOKIE, 'grouped');
    let el = render();
    await pick(await openMenu(el), 'list');
    expect(stored.get(LIST_VIEW_COOKIE)).toBe('list');
    unmount();
    resetListViewForTests();
    el = render();
    expect(bands(el)).toEqual(['snoozed']);
    await pick(await openMenu(el), 'grouped');
    expect(stored.get(LIST_VIEW_COOKIE)).toBe('grouped');
    expect(bands(el)).toEqual(['waiting', 'new', 'sent', 'quiet', 'snoozed']);
    unmount();
    resetListViewForTests();
    expect(bands(render())).toEqual(['waiting', 'new', 'sent', 'quiet', 'snoozed']);
  });

  test('the tour draws the groups whatever this browser chose, and offers no choice', () => {
    stored.set(LIST_VIEW_COOKIE, 'list');
    const el = render({ rememberLook: false });
    expect(bands(el)).toContain('quiet');
  });
});

test.skipIf(!hasDom)('the Agents list suspends its marks behind a thread and Back resumes the same marks', async () => {
  const { agentMarkActivity } = await import('./agents/motion');
  stored.set(LIST_VIEW_COOKIE, 'agents');
  const el = render();
  const mark = el.querySelector<HTMLElement>('.ib-agh .am')!;
  expect(agentMarkActivity(mark)?.off).toBe(false);
  act(() => root!.render(tree({ covered: true })));
  expect(agentMarkActivity(mark)?.off).toBe(true);
  act(() => root!.render(tree({ covered: false })));
  expect(el.querySelector('.ib-agh .am')).toBe(mark);
  expect(agentMarkActivity(mark)?.off).toBe(false);
});

describe.skipIf(!hasDom)('Recent activity draws List whatever the view (listFilterRecent.ts)', () => {
  // When the person acted: Ada Novak's thread in Quiet a minute ago, Charlie Dunn's waiting since last week, Bob Tully's since yesterday.
  const ACTED: Record<string, string> = { q2: '2026-11-05T10:59:00Z', wait: '2026-10-29T10:00:00Z', new2: '2026-11-04T10:00:00Z' };
  const ON = sections({
    waiting: [row('wait', T(9), 'waiting', { questions: { open: 1, picked: 0, stopped: false, holds_up: [] } } as unknown as Partial<InboxListRow>)],
    new: [row('new2', T(8), 'new')],
    quiet: [row('q2', T(6), 'quiet')],
  });
  const by = (r: InboxListRow) => ACTED[r.thread_id] ?? '';

  for (const view of ['grouped', 'list', 'agents'] as const) {
    test(`one list, newest act first, no bands (${view}); off, the view comes back as it was`, () => {
      stored.set(LIST_VIEW_COOKIE, view);
      const el = render({ sections: ON, sort: { epoch: 1, keep: null, by } });
      expect(rowIds(el)).toEqual(['q2', 'new2', 'wait']);
      expect(bands(el)).toEqual([]);
      expect(el.querySelector('[data-agent-head]')).toBeNull();
      // The ⋮ menu's choice is untouched.
      expect(stored.get(LIST_VIEW_COOKIE)).toBe(view);
      act(() => root!.render(tree({ sections: ON, sort: { epoch: 1, keep: null } })));
      if (view === 'grouped') expect(bands(el)).toEqual(['waiting', 'new', 'quiet']);
      if (view === 'list') expect(rowIds(el)).toEqual(['wait', 'new2', 'q2']);
      if (view === 'agents') expect(el.querySelector('[data-agent-head]')).not.toBeNull();
    });
  }
});

describe.skipIf(!hasDom)('"N new · Show" in List', () => {
  for (const view of ['grouped', 'list'] as const) {
    test(`today's line above the rows, in the list's body (${view})`, () => {
      stored.set(LIST_VIEW_COOKIE, view);
      const shown: number[] = [];
      const el = render({ notice: { count: 2, project: 'docs-site' }, onShowNew: () => shown.push(1) });
      const notice = el.querySelector<HTMLButtonElement>('.ib-lbody [data-inbox-notice]')!;
      expect(notice.classList.contains('ib-notice')).toBe(true);
      expect(el.querySelector('.ib-lhead [data-inbox-notice]')).toBeNull();
      // Before every row: the rows come after it in the body.
      const firstRow = el.querySelector('.ib-lbody [data-thread-id]')!;
      expect(notice.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(notice.textContent).toBe('2 new in docs-siteShow');
      act(() => notice.click());
      expect(shown).toEqual([1]);
    });
  }
});

describe.skipIf(!hasDom)("Simple list's strip of agents stopped on you (stoppedTop.ts)", () => {
  const q = (open: number, extra: Record<string, unknown> = {}) => ({ questions: { open, picked: 0, stopped: false, holds_up: [], ...extra } }) as unknown as Partial<InboxListRow>;
  const STOPS = sections({
    stopped: [row('stop', T(20), 'stopped', { ...q(1, { stopped: true }), waiting_since: T(4) } as Partial<InboxListRow>)],
    holding: [row('holds', T(22), 'holding', { ...q(1, { holds_up: ['SDK'] }), waiting_since: T(21) } as Partial<InboxListRow>)],
    waiting: [row('act', T(15), 'waiting', { ...q(1, { actions: 1 }), waiting_since: T(1) } as Partial<InboxListRow>)],
    new: [row('new2', T(8), 'new')],
    quiet: [row('q2', T(6), 'quiet')],
  });
  const strip = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-stopped-top]');

  test('an untouched browser: the stopped agents on top, longest wait first, under their band; every other row once, newest first', () => {
    const el = render({ sections: STOPS });
    expect([...strip(el)!.querySelectorAll('[data-thread-id]')].map((n) => n.getAttribute('data-thread-id'))).toEqual(['act', 'stop']);
    expect(strip(el)!.querySelector('.ib-band')!.textContent).toBe('Stopped on you 2');
    // The question from an agent that kept working (Holds up) stays in the newest-first order; no row shows twice.
    expect(rowIds(el)).toEqual(['act', 'stop', 'holds', 'new2', 'q2']);
    // The strip is the list's first thing after "N new · Show"'s place: the first row drawn is its oldest wait.
    expect(el.querySelector('.ib-lbody [data-thread-id]')!.getAttribute('data-thread-id')).toBe('act');
  });

  test('none stopped: no strip at all; Smart groups draws its own groups and no strip', () => {
    const calm = STOPS.map((s) => (s.id === 'stopped' || s.id === 'waiting' ? { ...s, threads: [] } : s));
    const el = render({ sections: calm });
    expect(strip(el)).toBeNull();
    expect(rowIds(el)).toEqual(['holds', 'new2', 'q2']);
    unmount();
    stored.set(LIST_VIEW_COOKIE, 'grouped');
    resetListViewForTests();
    expect(strip(render({ sections: STOPS }))).toBeNull();
  });

  test('the person answers in place: no row leaves the strip or moves until the list is sorted whole', () => {
    const el = render({ sections: STOPS, sort: { epoch: 3, keep: null } });
    const before = rowIds(el);
    const answered = STOPS.map((s) => ({ ...s, threads: s.threads.map((r) => (r.thread_id === 'stop' ? { ...r, ...q(0), section: 'sent' as const, waiting_since: null, last_at: T(7) } : r)) }));
    act(() => root!.render(tree({ sections: answered, sort: { epoch: 3, keep: null } })));
    expect(rowIds(el)).toEqual(before);
    act(() => root!.render(tree({ sections: answered, sort: { epoch: 4, keep: null } })));
    expect(rowIds(el)).toEqual(['act', 'holds', 'new2', 'stop', 'q2']);
    expect([...strip(el)!.querySelectorAll('[data-thread-id]')].map((n) => n.getAttribute('data-thread-id'))).toEqual(['act']);
  });
});

describe.skipIf(!hasDom)('an archived row the list is given (Archive itself takes its row away at once)', () => {
  const archived = (row: InboxListRow): InboxListRow => ({ ...row, resolved_at: T(10), section: 'quiet', unread: false });

  test('faded (data-archived), left out of its group count; the others are not', () => {
    const [wait] = LIST.find((s) => s.id === 'waiting')!.threads;
    const sections = LIST.map((s) => (s.id === 'new' ? { ...s, threads: s.threads.map((r) => (r.thread_id === 'new2' ? archived(r) : r)) } : s));
    stored.set(LIST_VIEW_COOKIE, 'grouped');
    const el = renderSections(sections);
    expect(el.querySelector('[data-row="new2"]')?.hasAttribute('data-archived')).toBe(true);
    expect(el.querySelector(`[data-row="${wait!.thread_id}"]`)?.hasAttribute('data-archived')).toBe(false);
    expect(el.querySelector('[data-section-id="new"] .ib-n')?.textContent).toBe('1');
    expect(el.querySelector('[data-section-id="waiting"] .ib-n')?.textContent).toBe('1');
  });

  test('a list whose rows are all archived shows its empty state above them (Archive all)', () => {
    const all = LIST.map((s) => (s.id === 'snoozed' ? s : { ...s, threads: s.threads.map(archived) }));
    const el = renderSections(all, <p data-empty-state="">Everything is archived.</p>);
    expect(el.querySelector('[data-empty-state]')).not.toBeNull();
    // One live row left: no empty state.
    unmount();
    const one = all.map((s) => (s.id === 'new' ? { ...s, threads: [LIST.find((x) => x.id === 'new')!.threads[0]!, ...s.threads.slice(1)] } : s));
    expect(renderSections(one, <p data-empty-state="">Everything is archived.</p>).querySelector('[data-empty-state]')).toBeNull();
  });
});
