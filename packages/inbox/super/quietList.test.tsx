/**
 * "An agent curates" in the list and the pane (quietList.ts, QuietBand.tsx, QuietPane.tsx, BroughtLine.tsx), in their
 * real components over a faked server: the super threads' read by a mocked fetch, the agent mode's own calls at their
 * one module (curateApi.ts `setCurateServerForTests`). What this catches: the quiet band drawn for an "Event per
 * thread" super thread or with the switch off; a quiet entry opening as a thread (a Reply, a route) instead of the
 * event; Bring to Inbox not calling the route, not opening the thread it answers, or dropping the entry when it fails;
 * the brought line missing, or drawn on an event the agent did not bring; the hourly cap's line without its way out.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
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
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { setCurateServerForTests } = (hasDom ? await import('./curateApi') : {}) as typeof import('./curateApi');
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
let waiting = 0;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  entries = [ENTRY];
  brings = [];
  readNows = [];
  bringFails = false;
  waiting = 0;
  window.location.hash = '';
  resetSuperStoreForTests();
  resetListFilterForTests();
  setCurateServerForTests({
    sessions: async () => ({ serverSession: 's', home: '/home/charlie', projects: [] }),
    quiet: async () => ({ items: entries, next: null }),
    bring: async (superId, entry) => {
      brings.push(`${superId}/${entry}`);
      if (bringFails) throw new Error('The Inbox could not write the thread.');
      entries = entries.filter((e) => e.id !== entry);
      return { thread_id: 'msg_brought' };
    },
    readNow: async (id) => (readNows.push(id), { ok: true }),
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).startsWith('/api/inbox/super')) return Response.json({ super: [record('sch_cur', 'needs_me'), record('sch_every', 'every')], counts: { sch_cur: { today: 1, quiet_today: 7, waiting } }, modes: ['every', 'needs_me'] });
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
const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => el!.click());
  await settle();
};

test('one band for the brought threads, "Brought to you", the Snoozed band kept apart', () => {
  const row = (id: string) => ({ thread_id: id }) as InboxListSection['threads'][number];
  const sections = [
    { id: 'waiting', label: 'Waiting on you', threads: [row('a')] },
    { id: 'new', label: 'New since you looked', threads: [row('b'), row('c')] },
    { id: 'snoozed', label: 'Snoozed', threads: [row('z')] },
  ] as InboxListSection[];
  const bands = broughtSections(sections);
  expect(bands.map((s) => [s.label, s.threads.map((r) => r.thread_id)])).toEqual([
    ['Brought to you', ['a', 'b', 'c']],
    ['Snoozed', ['z']],
  ]);
  const records = [record('sch_cur', 'needs_me'), record('sch_every', 'every')] as never[];
  expect(curatedShown(['sch_cur'], records)).not.toBeNull();
  expect(curatedShown(['sch_every'], records)).toBeNull();
  expect(curatedShown(['sch_cur', 'sch_every'], records)).toBeNull();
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

test.skipIf(!hasDom)('over the hourly cap the list says how many wait, and Read them now asks the server', async () => {
  waiting = 4;
  await draw(['sch_cur']);
  expect($('[data-super-curated-state="waiting"]')?.textContent).toContain('4');
  await click($('[data-super-read-now]'));
  expect(readNows).toEqual(['sch_cur']);
});

test.skipIf(!hasDom)('the brought line shows under an event the agent brought, and never on one that came as it is', async () => {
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
  expect(line).toContain('Money is owed.');
  expect($('[data-plain] [data-super-brought]')).toBeNull();
});
