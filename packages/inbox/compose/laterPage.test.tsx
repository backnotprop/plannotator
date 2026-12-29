/**
 * A scheduled New message (Send later): its page shows what will go out, as the person's message in a thread (the
 * whole message, To as New message showed it, its files as tiles) with the waiting line under it and no reply box; its
 * row says when it sends, or why it couldn't start. What this catches: the page drawing only a cut first line again,
 * losing To or the files, or a reply box on a page no agent is on yet.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxLaterRow } from '@plannotator/core/inbox-later';
import { OPEN_COMPOSER_EVENT, type ComposerPrefill } from './openComposer';

const hasDom = typeof document !== 'undefined';
const { LaterThread } = (hasDom ? await import('./LaterThread') : {}) as typeof import('./LaterThread');
const { LaterPreview } = (hasDom ? await import('./LaterRow') : {}) as typeof import('./LaterRow');
const { laterArmedAt, laterDisarm } = (hasDom ? await import('../data/later') : {}) as typeof import('../data/later');

const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
});

const at = new Date(Date.now() + 20 * 3_600_000).toISOString();
const TASK = 'Add a retry budget to the webhook worker.\n\nAt most five tries per event, then park it in the dead-letter queue and tell Bob Tully.';
const record: InboxLaterRow = {
  id: 'ltr_a1', kind: 'new', send_at: at, created_at: at, updated_at: at, state: 'waiting', by: { kind: 'person' },
  words: TASK, files: ['upl_01J0000000000000000000000A'], thread_name: 'Retry budget',
  uploads: [{ upload_id: 'upl_01J0000000000000000000000A', name: 'dead-letter-queue.png', size: 2048, kind: 'image', sha256: 'a'.repeat(64), created_at: at, width: 800, height: 600 }],
  to: { host: 'claude-code', project: 'harbor' },
};

function draw(row: InboxLaterRow) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    return url.includes('/later/ltr_a1') ? Response.json({ later: row }) : Response.json({ later: [] });
  }) as typeof fetch;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<LaterThread id="ltr_a1" phone={false} backLabel="Inbox" onClose={() => {}} onSent={() => {}} />));
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

test.if(hasDom)("the page shows what will go out: the whole message, To, its files, the waiting line, and no reply box", async () => {
  draw(record);
  await settle();
  const page = host!.querySelector('[data-later-thread="ltr_a1"]')!;
  expect(page.querySelector('[data-header-title]')!.textContent).toBe('Retry budget');
  const message = page.querySelector('[data-later-message]')!;
  // The whole message, every line as written, not one cut line.
  expect(message.textContent).toContain('Add a retry budget to the webhook worker.');
  expect(message.textContent).toContain('then park it in the dead-letter queue and tell Bob Tully.');
  // To as New message showed it: the agent and the project.
  expect(message.querySelector('.ib-fl-in')!.textContent).toContain('harbor');
  expect(message.querySelector('[data-later-to]')!.textContent).toBe('to Claude Code');
  // Its file as the usual tile.
  expect(message.querySelector('.ib-attachments')!.textContent).toContain('1 attachment');
  // The waiting line under it says when, once (the words are above it), with Send now, Edit, Cancel.
  const line = message.querySelector('[data-later-line="waiting"]')!;
  expect(line.textContent).toContain('Sends');
  expect(line.querySelector('.ib-later-words')).toBeNull();
  expect([...line.querySelectorAll('[data-later-act]')].map((b) => b.getAttribute('data-later-act'))).toEqual(['send_now', 'edit', 'cancel']);
  expect(page.querySelector('.ib-rbox, .ib-pfoot, textarea')).toBeNull();
});

test.if(hasDom)("couldn't start: the page offers Try again, and the row says why", async () => {
  const failed = { ...record, state: 'failed' as const, failed: { reason: 'The folder harbor-old is gone.', code: 'folder_missing', at } };
  draw(failed);
  await settle();
  expect(host!.querySelector('[data-later-line="failed"] [data-later-act="retry"]')).not.toBeNull();
  act(() => root!.render(<LaterPreview later={{ id: 'ltr_a1', send_at: at, state: 'failed', failed: failed.failed }} />));
  expect(host!.querySelector('[data-later-row="failed"]')!.textContent).toContain('The folder harbor-old is gone.');
});

test.if(hasDom)('Edit opens New message with the time still on Send, for that message only', async () => {
  draw(record);
  await settle();
  const page = globalThis.fetch;
  const draft = { id: 'drf_a1', to: null, body: TASK, files: [], thread_name: 'Retry budget', created_at: at, updated_at: at };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'POST' ? Response.json({ later: { ...record, state: 'cancelled' }, draft }) : page(input, init))) as typeof fetch;
  const opened: string[] = [];
  const onOpen = (event: Event) => void opened.push((event as CustomEvent<ComposerPrefill>).detail.draft?.id ?? '');
  window.addEventListener(OPEN_COMPOSER_EVENT, onOpen);
  try {
    act(() => host!.querySelector<HTMLElement>('[data-later-act="edit"]')!.click());
    await settle();
    // The form holds its time under its draft's id (ComposeDialog's `ComposeLaterSend`): without it, Send goes at once.
    expect(opened).toEqual(['drf_a1']);
    expect(laterArmedAt('drf_a1')).toBe(at);
    expect(laterArmedAt('drf_other')).toBeNull();
  } finally {
    window.removeEventListener(OPEN_COMPOSER_EVENT, onOpen);
    laterDisarm('drf_a1');
  }
});
