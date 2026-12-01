/**
 * Multiple Inboxes: Reviews and the Board are the Inbox shown's, as the list is. When the window shows another Inbox
 * (the person switches, or the feature goes off), they are read again for it, and a read still on its way for the
 * Inbox left never lands.
 *
 * The failures this catches: after a switch, Reviews' rows (and the sidebar's count) and the Board's cards stay the
 * last Inbox's until the next focus, tick or card line; or a slow read asked for the last Inbox lands after the
 * switch and puts its rows back. Off from the start, nothing reads more than before the feature.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useCallback } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_FIRST_ID } from '@plannotator/core/inbox-inboxes';
import type { InboxPullsAnswer } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const current = (hasDom ? await import('./current') : {}) as typeof import('./current');
const { useInboxWindow } = (hasDom ? await import('./useInboxWindow') : {}) as typeof import('./useInboxWindow');
const { usePulls } = (hasDom ? await import('../pulls/usePulls') : {}) as typeof import('../pulls/usePulls');
const api = (hasDom ? await import('../api') : {}) as typeof import('../api');

const HOME = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
const PULLS: InboxPullsAnswer = { fetched_at: '2026-12-01T09:00:00.000Z', hosts: [], pulls: [], links: {}, projects: {}, cards: {} };

let roots: Root[] = [];
let savedFetch: typeof fetch;
/** Every read, by its URL; a Reviews read is answered when the test says (`answerReviews`). */
let reads: URL[] = [];
let heldReviews: { url: URL; answer: () => void }[] = [];
let pulls: ReturnType<typeof usePulls> | null = null;

/** One Reviews row per Inbox: the row of the Inbox the read asked for (none named: every Inbox's). */
const rowsFor = (url: URL) => {
  const inbox = url.searchParams.get('inbox') ?? 'all';
  return { fetched_at: PULLS.fetched_at, hosts: [], projects: {}, rows: [{ id: `row-${inbox}`, thread_id: `thr-${inbox}`, pull_keys: [], stacks: [] }] };
};

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  reads = [];
  heldReviews = [];
  pulls = null;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://inbox.test');
    reads.push(url);
    if (url.pathname === '/api/inbox/reviews') {
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        heldReviews.push({ url, answer: () => resolve(Response.json(rowsFor(url))) });
      });
    }
    if (url.pathname === '/api/inbox/pulls') return Promise.resolve(Response.json({ serverSession: 's', ...PULLS }));
    if (url.pathname === '/api/inbox/cards') return Promise.resolve(Response.json({ cards: [], threads: {}, initiatives: [], initiative_threads: {}, seen_seq: null, cursor: 1 }));
    return Promise.resolve(Response.json({ ok: true }));
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  for (const root of roots) act(() => root.unmount());
  roots = [];
  document.body.innerHTML = '';
  globalThis.fetch = savedFetch;
  current.setInboxesOn(false);
  api.resetListReads();
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
    });
  }
}

/** App's two sides of it: the Reviews page open (its rows and count), and the window's hook with the Board's read. */
function Window({ on }: { on: boolean }) {
  pulls = usePulls(true, true);
  const refreshList = useCallback(() => undefined, []);
  const refreshCards = useCallback(() => api.inboxApi.cards(), []);
  useInboxWindow(refreshList, null, on, refreshCards);
  return null;
}

function mount(on: boolean) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(<Window on={on} />));
}

const reviewReads = () => heldReviews.map((held) => held.url.searchParams.get('inbox') ?? 'all');
/** The Inbox each Board read sent for, from the request itself (none named: every Inbox's). */
const boardReadFor = () => reads.filter((url) => url.pathname === '/api/inbox/cards').map((url) => url.searchParams.get('inbox') ?? 'all');
const rowIds = () => (pulls?.reviews?.rows ?? []).map((row) => row.id);

test.skipIf(!hasDom)('a switch reads Reviews and the Board for the Inbox now shown; a Reviews read on its way for the last one never lands', async () => {
  mount(true);
  await settle();
  // The first Inbox's Reviews read is on its way (held) when the person switches.
  expect(reviewReads()).toContain(INBOX_FIRST_ID);
  const boardBefore = boardReadFor().length;
  act(() => current.switchInbox(HOME));
  await settle();
  // Reviews asked for Home's rows, and the Board read Home's cards.
  expect(reviewReads().at(-1)).toBe(HOME);
  expect(boardReadFor().slice(boardBefore)).toEqual([HOME]);
  // Home's answer lands; the first Inbox's, answered late, does not replace it.
  for (const held of heldReviews.filter((one) => one.url.searchParams.get('inbox') === HOME)) held.answer();
  await settle();
  for (const held of heldReviews.filter((one) => one.url.searchParams.get('inbox') === INBOX_FIRST_ID)) held.answer();
  await settle();
  expect(rowIds()).toEqual([`row-${HOME}`]);
});

test.skipIf(!hasDom)('the feature turned off: Reviews and the Board are read again for every Inbox (no Inbox named)', async () => {
  mount(true);
  await settle();
  for (const held of heldReviews) held.answer();
  await settle();
  const reviewsBefore = heldReviews.length;
  const boardBefore = boardReadFor().length;
  act(() => current.setInboxesOn(false));
  await settle();
  expect(reviewReads().slice(reviewsBefore)).toEqual(['all']);
  expect(boardReadFor().slice(boardBefore)).toEqual(['all']);
  for (const held of heldReviews.slice(reviewsBefore)) held.answer();
  await settle();
  expect(rowIds()).toEqual(['row-all']);
});

test.skipIf(!hasDom)('off from the start: Reviews is read once, the Board not at all by the window hook, and no read names an Inbox', async () => {
  mount(false);
  await settle();
  for (const held of heldReviews) held.answer();
  await settle();
  expect(reviewReads()).toEqual(['all']);
  expect(boardReadFor()).toEqual([]);
  expect(reads.some((url) => url.searchParams.has('inbox'))).toBe(false);
});
