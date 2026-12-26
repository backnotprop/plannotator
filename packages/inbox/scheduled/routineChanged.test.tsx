/**
 * A routine a paired cloud agent made or changed, in the window (changed.ts): the list's notice, the table row's mark,
 * and the editor's "what changed" with Turn on. What regresses: no notice, or one per edit, or one that stays after the
 * person looked or turned it on; a row whose Turn on or Run takes the agent's text without showing it; a change shown
 * without what it was; a turn-on that does not name the change it showed; a plain routine's Turn on and Run made longer.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { scheduledRow } from './testRows';

const hasDom = typeof document !== 'undefined';
const { ScheduledPage, RoutineChangedLine } = (hasDom ? await import('./ScheduledPage') : {}) as typeof import('./ScheduledPage');
const { ScheduledTable } = (hasDom ? await import('./ScheduledTable') : {}) as typeof import('./ScheduledTable');
const { resetScheduledForTests } = (hasDom ? await import('./store') : {}) as typeof import('./store');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');

const realFetch = globalThis.fetch;
let root: Root | null = null;
afterEach(() => {
  globalThis.fetch = realFetch;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  window.location.hash = '';
});

const AT = '2026-11-30T14:05:00.000Z';
const NEWER = '2026-11-30T14:09:00.000Z';
const BEFORE = {
  name: 'Nightly build',
  prompt: 'Build harbor.\nPost the result in the thread.',
  schedule: { cron: '0 2 * * *', tz: 'UTC' },
  schedule_words: 'Every day at 2:00 AM',
  if_missed: 'run_once' as const,
  folder: { project_id: 'prj_harbor' },
  folder_shown: '~/code/harbor',
  agent: 'claude-code',
  attachments: [],
};
/** Night shift changed the prompt's last line and the schedule; the person has not looked yet. */
const changed = (change: Partial<InboxScheduledRow> = {}) =>
  scheduledRow('sch_nightly', {
    name: 'Nightly build',
    state: 'off',
    enabled: false,
    approved_at: null,
    next_run: null,
    prompt: 'Build harbor.\nPost the summary in the thread.',
    schedule: { cron: '0 3 * * *', tz: 'UTC' },
    schedule_words: 'Every day at 3:00 AM',
    folder: { project_id: 'prj_harbor' },
    folder_shown: '~/code/harbor',
    cloud_change: { by: 'Night shift', at: AT, before: BEFORE },
    ...change,
  });
const made = () => scheduledRow('sch_docs', { name: 'Docs sweep', state: 'off', enabled: false, approved_at: null, next_run: null, cloud_change: { by: 'Night shift', at: '2026-11-30T13:00:00.000Z', made: true } });
const plainOff = () => scheduledRow('sch_ledger', { name: 'Ledger check', state: 'off', enabled: false, next_run: null });

type Call = { method: string; path: string; body: Record<string, unknown> | null };

/** The routes over rows kept here: `seen` marks the change looked at; `on` refuses a change older than the row's. */
function inbox(start: InboxScheduledRow[]) {
  const rows = new Map(start.map((row) => [row.id, row]));
  const calls: Call[] = [];
  let tick = 0;
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const put = (id: string, change: Partial<InboxScheduledRow>) => {
    const row = { ...rows.get(id)!, ...change, updated_at: new Date(Date.parse('2026-11-30T15:00:00.000Z') + ++tick).toISOString() };
    rows.set(id, row);
    return json({ scheduled: row });
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('?machines=1', '');
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, path, body });
    if (path === '/api/inbox/scheduled' && method === 'GET') return json({ scheduled: [...rows.values()], launch_on: true });
    if (path === '/api/inbox/scheduled/preview') return json({ ok: true, schedule_words: 'Every day at 3:00 AM', tz_short: 'UTC', next_run: '2026-12-01T03:00:00.000Z' });
    const [, id, action] = /^\/api\/inbox\/scheduled\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
    const row = id ? rows.get(id) : undefined;
    if (!row) return json({ code: 'not_found', error: 'No route.' }, 404);
    if (method === 'GET') return json({ scheduled: row, runs: [] });
    if (action === 'seen') return put(id!, row.cloud_change?.at === body?.at ? { cloud_change: { ...row.cloud_change!, seen_at: '2026-11-30T15:00:00.000Z' } } : {});
    if (action === 'on') {
      if (row.cloud_change && body?.changed_at !== undefined && body.changed_at !== row.cloud_change.at) return json({ code: 'routine_changed', error: 'Night shift changed Nightly build again. Look at what changed, then turn it on.' }, 409);
      return put(id!, { state: 'on', enabled: true, cloud_change: undefined });
    }
    return json({ code: 'not_found', error: 'No route.' }, 404);
  }) as typeof fetch;
  return { calls, rows };
}

async function settle() {
  for (let i = 0; i < 8; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);

function mount() {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  return host;
}

/** The list's notice and the Routines page side by side, as the window draws them on one store. */
function page(openId: string | null, rows: InboxScheduledRow[]) {
  resetScheduledForTests(rows, true);
  const host = mount();
  const opened: (string | null)[] = [];
  const draw = (id: string | null) =>
    act(() =>
      root!.render(
        <SidebarProvider>
          <RoutineChangedLine place={{ scope: 'inbox', away: false }} />
          <ScheduledPage openId={id} switch="on" rows={[]} phone={false} stacked={false} onOpen={(next) => opened.push(next)} onOpenThread={() => {}} onSettings={() => {}} />
        </SidebarProvider>,
      ),
    );
  draw(openId);
  return { host, opened, draw };
}

const notice = (host: Element) => [...host.querySelectorAll('[data-routine-changed]')].map((p) => p.textContent);

test.skipIf(!hasDom)('the notice: one line per routine waiting, newest first, whatever its thread; not one the person looked at or a plain one; it opens the change', async () => {
  resetScheduledForTests([plainOff(), made(), changed(), changed({ id: 'sch_seen', name: 'Fern API sweep', cloud_change: { by: 'Night shift', at: AT, before: BEFORE, seen_at: NEWER } })], true);
  const host = mount();
  act(() => root!.render(<RoutineChangedLine place={{ scope: 'inbox', away: false }} />));
  expect(notice(host)).toEqual(["Night shift changed Nightly build, so it's off until you turn it on. See what changed", "Night shift made Docs sweep. It's off until you turn it on. See the routine"]);
  await click(host.querySelector('[data-routine-changed-open="sch_nightly"]'));
  expect(window.location.hash).toBe('#routine=sch_nightly');
});

test.skipIf(!hasDom)('a routine changed while the list is on screen moves no row: its line waits until the list is away', () => {
  resetScheduledForTests([plainOff()], true);
  const host = mount();
  const draw = (away: boolean) => act(() => root!.render(<RoutineChangedLine place={{ scope: 'inbox', away }} />));
  draw(false);
  act(() => resetScheduledForTests([changed()], true));
  draw(false);
  expect(notice(host)).toEqual([]);
  draw(true);
  draw(false);
  expect(notice(host)).toHaveLength(1);
});

test.skipIf(!hasDom)('past three routines the notice says how many more, and leads to Routines', () => {
  const rows = [1, 2, 3, 4, 5].map((n) => changed({ id: `sch_${n}`, name: `Routine ${n}`, cloud_change: { by: 'Night shift', at: `2026-11-30T14:0${n}:00.000Z`, before: BEFORE } }));
  resetScheduledForTests(rows, true);
  const host = mount();
  act(() => root!.render(<RoutineChangedLine place={{ scope: 'inbox', away: false }} />));
  expect(notice(host).map((line) => line!.split(' changed ')[1]!.split(',')[0])).toEqual(['Routine 5', 'Routine 4', 'Routine 3']);
  expect(host.querySelector('[data-routine-changed-line]')!.textContent).toContain('And 2 more in Routines.');
});

test.skipIf(!hasDom)("the table: a changed row says who, and its Turn on and Run open the change; a plain routine's Turn on and Run are as before", async () => {
  const host = mount();
  const did: string[] = [];
  const acts = { open: (row: InboxScheduledRow) => did.push(`open ${row.id}`), run: (row: InboxScheduledRow) => did.push(`run ${row.id}`), stop: () => {}, turn: (row: InboxScheduledRow, on: boolean) => did.push(`turn ${row.id} ${on}`), remove: () => {} };
  for (const short of [false, true]) {
    act(() => root!.render(<ScheduledTable rows={[changed(), made(), plainOff()]} acts={acts} short={short} selected={null} />));
    const marks = [...host.querySelectorAll('[data-routine-changed-by]')].map((el) => el.textContent);
    expect([short, marks]).toEqual([short, ['Changed by Night shift', 'Made by Night shift']]);
  }
  // A narrow row may wrap the mark: its whole words, with the routine's computer, stay in the row's tooltip.
  act(() => root!.render(<ScheduledTable rows={[changed()]} acts={{ ...acts, computer: () => 'Studio' }} short selected={null} />));
  const mark = host.querySelector('[data-routine-changed-by]')!;
  expect([mark.textContent, mark.getAttribute('title')]).toEqual(['Changed by Night shift · Studio', 'Changed by Night shift · Studio']);
  act(() => root!.render(<ScheduledTable rows={[changed(), plainOff()]} acts={acts} short={false} selected={null} />));
  await click(host.querySelector('[data-scheduled-row="sch_nightly"] [data-scheduled-run]'));
  await click(host.querySelector('[data-scheduled-row="sch_nightly"] [data-scheduled-menu]'));
  expect(document.querySelector('[data-scheduled-turn]')).toBeNull();
  expect(document.querySelector('[data-scheduled-see-change]')?.textContent).toBe('See what changed');
  await click(document.querySelector('[data-scheduled-see-change]'));
  await click(host.querySelector('[data-scheduled-row="sch_ledger"] [data-scheduled-run]'));
  await click(host.querySelector('[data-scheduled-row="sch_ledger"] [data-scheduled-menu]'));
  await click(document.querySelector('[data-scheduled-turn="on"]'));
  expect(did).toEqual(['open sch_nightly', 'open sch_nightly', 'run sch_ledger', 'turn sch_ledger true']);
});

test.skipIf(!hasDom)('from the table to the change: what it was beside what it is, the look ends the notice, and Turn on names the change shown and clears it', async () => {
  const server = inbox([changed(), plainOff()]);
  const { host, opened, draw } = page(null, [...server.rows.values()]);
  await settle();
  expect(notice(host).length).toBe(1);
  await click(host.querySelector('[data-scheduled-row="sch_nightly"] [data-scheduled-run]'));
  expect(opened).toEqual(['sch_nightly']);
  draw('sch_nightly');
  await settle();
  const view = host.querySelector('[data-routine-changed-view]')!;
  expect(view.querySelector('.st-changed-head')!.textContent).toStartWith("Night shift changed this routine. It's off until you turn it on.");
  expect(view.querySelector('[data-routine-changed-field="Schedule"]')!.textContent).toBe('Every day at 3:00 AMwas Every day at 2:00 AM');
  const lines = [...view.querySelectorAll('[data-routine-changed-prompt] [data-op]')].map((el) => [el.getAttribute('data-op'), el.lastElementChild?.textContent ?? el.textContent]);
  expect(lines).toEqual([
    ['same', 'Build harbor.'],
    ['del', 'Post the result in the thread.'],
    ['add', 'Post the summary in the thread.'],
  ]);
  // Shown: the Inbox is told the person looked at this change, and the notice goes.
  expect(posts(server.calls, '/api/inbox/scheduled/sch_nightly/seen').map((c) => c.body)).toEqual([{ at: AT }]);
  expect(notice(host)).toEqual([]);
  await click(host.querySelector('[data-scheduled-turn-on]'));
  await settle();
  expect(posts(server.calls, '/api/inbox/scheduled/sch_nightly/on').map((c) => c.body)).toEqual([{ changed_at: AT }]);
  expect([host.querySelector('[data-routine-changed-view]'), host.querySelector('[data-scheduled-editor] [role="switch"]')?.getAttribute('aria-checked')]).toEqual([null, 'true']);
});

test.skipIf(!hasDom)('from the notice: changed again after it was shown, Turn on is refused and says so; a routine no cloud agent touched turns on with nothing more', async () => {
  const server = inbox([changed(), plainOff()]);
  const { host, draw } = page(null, [...server.rows.values()]);
  await settle();
  await click(host.querySelector('[data-routine-changed-open="sch_nightly"]'));
  expect(window.location.hash).toBe('#routine=sch_nightly');
  draw('sch_nightly');
  await settle();
  // The agent edits again while the person reads.
  server.rows.set('sch_nightly', { ...server.rows.get('sch_nightly')!, cloud_change: { by: 'Night shift', at: NEWER, before: BEFORE } });
  await click(host.querySelector('[data-scheduled-turn-on]'));
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Night shift changed Nightly build again. Look at what changed, then turn it on.');
  expect(host.querySelector('[data-scheduled-editor] [role="switch"]')?.getAttribute('aria-checked')).toBe('false');
  draw('sch_ledger');
  await settle();
  await click(host.querySelector('[data-scheduled-turn-on]'));
  await settle();
  expect(posts(server.calls, '/api/inbox/scheduled/sch_ledger/on').map((c) => c.body)).toEqual([{}]);
  expect(host.querySelector('[data-routine-changed-view]')).toBeNull();
});
