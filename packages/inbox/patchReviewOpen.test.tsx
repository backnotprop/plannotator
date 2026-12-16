/**
 * A patch review's Inbox thread (`patch:` key, from `plannotator review --patch-file`) cannot open its review again
 * from the Inbox (the server refuses it), so the thread offers no "Open the review of …" button; a branch review's does.
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadMeta } = (hasDom ? await import('./parts/ThreadMeta') : {}) as typeof import('./parts/ThreadMeta');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
});

async function openButtonFor(key: string): Promise<string | null> {
  const message = { id: 't1', thread_id: 't1', review_live: { key, title: 'invoice-fix' } } as unknown as InboxMessageWire;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<ThreadMeta machine={null} cardChip={null} messages={[message]} />));
  return host.querySelector('[data-open-live-review] button')?.textContent ?? null;
}

test.skipIf(!hasDom)('a branch review thread offers Open review', async () => {
  expect(await openButtonFor('branch:invoice-fix')).toBe('Open the review of invoice-fix');
});

test.skipIf(!hasDom)('a patch review thread offers no Open review', async () => {
  expect(await openButtonFor('patch:invoice-fix')).toBeNull();
});
