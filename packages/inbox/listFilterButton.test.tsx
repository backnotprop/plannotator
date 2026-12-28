/**
 * The list's filter in the list (components/ListFilter.tsx, listFilter.ts): the header's funnel and its badge, the
 * menu's picks, Clear filters, and "No threads match" in the body.
 *
 * What this catches: anything but the funnel in the header (a token, a chip, a line), at rest or with picks; the funnel
 * not taking the accent colour or the count with picks, or keeping them after a clear; a pick that does not narrow the
 * rows, or a group whose band stays drawn with no rows left; Clear filters (the menu's or the empty state's) that
 * leaves a pick, the cookie, or focus nowhere; the empty words drawn in the header; a project's page that offers the
 * Project group or counts its picks; a reload that forgets the picks; a menu that puts Project anywhere but last (the
 * sidebar already narrows by project), or a Pull request group that does not narrow by the row's PR; a Not seen row
 * that is not first or does not narrow by the row's bold; a Routine group offered while Routines are off (or with no
 * routine's thread in the list), a remembered Routine pick that filters or counts while they are off, or Routine
 * threads and Other threads that do not narrow by the routine's thread.
 *
 * The harness wires the list as App.tsx does (filter the sections, hand the list the rows before the filter).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { InboxList } = (hasDom ? await import('./components/InboxList') : {}) as typeof import('./components/InboxList');
const { ListFilterEmpty, clearedFrom } = (hasDom ? await import('./components/ListFilter') : {}) as typeof import('./components/ListFilter');
const { SidebarProvider } = (hasDom ? await import('./shell/sidebar') : {}) as typeof import('./shell/sidebar');
const { LIST_FILTER_COOKIE, appliedFilter, filterListSections, pickCount, resetListFilterForTests, useListFilter } = await import('./listFilter');
const { routineHold, useRoutineThreads } = await import('./listFilterRoutines');
const { resetScheduledForTests } = await import('./scheduled/store');
const { scheduledApi } = await import('./scheduled/client');
const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');

const stored = new Map<string, string>();
let root: Root | null = null;
let host: HTMLElement | null = null;
let sheet: HTMLStyleElement | null = null;

beforeEach(() => {
  setSystemTime(NOW);
  stored.clear();
  setStorageBackend({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v), removeItem: (k) => void stored.delete(k) });
  resetListFilterForTests();
  resetScheduledForTests();
});

afterEach(() => {
  setSystemTime();
  if (hasDom) act(() => root?.unmount());
  list = LIST;
  resetStorageBackend();
  resetListFilterForTests();
  resetScheduledForTests();
  if (!hasDom) return;
  host?.remove();
  sheet?.remove();
  for (const node of document.body.querySelectorAll('[data-base-ui-portal], [role="presentation"]')) node.remove();
  document.body.innerHTML = '';
  root = null;
  host = null;
  sheet = null;
});

/**
 * The page's clock for every test here: an afternoon, local time. The rows are a few hours old and "Today" starts at
 * local midnight, so on the real clock the Today cases failed for the first three hours of every day.
 */
const NOW = new Date(2026, 10, 5, 15, 0, 0);
const recent = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();

function row(id: string, project: string, hoursAgo: number, agent: string, section: InboxListRow['section'], pull?: 'open' | 'merged'): InboxListRow {
  return {
    thread_id: id,
    project: { id: `prj_${project}`, name: project },
    subject: `Thread ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: agent, session: `s_${id}`, name: null },
    last_at: recent(hoursAgo),
    last_agent_at: recent(hoursAgo),
    last_author: 'agent',
    section,
    unread: section !== 'quiet',
    unseen: 0,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [] },
    sent: null,
    resolved_at: null,
    pulls: pull ? { count: 1, headline: { key: `github.com/o/r#${id}`, state: pull } } : undefined,
  } as unknown as InboxListRow;
}

function sections(by: Partial<Record<InboxListGroupId, InboxListRow[]>>): InboxListSection[] {
  const ids: InboxListGroupId[] = ['stopped', 'holding', 'waiting', 'new', 'sent', 'quiet', 'snoozed'];
  return ids.map((id) => ({ id, label: id, threads: by[id] ?? [] })) as InboxListSection[];
}

const LIST = sections({
  waiting: [row('w-billing', 'billing', 1, 'claude-code', 'waiting', 'open'), row('w-web', 'web', 2, 'codex', 'waiting', 'merged')],
  new: [row('n-web', 'web', 3, 'codex', 'new', 'open'), row('n-docs-old', 'docs', 24 * 40, 'claude-code', 'new')],
});

/** One of this computer's routines, running in `thread` (null: not run yet). */
const routine = (thread: string | null) => ({ id: `sch_${thread}`, name: `Routine ${thread}`, thread_id: thread, state: 'off', last_run: null, last_change: null }) as unknown as InboxScheduledRow;

/** The list the harness draws: LIST unless a test swaps it. */
let list = LIST;

/** App.tsx's wiring: the picks from this browser, the sections filtered, the rows before the filter for the menu. */
function Harness({ scoped }: { scoped: boolean }) {
  const [picks, setPicks] = useListFilter();
  const routines = useRoutineThreads();
  const applied = appliedFilter(picks, scoped, false, routines.state !== 'off');
  const held = routineHold(routines, applied);
  const base = scoped ? list.map((s) => ({ ...s, threads: s.threads.filter((r) => r.project.id === 'prj_web') })) : list;
  const shown = held ? base.map((s) => ({ ...s, threads: [] })) : filterListSections(base, applied, Date.now(), undefined, undefined, routines.state === 'ready' ? routines.test : undefined);
  const none = !held && pickCount(applied) > 0 && shown.every((s) => s.threads.length === 0);
  return (
    <InboxList
      title={scoped ? 'web' : 'Inbox'}
      path={null}
      sections={shown}
      sort={{ epoch: 1, keep: null }}
      filtered={scoped}
      narrow={false}
      phone={false}
      selectedThreadId={null}
      notice={null}
      onShowNew={() => {}}
      onOpen={() => {}}
      empty={none ? <ListFilterEmpty onClear={() => setPicks(clearedFrom(picks, scoped))} /> : null}
      listFilter={{ rows: base.flatMap((s) => s.threads), scoped, names: new Map(), filter: picks, onChange: setPicks }}
    />
  );
}

/** The funnel's rules from the window's stylesheet (outside the phone block), with an accent to read back. */
function funnelRules(): string {
  const css = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8');
  const lines = css.split('\n').filter((line) => /^\.pn-inbox \.ib-lflt[\[:, {]/.test(line));
  return `.pn-inbox { --primary: rgb(1, 2, 3); --muted-foreground: rgb(9, 9, 9); --foreground: rgb(0, 0, 0); }\n${lines.join('\n')}`;
}

function render(scoped = false): HTMLElement {
  sheet = document.createElement('style');
  sheet.textContent = funnelRules();
  document.head.append(sheet);
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <SidebarProvider>
        <Harness scoped={scoped} />
      </SidebarProvider>,
    );
  });
  return host;
}

async function settle() {
  for (let i = 0; i < 6; i += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}
/** Base UI opens on the pointer's press, as a person's click does. */
async function press(target: HTMLElement) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    target.click();
  });
  await settle();
}
async function click(target: HTMLElement) {
  await act(async () => target.click());
  await settle();
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const funnel = () => $('.ib-lhead [data-list-filter]')!;
const badge = () => funnel().querySelector('[data-list-filter-count]')?.textContent ?? null;
const rowIds = (el: HTMLElement) => [...el.querySelectorAll('.ib-lbody [data-thread-id]')].map((n) => n.getAttribute('data-thread-id'));
/** The header's words: its title, and the funnel's count when it has one. A token, chip or line would add words. */
const headerWords = (el: HTMLElement) => el.querySelector('.ib-lhead')!.textContent;
/** A new page: unmount, forget what this page read, draw again from the cookie. */
function rerender(scoped = false): HTMLElement {
  act(() => root?.unmount());
  host?.remove();
  sheet?.remove();
  for (const node of document.body.querySelectorAll('[data-base-ui-portal], [role="presentation"]')) node.remove();
  resetListFilterForTests();
  return render(scoped);
}

describe.skipIf(!hasDom)('the funnel', () => {
  test('at rest: the funnel alone, no count, the quiet colour, named "Filter"', () => {
    const el = render();
    expect(el.querySelectorAll('.ib-lhead [data-list-filter]')).toHaveLength(1);
    expect(headerWords(el)).toBe('Inbox');
    expect(badge()).toBeNull();
    expect(funnel().getAttribute('aria-label')).toBe('Filter');
    expect(getComputedStyle(funnel()).color).toBe('rgb(9, 9, 9)');
  });

  test('picks narrow the rows and turn the funnel accent with their count; nothing else joins the header', async () => {
    const el = render();
    await press(funnel());
    await click($('[data-list-filter-project="prj_web"]')!);
    await click($('[data-list-filter-updated="7d"]')!);
    expect(rowIds(el)).toEqual(['w-web', 'n-web']);
    await click($('[data-list-filter-agent="Claude Code"]')!);
    // web and Claude Code: nothing; Codex too widens the agents again.
    await click($('[data-list-filter-agent="Codex"]')!);
    expect(rowIds(el)).toEqual(['w-web', 'n-web']);
    expect(badge()).toBe('4');
    expect(funnel().getAttribute('aria-label')).toBe('Filter, 4 active');
    expect(headerWords(el)).toBe('Inbox4');
    await click($('[data-list-filter-project="prj_web"]')!);
    await click($('[data-list-filter-project="prj_billing"]')!);
    expect(rowIds(el)).toEqual(['w-billing']);
  });

  test('with picks the funnel takes the accent colour and their count, at rest', () => {
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ projects: [], updated: '30d', agents: ['Codex'] }));
    const el = render();
    expect(funnel().hasAttribute('data-popup-open')).toBe(false);
    expect(getComputedStyle(funnel()).color).toBe('rgb(1, 2, 3)');
    expect(badge()).toBe('2');
    expect(headerWords(el)).toBe('Inbox2');
  });

  test('ten picks or more read "9+" on a wide badge of whole pixels (CountBadge)', () => {
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ projects: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], updated: '30d', agents: [] }));
    render();
    expect(badge()).toBe('9+');
    expect(funnel().querySelector('[data-list-filter-count]')!.hasAttribute('data-wide')).toBe(true);
    expect(funnel().getAttribute('aria-label')).toBe('Filter, 10 active');
  });

  test('Clear filters in the menu drops every pick, the count, the colour and the cookie', async () => {
    const el = render();
    await press(funnel());
    await click($('[data-list-filter-project="prj_docs"]')!);
    await click($('[data-list-filter-updated="7d"]')!);
    expect(stored.has(LIST_FILTER_COOKIE)).toBe(true);
    await click($('[data-list-filter-clear]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web', 'n-docs-old']);
    expect(badge()).toBeNull();
    expect(funnel().hasAttribute('data-set')).toBe(false);
    expect(stored.has(LIST_FILTER_COOKIE)).toBe(false);
    // The next page draws the quiet funnel (the open menu holds the hover colour on this one).
    rerender();
    expect(getComputedStyle(funnel()).color).toBe('rgb(9, 9, 9)');
  });

  test('a custom range set: Clear in its panel takes the range off', async () => {
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ projects: [], updated: { from: '2026-11-04', to: '2026-11-05' }, agents: [] }));
    const el = render();
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web']);
    await press(funnel());
    await click($('[data-list-filter-updated="range"]')!);
    await act(async () => void (await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))));
    await settle();
    await click($('[data-list-filter-range-clear]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web', 'n-docs-old']);
    expect(badge()).toBeNull();
    expect($('[data-list-filter-range]')).toBeNull();
  });

  test('nothing matches: "No threads match" in the body, not the header; its Clear filters brings the rows back and focus to the funnel', async () => {
    const el = render();
    await press(funnel());
    await click($('[data-list-filter-project="prj_docs"]')!);
    await click($('[data-list-filter-updated="today"]')!);
    const empty = el.querySelector<HTMLElement>('[data-list-filter-empty]')!;
    expect(empty.closest('.ib-lbody')).not.toBeNull();
    expect(el.querySelector('.ib-lhead [data-list-filter-empty]')).toBeNull();
    expect(rowIds(el)).toEqual([]);
    await act(async () => void $('[data-list-filter-menu]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle();
    await click(el.querySelector<HTMLElement>('[data-list-filter-empty-clear]')!);
    await act(async () => void (await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))));
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web', 'n-docs-old']);
    expect(badge()).toBeNull();
    expectFocusOn(funnel(), 'the filter funnel');
  });

  test('a project\'s page: no Project group, its Project picks neither filter nor count; Clear filters keeps them for Inbox', async () => {
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ projects: ['prj_billing'], updated: 'today', agents: [] }));
    const el = render(true);
    expect(rowIds(el)).toEqual(['w-web', 'n-web']);
    expect(badge()).toBe('1');
    await press(funnel());
    expect($('[data-list-filter-project]')).toBeNull();
    await click($('[data-list-filter-clear]')!);
    expect(JSON.parse(stored.get(LIST_FILTER_COOKIE)!)).toEqual({ projects: ['prj_billing'], updated: null, agents: [], pulls: [], tags: [], routines: [] });
  });

  test('the menu: Not seen, Updated, Agent, Pull request, then Project last; a Pull request pick narrows by the row\'s PR', async () => {
    const el = render();
    await press(funnel());
    const groups = [...document.querySelectorAll('[data-list-filter-menu] [data-list-filter-not-seen], [data-list-filter-menu] [data-list-filter-group], [data-list-filter-menu] [data-list-filter-project]')].map(
      (n) => (n.hasAttribute('data-list-filter-not-seen') ? 'notSeen' : (n.getAttribute('data-list-filter-group') ?? 'projects')),
    );
    expect([...new Set(groups)]).toEqual(['notSeen', 'updated', 'agents', 'pulls', 'projects']);
    expect([...document.querySelectorAll('[data-list-filter-pull]')].map((n) => n.textContent?.replace(/\d+$/, ''))).toEqual(['Open', 'Draft', 'Merged', 'Closed', 'Has a PR', 'No PR']);
    expect($('[data-list-filter-pull="open"] .ib-pmi-n')?.textContent).toBe('2');
    await click($('[data-list-filter-pull="open"]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'n-web']);
    await click($('[data-list-filter-pull="none"]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'n-web', 'n-docs-old']);
    expect(badge()).toBe('2');
  });

  test('Not seen: one row with its count; a view: on, only the bold rows, the menu closed, the funnel accent with no count (the bar shows it); picked again, every row', async () => {
    list = sections({
      waiting: [row('w-billing', 'billing', 1, 'claude-code', 'waiting'), { ...row('w-web', 'web', 2, 'codex', 'waiting'), unread: false }],
      new: [row('n-web', 'web', 3, 'codex', 'new')],
      sent: [{ ...row('s-docs', 'docs', 4, 'claude-code', 'sent'), unread: false }],
    });
    const el = render();
    await press(funnel());
    expect([...document.querySelectorAll('[data-list-filter-not-seen]')].map((n) => n.textContent)).toEqual(['Not seen2']);
    await click($('[data-list-filter-not-seen]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'n-web']);
    expect($('[data-list-filter-menu]')).toBeNull();
    expect(badge()).toBeNull();
    expect(funnel().hasAttribute('data-set')).toBe(true);
    expect($('[data-view-switch-to="notSeen"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(stored.has(LIST_FILTER_COOKIE)).toBe(false);
    // With a real pick beside it, the badge counts that pick alone.
    await press(funnel());
    await click($('[data-list-filter-agent="Codex"]')!);
    expect(badge()).toBe('1');
    await click($('[data-list-filter-agent="Codex"]')!);
    expect($('[data-list-filter-not-seen]')?.getAttribute('aria-checked')).toBe('true');
    await click($('[data-list-filter-not-seen]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web', 's-docs']);
    expect(badge()).toBeNull();
    expect(funnel().hasAttribute('data-set')).toBe(false);
    expect($('[data-view-switch]')).toBeNull();
  });

  test('no thread in the list has a PR: no Pull request group, until a remembered pick of it needs unticking', async () => {
    list = LIST.map((s) => ({ ...s, threads: s.threads.map((r) => ({ ...r, pulls: undefined })) }));
    render();
    await press(funnel());
    expect($('[data-list-filter-group="pulls"]')).toBeNull();
    expect($('[data-list-filter-pull]')).toBeNull();
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ projects: [], updated: null, agents: [], pulls: ['open'] }));
    const el = rerender();
    expect(badge()).toBe('1');
    expect(el.textContent).toContain('No threads match');
    await press(funnel());
    await click($('[data-list-filter-pull="open"]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web', 'n-docs-old']);
    expect(badge()).toBeNull();
  });

  test('Routines on: a Routine group after Agent; Routine threads keeps the routine\'s thread, Other threads hides it, each counted', async () => {
    resetScheduledForTests([routine('n-web')]);
    const el = render();
    await press(funnel());
    const groups = [...document.querySelectorAll('[data-list-filter-menu] [data-list-filter-group]')].map((n) => n.getAttribute('data-list-filter-group'));
    expect(groups).toEqual(['updated', 'agents', 'routines', 'pulls']);
    expect([...document.querySelectorAll('[data-list-filter-routine]')].map((n) => n.textContent)).toEqual(['Routine threads1', 'Other threads3']);
    await click($('[data-list-filter-routine="routine"]')!);
    expect(rowIds(el)).toEqual(['n-web']);
    expect(badge()).toBe('1');
    expect(JSON.parse(stored.get(LIST_FILTER_COOKIE)!).routines).toEqual(['routine']);
    await click($('[data-list-filter-routine="routine"]')!);
    await click($('[data-list-filter-routine="other"]')!);
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-docs-old']);
    // Another group's pick moves the Routine rows' counts.
    await click($('[data-list-filter-agent="Codex"]')!);
    expect([...document.querySelectorAll('[data-list-filter-routine]')].map((n) => n.textContent)).toEqual(['Routine threads1', 'Other threads1']);
    expect(rowIds(el)).toEqual(['w-web']);
  });

  test('Routines off: no Routine group, and a remembered Routine pick neither filters nor counts until they are on', async () => {
    stored.set(LIST_FILTER_COOKIE, JSON.stringify({ routines: ['routine'] }));
    const el = render();
    expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web', 'n-docs-old']);
    expect(badge()).toBeNull();
    await press(funnel());
    expect($('[data-list-filter-group="routines"]')).toBeNull();
    resetScheduledForTests([routine('n-web')]);
    const on = rerender();
    expect(rowIds(on)).toEqual(['n-web']);
    expect(badge()).toBe('1');
  });

  test('Routines on, not read yet, a Routine pick saved: no row drawn (never every row), the badge counts it; read, it applies', async () => {
    const list0 = scheduledApi.list;
    let answer: (value: { scheduled: InboxScheduledRow[]; launch_on: boolean }) => void = () => {};
    scheduledApi.list = () => new Promise((resolve) => (answer = resolve));
    try {
      stored.set(LIST_FILTER_COOKIE, JSON.stringify({ routines: ['other'] }));
      resetScheduledForTests(null, true);
      const el = render();
      await settle();
      expect(rowIds(el)).toEqual([]);
      expect(el.textContent).not.toContain('No threads match');
      expect(badge()).toBe('1');
      await act(async () => answer({ scheduled: [routine('n-web')], launch_on: true }));
      await settle();
      expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-docs-old']);
      expect(badge()).toBe('1');
    } finally {
      scheduledApi.list = list0;
    }
  });

  test('a failed routines read is Routines off: the saved pick steps aside and every row shows', async () => {
    const list0 = scheduledApi.list;
    scheduledApi.list = () => Promise.reject(new Error('Could not read routines'));
    try {
      stored.set(LIST_FILTER_COOKIE, JSON.stringify({ routines: ['routine'] }));
      resetScheduledForTests(null, true);
      const el = render();
      await settle();
      expect(rowIds(el)).toEqual(['w-billing', 'w-web', 'n-web', 'n-docs-old']);
      expect(badge()).toBeNull();
    } finally {
      scheduledApi.list = list0;
    }
  });

  test('Routines on with no routine\'s thread in the list: no Routine group', async () => {
    resetScheduledForTests([routine(null), routine('elsewhere')]);
    render();
    await press(funnel());
    expect($('[data-list-filter-group="routines"]')).toBeNull();
  });

  test('a reload keeps the picks (this browser\'s cookie)', async () => {
    const first = render();
    await press(funnel());
    await click($('[data-list-filter-agent="Codex"]')!);
    expect(rowIds(first)).toEqual(['w-web', 'n-web']);
    const el = rerender();
    expect(rowIds(el)).toEqual(['w-web', 'n-web']);
    expect(badge()).toBe('1');
  });
});
