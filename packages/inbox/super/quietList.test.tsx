/**
 * "An agent curates" in the list and the pane (quietList.ts, QuietBand.tsx, QuietPane.tsx, BroughtLine.tsx), in their
 * real components over a faked server: the super threads' read by a mocked fetch, the agent mode's own calls at their
 * one module (curateApi.ts `setCurateServerForTests`). What this catches: the quiet band drawn for an "Event per
 * thread" super thread or with the switch off; a quiet entry opening as a thread (a Reply, a route) instead of the
 * event; Bring to Inbox not calling the route, not opening the thread it answers, or dropping the entry when it fails;
 * an entry already gone showing the server's words; a late bring answer taking over another open entry; a double press
 * sending two brings; a fresh read dropping the pages Show more read; the brought line missing, or drawn on an event
 * the agent did not bring; the hourly cap's line without its way out. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import type { QuietEntry } from './curateApi';
import { broughtSections, curatedShown } from './quietList';

const hasDom = typeof document !== 'undefined';
const { QuietBand, CuratedLine } = (hasDom ? await import('./QuietBand') : {}) as typeof import('./QuietBand');
const { QuietPane } = (hasDom ? await import('./QuietPane') : {}) as typeof import('./QuietPane');
const { BroughtLine } = (hasDom ? await import('./BroughtLine') : {}) as typeof import('./BroughtLine');
const { openQuietEntry } = (hasDom ? await import('./quietList') : {}) as typeof import('./quietList');
const { InboxApiError } = (hasDom ? await import('../apiError') : {}) as typeof import('../apiError');
const { SuperTopLine } = (hasDom ? await import('./SuperTopLine') : {}) as typeof import('./SuperTopLine');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');
const { parseListGroups } = (hasDom ? await import('../listGroups') : {}) as typeof import('../listGroups');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { curateCountsOf, setCurateServerForTests } = (hasDom ? await import('./curateApi') : {}) as typeof import('./curateApi');
const { NO_LIST_FILTER, resetListFilterForTests, writeListFilter } = (hasDom ? await import('../listFilter') : {}) as typeof import('../listFilter');

const ENTRY: QuietEntry = { id: 'q1', source: 'composio', title: 'How do I change my invoice email?', body: 'Bob Tully asks.', who: 'Bob Tully', where: 'Billing', at: new Date().toISOString(), why: 'A how-to the help page answers.', by: { agent: 'claude-code', name: 'Claude Code' } };
const record = (id: string, reach: 'every' | 'needs_me') => ({ id, name: id === 'sch_cur' ? 'Support tickets' : 'Sentry errors', triggers: [{ kind: 'composio', toolkit: 'zendesk', triggers: ['T'] }], reach, ...(reach === 'needs_me' ? { reader: { kind: 'new' }, agent: 'claude-code', folder: { scratch: true }, prompt: 'Money.' } : {}) });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let entries: QuietEntry[] = [];
let brings: string[] = [];
let readNows: string[] = [];
let bringFails = false;
let bringRefusal: Error | null = null;
let bringWait: Promise<void> | null = null;
// Past the first page (Show more): the entries `before` answers, and the first page's `next` while there are some.
let older: QuietEntry[] = [];
let waiting = 0;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  entries = [ENTRY];
  brings = [];
  readNows = [];
  bringFails = false;
  bringRefusal = null;
  bringWait = null;
  older = [];
  waiting = 0;
  window.location.hash = '';
  resetSuperStoreForTests();
  resetListFilterForTests();
  setCurateServerForTests({
    sessions: async () => ({ serverSession: 's', home: '/home/charlie', projects: [] }),
    quiet: async (_id, before) => (before ? { items: older, next: null } : { items: entries, next: older.length ? 'page2' : null }),
    bring: async (superId, entry) => {
      brings.push(`${superId}/${entry}`);
      if (bringWait) await bringWait;
      if (bringRefusal) throw bringRefusal;
      if (bringFails) throw new Error('The Inbox could not write the thread.');
      entries = entries.filter((e) => e.id !== entry);
      return { thread_id: 'msg_brought' };
    },
    readNow: async (id) => (readNows.push(id), { ok: true }),
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    // sch_bare: an agent-curated one whose reader the window cannot read.
    const bare = { ...record('sch_bare', 'needs_me'), name: 'Bare', reader: undefined, agent: undefined };
    if (String(input).startsWith('/api/inbox/super')) return Response.json({ super: [record('sch_cur', 'needs_me'), record('sch_every', 'every'), bare], counts: { sch_cur: { today: 1, quiet_today: 7, waiting, capped: waiting } }, modes: ['every', 'needs_me'] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  openQuietEntry(null);
  globalThis.fetch = savedFetch;
  setCurateServerForTests(null);
  resetListFilterForTests();
  adoptSuperOn(false);
});

const settle = async (ms = 30) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function draw(supers: string[], on = true) {
  adoptSuperOn(on);
  writeListFilter({ ...NO_LIST_FILTER, supers });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <>
        <CuratedLine />
        <QuietBand selected={null} />
        <QuietPane />
      </>,
    ),
  );
  await settle();
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => el!.click());
  await settle();
};

test.skipIf(!hasDom)('"Brought to you" holds what the agent or the person brought; what landed as it is has its own band; Snoozed kept apart', () => {
  const row = (id: string, brought = true) => ({ thread_id: id, super: { id: 'sch_cur', ...(brought ? {} : { landed: true }) } }) as InboxListSection['threads'][number];
  const sections = [
    { id: 'waiting', label: 'Waiting on you', threads: [row('a')] },
    { id: 'new', label: 'New since you looked', threads: [row('b'), row('c', false)] },
    { id: 'snoozed', label: 'Snoozed', threads: [row('z')] },
  ] as InboxListSection[];
  const bands = broughtSections(sections);
  expect(bands.map((s) => [s.label, s.threads.map((r) => r.thread_id)])).toEqual([
    [W.broughtBand, ['a', 'b']],
    [W.landedBand, ['c']],
    ['Snoozed', ['z']],
  ]);
  // Its own band id: folding it never folds the Inbox's own bands.
  expect(new Set(bands.map((s) => s.id)).size).toBe(bands.length);
  expect(bands.find((s) => s.label === W.landedBand)?.id).toBe('landed');
  expect([...parseListGroups('landed:5,sent:open')]).toEqual([['landed', { open: false, since: 5 }], ['sent', { open: true }]]);
  expect(broughtSections([{ id: 'new', label: 'New', threads: [row('c', false)] }] as InboxListSection[]).map((s) => s.label)).toEqual([W.landedBand]);
  const records = [record('sch_cur', 'needs_me'), record('sch_every', 'every')] as never[];
  expect(curatedShown(['sch_cur'], records)).not.toBeNull();
  expect(curatedShown(['sch_every'], records)).toBeNull();
  expect(curatedShown(['sch_cur', 'sch_every'], records)).toBeNull();
});

test.skipIf(!hasDom)('today’s brought count is what the agent brought; an older server that sends only `today` still shows it', () => {
  const counts = { today: 5, quiet_today: 2, brought_today: 3 } as never;
  expect(curateCountsOf(counts).brought).toBe(3);
  expect(curateCountsOf({ today: 5, quiet_today: 2 } as never).brought).toBe(5);
  expect(curateCountsOf({ today: 5, quiet_today: 2, brought_today: 0 } as never).brought).toBe(0);
});

test.skipIf(!hasDom)('the quiet band lists the entries for an agent-curated super thread only, and nothing with the switch off', async () => {
  await draw(['sch_cur']);
  expect($('[data-super-quiet="sch_cur"] .ib-band')?.textContent).toContain('Handled quietly');
  expect($('[data-super-quiet-entry="q1"]')?.textContent).toContain(ENTRY.why);
  act(() => root?.unmount());
  await draw(['sch_every']);
  expect($('[data-super-quiet]')).toBeNull();
  act(() => root?.unmount());
  await draw(['sch_cur'], false);
  expect($('[data-super-quiet]')).toBeNull();
});

test.skipIf(!hasDom)('a quiet entry opens as the event with one Bring to Inbox and no Reply; bringing it opens the thread it answers', async () => {
  await draw(['sch_cur']);
  await click($('[data-super-quiet-entry="q1"]'));
  const pane = $('[data-super-quiet-pane="q1"]');
  expect(pane?.textContent).toContain('Claude Code left this quiet');
  expect(pane?.textContent).toContain(ENTRY.body);
  expect([...pane!.querySelectorAll('button')].some((b) => /Reply/.test(b.textContent ?? ''))).toBe(false);
  expect(pane!.querySelectorAll('[data-super-bring-entry]').length).toBe(1);
  await click(pane!.querySelector<HTMLElement>('[data-super-bring-entry]'));
  expect(brings).toEqual(['sch_cur/q1']);
  expect(window.location.hash).toContain('msg_brought');
  expect($('[data-super-quiet-pane]')).toBeNull();
  expect($('[data-super-quiet-entry="q1"]')).toBeNull();
});

test.skipIf(!hasDom)('a quiet entry draws its event as a brought thread does: bold as bold, a link as a link, no markdown marks', async () => {
  entries = [{ ...ENTRY, body: '**Sentry** · New issue event [AbortError: The user aborted a request\\.](https://acme.sentry.io/issues/48215/)\n> uploader/upload\\.ts · 3 users' }];
  await draw(['sch_cur']);
  await click($('[data-super-quiet-entry="q1"]'));
  const body = $('[data-super-quiet-body]')!;
  expect(body.querySelector('strong')?.textContent).toBe('Sentry');
  expect(body.querySelector('a')?.getAttribute('href')).toBe('https://acme.sentry.io/issues/48215/');
  expect(body.textContent).toContain('uploader/upload.ts');
  expect(body.textContent).not.toMatch(/\*\*|\\\.|\]\(/);
});

test.skipIf(!hasDom)('while a quiet entry is open the window holds data-sp-qpane (a phone hides the list by it), and drops it on close', async () => {
  await draw(['sch_cur']);
  host!.className = 'pn-inbox';
  expect(host!.hasAttribute('data-sp-qpane')).toBe(false);
  await click($('[data-super-quiet-entry="q1"]'));
  expect(host!.hasAttribute('data-sp-qpane')).toBe(true);
  await click($('[data-super-quiet-close]'));
  expect($('[data-super-quiet-pane]')).toBeNull();
  expect(host!.hasAttribute('data-sp-qpane')).toBe(false);
});

test.skipIf(!hasDom)('a failed bring says so in a plain line and the entry stays', async () => {
  bringFails = true;
  await draw(['sch_cur']);
  await click($('[data-super-quiet-entry="q1"]'));
  await click($('.ib-pfoot [data-super-bring-entry="q1"]'));
  expect(brings).toEqual(['sch_cur/q1']);
  expect($('[data-super-bring-failed]')?.textContent).toContain('could not write');
  expect($('[data-super-quiet-pane="q1"]')).not.toBeNull();
  expect($('[data-super-quiet-entry="q1"]')).not.toBeNull();
  expect(window.location.hash).not.toContain('msg_brought');
});

test.skipIf(!hasDom)('an entry already gone (brought elsewhere or trimmed) closes and leaves the band, with nothing from the server shown', async () => {
  bringRefusal = new InboxApiError(404, 'super_quiet_not_found', 'quiet entry q1 not found in sch_cur');
  await draw(['sch_cur']);
  await click($('[data-super-quiet-entry="q1"]'));
  entries = [];
  await click($('.ib-pfoot [data-super-bring-entry="q1"]'));
  expect(brings).toEqual(['sch_cur/q1']);
  expect($('[data-super-quiet-pane]')).toBeNull();
  expect($('[data-super-quiet-entry="q1"]')).toBeNull();
  expect(document.body.textContent).not.toContain('not found');
  expect(window.location.hash).toBe('');
});

test.skipIf(!hasDom)('another entry opened while a bring is on its way: its pane starts fresh, and the late answer opens nothing', async () => {
  const second: QuietEntry = { ...ENTRY, id: 'q2', title: 'Refund for order 1182', why: 'The billing agent handles refunds.' };
  entries = [ENTRY, second];
  let answer = () => {};
  bringWait = new Promise<void>((resolve) => (answer = resolve));
  await draw(['sch_cur']);
  await click($('[data-super-quiet-entry="q1"]'));
  await click($('.ib-pfoot [data-super-bring-entry="q1"]'));
  expect($<HTMLButtonElement>('.ib-pfoot [data-super-bring-entry="q1"]')!.disabled).toBe(true);
  await click($('[data-super-quiet-entry="q2"]'));
  expect($<HTMLButtonElement>('.ib-pfoot [data-super-bring-entry="q2"]')!.disabled).toBe(false);
  await act(async () => answer());
  await settle();
  expect(window.location.hash).not.toContain('msg_brought');
  expect($('[data-super-quiet-pane="q2"]')).not.toBeNull();
  expect($('[data-super-quiet-entry="q1"]')).toBeNull();
});

test.skipIf(!hasDom)('a double press on a row’s Bring to Inbox sends one bring', async () => {
  let answer = () => {};
  bringWait = new Promise<void>((resolve) => (answer = resolve));
  await draw(['sch_cur']);
  const row = $('.sp-qrow [data-super-bring-entry="q1"]')!;
  await act(async () => {
    row.click();
    row.click();
  });
  await click(row);
  await act(async () => answer());
  await settle();
  expect(brings).toEqual(['sch_cur/q1']);
  expect(window.location.hash).toContain('msg_brought');
});

test.skipIf(!hasDom)('a fresh read of the quiet list keeps the entries Show more already read', async () => {
  const past: QuietEntry = { ...ENTRY, id: 'q_old', title: 'Old question about invoices', at: '2026-12-01T10:00:00Z' };
  older = [past];
  waiting = 2;
  await draw(['sch_cur']);
  await click($('[data-super-quiet-more]'));
  expect($('[data-super-quiet-entry="q_old"]')).not.toBeNull();
  // Read them now asks the band to read its first page again; a new entry has come in.
  entries = [{ ...ENTRY, id: 'q_new', title: 'New question' }, ENTRY];
  await click($('[data-super-read-now]'));
  expect($('[data-super-quiet-entry="q_new"]')).not.toBeNull();
  expect($('[data-super-quiet-entry="q_old"]')).not.toBeNull();
  expect(document.querySelectorAll('[data-super-quiet-entry="q1"]').length).toBe(1);
});

test.skipIf(!hasDom)('over the hourly cap the list says how many wait, and Read them now asks the server', async () => {
  waiting = 4;
  await draw(['sch_cur']);
  expect($('[data-super-curated-state="waiting"]')?.textContent).toContain(W.waiting(4, 'Claude Code'));
  await click($('[data-super-read-now]'));
  expect(readNows).toEqual(['sch_cur']);
});

test.skipIf(!hasDom)('the top line names who reads each event, and says nothing there when the reader cannot be read', async () => {
  adoptSuperOn(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const meta = (id: string) => ({ super_id: id, source: 'composio', key: 'k', reason: 'r', title: 't' }) as never;
  await act(async () =>
    root!.render(
      <>
        <SuperTopLine meta={meta('sch_cur')} today={0} />
        <SuperTopLine meta={meta('sch_bare')} today={0} />
      </>,
    ),
  );
  await settle();
  expect($('[data-super-top="sch_cur"]')?.textContent).toContain(W.readsEach('Claude Code'));
  const bare = $('[data-super-top="sch_bare"] .sp-top-d')?.textContent ?? '';
  expect(bare).not.toContain(W.readsEach(''));
  expect(bare).not.toContain(W.everyEvent);
});

test.skipIf(!hasDom)('the brought line names who brought an event without repeating its reason, and never shows on one that came as it is', async () => {
  adoptSuperOn(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const event = { super_id: 'sch_cur', source: 'zendesk', key: 'k', reason: 'r', title: 't' } as never;
  await act(async () =>
    root!.render(
      <>
        <BroughtLine event={{ ...(event as object), brought: { by: { agent: 'claude-code', name: 'Claude Code' }, why: 'Money is owed.', at: '2026-12-09T10:00:00Z' } } as never} />
        <div data-plain="">
          <BroughtLine event={event} />
        </div>
      </>,
    ),
  );
  const line = $('[data-super-brought]')?.textContent ?? '';
  expect(line).toContain('Claude Code');
  // The server's message body already ends with the reason (inbox-super-curated-body.ts): the line never repeats it.
  expect(line).not.toContain('Money is owed.');
  expect($('[data-plain] [data-super-brought]')).toBeNull();
});
