/**
 * Search with several Inboxes. Regressions: a search that leaves the other Inboxes out without a way to them, a result
 * from another one not named or opened under the Inbox it is not in, and anything of it on screen with one Inbox.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxSearchThreadRow } from '@plannotator/core/inbox-search';
import { INBOX_FIRST_ID, type InboxDef } from '../shared/inbox/inbox-set';
import { inboxesNow, showInbox, takeInboxes } from './inboxes/current';

const hasDom = typeof document !== 'undefined';
const { default: SearchPalette } = (hasDom ? await import('./search/SearchPalette') : {}) as typeof import('./search/SearchPalette');

const work: InboxDef = { id: INBOX_FIRST_ID, name: 'Work', colour: 'violet', created_at: '' };
const home: InboxDef = { id: `box_${'0'.repeat(25)}1`, name: 'Home', colour: 'green', created_at: '' };
const project = { id: 'prj_01M4V7JERHR0Y3XQERK1MR604A', name: 'garden' };
const row: InboxSearchThreadRow = { type: 'thread', id: 'msg_1', thread_id: 'msg_1', project, inbox: home.id, section: 'quiet', archived: true, at: '2026-11-20T10:00:00Z', title: 'Tulips', title_marks: [], thread_name: null };

let root: Root;
let host: HTMLElement;
let savedFetch: typeof fetch;
let asked: (string | null)[] = [];
let opened: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  [asked, opened] = [[], []];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const params = new URL(String(input), 'http://127.0.0.1:1').searchParams;
    const q = params.get('q') ?? '';
    asked.push(params.get('inbox'));
    const rows = q && !params.has('inbox') ? [row] : [];
    return Response.json({ serverSession: 's', q, terms: q ? [q] : [], took_ms: 1, indexing: false, threads: 1, totals: q ? { threads: rows.length, messages: 0, files: 0, projects: 0 } : null, groups: q ? { threads: rows } : null, recent: q ? null : [], recent_searches: [] });
  }) as typeof fetch;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root.unmount());
  host.remove();
  globalThis.fetch = savedFetch;
  takeInboxes(undefined);
});

const settle = (ms = 200) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());
async function search(words: string): Promise<void> {
  await act(async () => root.render(<SearchPalette open searchTip={false} phone={false} currentProject={null} projects={[{ ...project, root: '/src/garden' }]} onClose={() => {}} onOpenResult={(hash) => opened.push(hash)} />));
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, words);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

test.skipIf(!hasDom)('no match in the Inbox shown offers every Inbox; a result there names its own, and opening it shows that one', async () => {
  takeInboxes([work, home]);
  showInbox(work.id);
  await search('tulips');
  expect(asked.at(-1)).toBe(work.id);
  expect(host.querySelector('[data-search-none]')!.textContent).toBe('No matches for “tulips”Searched only Work. Search all Inboxes');
  await click('[data-search-none] button');
  await settle(20);
  expect(asked.at(-1)).toBeNull();
  expect(host.querySelector('[data-chip="inbox"]')!.textContent).toBe('All Inboxes');
  expect(host.querySelector('[data-search-scope]')).toBeNull();
  expect(host.querySelector('[data-result-id="msg_1"] .ib-sp-tl')!.textContent).toContain('garden·, Home');
  await click('[data-result-id="msg_1"]');
  expect([opened, inboxesNow()!.current.id]).toEqual([['#thread=msg_1'], home.id]);
});

test.skipIf(!hasDom)('with one Inbox the search names none and offers none', async () => {
  takeInboxes([work]);
  await search('tulips');
  expect(asked.every((inbox) => inbox === null)).toBe(true);
  expect(host.querySelector('[data-chip="inbox"]')).toBeNull();
  expect(host.querySelector('[data-result-id="msg_1"]')!.textContent).not.toContain('Home');
  expect(host.querySelector('[data-search-scope]')).toBeNull();
});
