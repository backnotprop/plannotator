/**
 * "An agent curates" in the list says only what is true (QuietBand.tsx, readerName.ts, BroughtLine.tsx,
 * SuperTopLine.tsx), in their real components over a faked server. What this catches: the waiting line shown for events
 * that only wait for the next batch (it came and went above the rows every minute); a read of the quiet list, a Show
 * more or a Read them now that failed without a word (or with a button gone for good); "Handled quietly · N" counting
 * the rows loaded so far instead of the server's total, or a today's count not said as today's; the reading agent
 * under one name on the top line and another on the brought line; a late Bring to Inbox answer taking the person from a
 * thread they opened meanwhile.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { QuietEntry, QuietPage } from './curateApi';

const hasDom = typeof document !== 'undefined';
const { QuietBand, CuratedLine } = (hasDom ? await import('./QuietBand') : {}) as typeof import('./QuietBand');
const { BroughtLine } = (hasDom ? await import('./BroughtLine') : {}) as typeof import('./BroughtLine');
const { SuperTopLine } = (hasDom ? await import('./SuperTopLine') : {}) as typeof import('./SuperTopLine');
const { openQuietEntry } = (hasDom ? await import('./quietList') : {}) as typeof import('./quietList');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { resetSuperStoreForTests, superCountsFrame } = (hasDom ? await import('./superStore') : {}) as typeof import('./superStore');
const { setCurateServerForTests } = (hasDom ? await import('./curateApi') : {}) as typeof import('./curateApi');
const { setSessionLabels } = (hasDom ? await import('../sessionLabels') : {}) as typeof import('../sessionLabels');
const { readRoute } = (hasDom ? await import('../app/route') : {}) as typeof import('../app/route');
const { hashOf } = (hasDom ? await import('../app/writeRoute') : {}) as typeof import('../app/writeRoute');
const { NO_LIST_FILTER, resetListFilterForTests, writeListFilter } = (hasDom ? await import('../listFilter') : {}) as typeof import('../listFilter');

const ENTRY: QuietEntry = { id: 'q1', source: 'github', title: 'Bump lodash', body: 'A bot bump.', who: 'dependabot', where: null, at: new Date().toISOString(), why: 'A bot bump.', by: { agent: 'claude-code', name: 'Claude Code' } };
const RECORD = { id: 'sch_cur', name: 'Harbor PRs', triggers: [{ kind: 'github' }], reach: 'needs_me', reader: { kind: 'session', host: 'claude-code', session: 's_cc' }, prompt: 'Reviews.' };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let counts: Record<string, unknown> = {};
let quiet: (before: string | null) => Promise<QuietPage> = async () => ({ items: [ENTRY], next: null });
let readNow: () => Promise<unknown> = async () => ({ ok: true });
let bringWait: Promise<void> = Promise.resolve();

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  counts = { today: 0, quiet_today: 0, quiet: 1, waiting: 0 };
  quiet = async () => ({ items: [ENTRY], next: null });
  readNow = async () => ({ ok: true });
  bringWait = Promise.resolve();
  window.location.hash = '';
  resetSuperStoreForTests();
  resetListFilterForTests();
  setSessionLabels({});
  setCurateServerForTests({
    sessions: async () => ({ serverSession: 's', home: '/home/ada', projects: [] }),
    quiet: (_id, before) => quiet(before),
    bring: async () => (await bringWait, { thread_id: 'msg_brought' }),
    readNow: () => readNow(),
  });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).startsWith('/api/inbox/super')) return Response.json({ super: [RECORD], counts: { sch_cur: counts }, modes: ['every', 'needs_me'] });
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
  setSessionLabels({});
  resetListFilterForTests();
  adoptSuperOn(false);
});

const settle = async (ms = 30) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function draw(node = <><CuratedLine /><QuietBand selected={null} /></>) {
  adoptSuperOn(true);
  writeListFilter({ ...NO_LIST_FILTER, supers: ['sch_cur'] });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await settle();
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull();
  await act(async () => el!.click());
  await settle();
};
const fails = async (): Promise<never> => {
  throw new Error('The Inbox could not read it.');
};

test.skipIf(!hasDom)('events waiting only for the next batch show no line; the ones the hourly cap holds say how many wait, and for whom', async () => {
  counts = { ...counts, waiting: 3, capped: 0 };
  await draw();
  expect($('[data-super-curated-state]')).toBeNull();
  act(() => root?.unmount());
  resetSuperStoreForTests();
  counts = { ...counts, waiting: 3, capped: 1 };
  await draw();
  expect($('[data-super-curated-state="waiting"]')?.textContent).toContain('1 event waits for Claude Code');
});

test.skipIf(!hasDom)('a failed Read them now says so, and its button stays to try again', async () => {
  counts = { ...counts, waiting: 2, capped: 2 };
  readNow = fails;
  await draw();
  await click($('[data-super-read-now]'));
  expect($('[data-super-curated-state="waiting"]')?.textContent).toContain("Couldn't start that. Try again.");
  expect($<HTMLButtonElement>('[data-super-read-now]')?.disabled).toBe(false);
  expect(document.body.textContent).not.toContain('could not read it');
});

test.skipIf(!hasDom)('a failed Read them now is forgotten once the held events drain: the cap holding events later says only how many wait', async () => {
  counts = { ...counts, waiting: 2, capped: 2 };
  readNow = fails;
  await draw();
  await click($('[data-super-read-now]'));
  const frame = (capped: number) => act(() => superCountsFrame(JSON.stringify({ counts: { sch_cur: { ...counts, capped } } })));
  frame(0);
  expect($('[data-super-curated-state]')).toBeNull();
  frame(3);
  expect($('[data-super-curated-state="waiting"]')?.textContent).toContain('3 events wait for Claude Code');
  expect(document.body.textContent).not.toContain("Couldn't start that.");
});

test.skipIf(!hasDom)('a first read of the quiet list that fails says so, and Try again reads it', async () => {
  quiet = fails;
  await draw();
  expect($('[data-super-quiet-unread]')?.textContent).toContain(W.quietUnread);
  quiet = async () => ({ items: [ENTRY], next: null });
  await click($('[data-super-quiet-retry]'));
  expect($('[data-super-quiet-unread]')).toBeNull();
  expect($('[data-super-quiet-entry="q1"]')).not.toBeNull();
});

test.skipIf(!hasDom)('a Show more that fails says so, and Show more stays', async () => {
  quiet = async (before) => (before ? fails() : { items: [ENTRY], next: 'page2' });
  await draw();
  await click($('[data-super-quiet-more]'));
  expect($('[data-super-quiet-unread="more"]')?.textContent).toBe("Couldn't load what was handled quietly. Try again.");
  expect($('[data-super-quiet-more]')).not.toBeNull();
});

test.skipIf(!hasDom)('Handled quietly counts the server’s total, not the rows loaded; without one it says today’s count as today’s', async () => {
  counts = { ...counts, quiet: 25, quiet_today: 2 };
  quiet = async () => ({ items: [ENTRY, { ...ENTRY, id: 'q2' }], next: 'page2' });
  await draw();
  expect($('[data-super-quiet] .ib-band')?.textContent?.replace(/\s+/g, ' ')).toContain(`${W.quietBand} 25`);
  act(() => root?.unmount());
  resetSuperStoreForTests();
  counts = { today: 0, quiet_today: 2, waiting: 0 };
  await draw();
  expect($('[data-super-quiet] .ib-band')?.textContent?.replace(/\s+/g, ' ')).toContain(`${W.quietBandToday} 2`);
});

test.skipIf(!hasDom)('the top line and the brought line name the reading session the same way, by the name the Inbox shows for it', async () => {
  setSessionLabels({ s_cc: 'harbor reader' });
  const meta = { super_id: 'sch_cur', source: 'github', key: 'k', reason: 'r', title: 't' };
  const brought = { ...meta, brought: { by: { agent: 'claude-code', name: 'Claude Code' }, why: 'You were asked.', at: '2026-12-09T10:00:00Z' } };
  await draw(<><SuperTopLine meta={meta as never} today={0} /><BroughtLine event={brought as never} /></>);
  expect($('[data-super-top="sch_cur"]')?.textContent).toContain(W.readsEach('harbor reader'));
  expect($('[data-super-brought]')?.textContent).toBe(W.broughtBy('harbor reader'));
});

test.skipIf(!hasDom)('a thread opened while a row’s Bring to Inbox is on its way stays open when the answer comes', async () => {
  let answer = () => {};
  bringWait = new Promise<void>((resolve) => (answer = resolve));
  await draw();
  await click($('.sp-qrow [data-super-bring-entry="q1"]'));
  window.location.hash = hashOf({ ...readRoute(), thread: 'thr_other' });
  await act(async () => answer());
  await settle();
  expect(readRoute().thread).toBe('thr_other');
});
