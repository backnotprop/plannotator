/**
 * A Review item counts as seen once its result was on screen for a second (useLookSeen.ts). What this catches: a page
 * shown without a frame that loads (here its words; in a browser, one too large to show) staying "new" forever, and a
 * page that could not be read counted as seen.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. happy-dom has no layout, so a stand-in
 * observer says the result is in view. The real browser proof is in tests/e2e/inbox-coordinator-linked.spec.ts.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { InboxFileSource } from '../fileSource';

const hasDom = typeof document !== 'undefined';
const realObserver = globalThis.IntersectionObserver;
let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  if (!hasDom) return;
  jest.useFakeTimers();
  globalThis.IntersectionObserver = class {
    constructor(private tell: IntersectionObserverCallback) {}
    observe() { this.tell([{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  globalThis.IntersectionObserver = realObserver;
  jest.useRealTimers();
});

/** Shows one page for a while; how often it was counted as seen. */
async function look(view: () => Promise<unknown>) {
  const { ReviewItem } = await import('./ReviewItem');
  const { InboxFileSourceProvider, INBOX_FILE_SOURCE } = await import('../fileSource');
  const file = { id: 'att_page', message_id: 'msg_page', name: 'notes.html', kind: 'html' } as unknown as InboxAttachmentState;
  const source = { ...INBOX_FILE_SOURCE, view } as unknown as InboxFileSource;
  let seen = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<InboxFileSourceProvider source={source}>
    <ReviewItem item={{ id: 'msg_page', title: 'Notes', status: '', words: '', summary: '', start: 0, waiting: false, ships: false, pictures: [{ label: 'Notes', file }] }}
      draft={{ words: '', marks: [] }} change={() => {}} thread={() => {}} send={() => {}} pending={false} onSeen={() => { seen += 1; }} />
  </InboxFileSourceProvider>));
  await act(async () => { jest.advanceTimersByTime(900); });
  const early = seen;
  await act(async () => { jest.advanceTimersByTime(60_000); });
  return { early, seen };
}

test.skipIf(!hasDom)('a page with no frame to load counts as seen once, after a second on screen', async () => {
  expect(await look(async () => ({ text: 'Notes', html: null }))).toEqual({ early: 0, seen: 1 });
});

test.skipIf(!hasDom)('a page that could not be read stays new', async () => {
  expect(await look(async () => { throw new Error('offline'); })).toEqual({ early: 0, seen: 0 });
});
