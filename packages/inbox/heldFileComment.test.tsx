/**
 * A comment made in a markdown file of a linked computer's thread (Laptop), held in this Inbox's outbox (`202`) until
 * Laptop's Inbox confirms it: its file-level comment, one on selected words, an edit of a listed comment. The words
 * are back in that comment's box with the held status beside it, until it lands. A press of the same words on the
 * same thing is that write again (its annotation id and idempotency key: the outbox answers the entry it has, so
 * Laptop never gets it twice); other words are a new comment. A reload in this tab puts the held comment back in its
 * box, sending nothing. A comment on this computer's own file saves as it always did.
 *
 * Failures to catch: the box closing with the words gone from view while held; a press again queuing a second
 * write; other words replacing the held one; a box left holding a comment that landed; a reload losing the words or
 * sending anything; a normal save that changed.
 *
 * Driven through the real AttachmentPane on a markdown file. fetch stands in for this Inbox and its outbox (one entry
 * per key, a known key answered as the route answers it) and for Laptop (one comment per id); the window's outbox
 * reads are published as the thread panes publish them. No Inbox server. DOM-gated (DOM_TESTS=1), listed in
 * tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxAttachmentState, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { attachmentSequence } from './stepping';
import { clearFileDrafts } from './fileCommentDrafts';
import { clearHeldComments, forgetHeldCommentsInMemory } from './heldComments';
import { publishWindowOutbox } from './windowOutbox';

const hasDom = typeof document !== 'undefined';
const { AttachmentPane } = (hasDom ? await import('./components/AttachmentPane') : {}) as typeof import('./components/AttachmentPane');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}S`;
const M1 = 'msg_01KHELDTEXTFILE00000000001';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const MARKDOWN = ['# Harbor client', '', 'Retries stop after five attempts.', '', 'Partial refunds stay out of v1.', ''].join('\n');
const DOC: InboxAttachmentState = {
  id: 'att_01KHELDTEXTFILE000000000MD',
  message_id: M1,
  path: '/work/fern-api/HARBOR.md',
  named_path: null,
  name: 'HARBOR.md',
  kind: 'markdown',
  sent_sha256: 'a'.repeat(64),
  size: MARKDOWN.length,
  sent_at: '2026-11-20T10:15:00.000Z',
  sent_mtime: '2026-11-20T10:15:00.000Z',
  current: { sha256: 'a'.repeat(64), size: MARKDOWN.length, mtime: '2026-11-20T10:15:00.000Z' },
  changed_since_sent: false,
  unavailable: null,
};
const message = { id: M1, created_at: '2026-11-20T10:15:00.000Z', author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' } } as unknown as InboxMessageWire;
const STEPS = attachmentSequence([message], [DOC]);
const laptop = { id: LAPTOP_ID, name: 'Laptop', self: false, state: 'online', since: '2026-11-20T10:00:00.000Z', reason: null, version: '0.29.7', address: null, both_ways: true, waiting: 0, message_deletions: true };

const recordOf = (annotation: Record<string, unknown>): InboxAnnotationRecord =>
  ({
    id: String(annotation.id),
    project_id: 'prj_far',
    thread_id: M1,
    message_id: M1,
    attachment_id: DOC.id,
    path: DOC.path,
    version: 'current',
    annotation,
    created_at: '2026-11-20T11:00:00.000Z',
    updated_at: '2026-11-20T11:00:00.000Z',
    removed_at: null,
    sent_reply_id: null,
  }) as InboxAnnotationRecord;
/** A comment Charlie Dunn made before, listed on Laptop. */
const EARLIER = recordOf({ id: 'ann-earlier', blockId: 'block-1', startOffset: 0, endOffset: 7, type: 'COMMENT', text: 'Five is fine.', originalText: 'Retries', createdA: 1 });

/** This Inbox's outbox: one entry per idempotency key (the body as first sent). */
let queued = new Map<string, Record<string, unknown>>();
let delivered = new Set<string>();
/** Laptop's comments, one per id (a write of an id it has replaces it). */
let laptopStore = new Map<string, InboxAnnotationRecord>();
/** Every comment POST, in order. */
let posts: Record<string, unknown>[] = [];
/** Whether the file is Laptop's (a linked computer's thread) or this computer's own. */
let linked = true;
/** Laptop answers at once (its write is not held). */
let online = false;

/** Keys Laptop refused, and the thread each write named to this Inbox (`X-Plannotator-Thread`). */
let refused = new Set<string>();
let named = new Map<string, string | null>();
const GONE = 'That file is gone on Laptop';
const entry = (key: string): OutboxView =>
  ({
    key,
    machine: LAPTOP_ID,
    route: 'annotations',
    thread: named.get(key) ?? null,
    state: delivered.has(key) ? 'delivered' : refused.has(key) ? 'refused' : 'queued',
    queued_at: '2026-11-20T10:50:00.000Z',
    settled_at: delivered.has(key) || refused.has(key) ? '2026-11-20T11:00:00.000Z' : null,
    status: delivered.has(key) ? 200 : refused.has(key) ? 409 : null,
    answer: delivered.has(key) ? { annotation: laptopStore.get(String((queued.get(key)!.annotation as { id: string }).id)) } : refused.has(key) ? { error: GONE } : null,
    notice: refused.has(key) ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
    dismissed: false,
  }) as OutboxView;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  clearFileDrafts();
  clearHeldComments();
  queued = new Map();
  delivered = new Set();
  refused = new Set();
  named = new Map();
  laptopStore = new Map([[EARLIER.id, EARLIER]]);
  posts = [];
  linked = true;
  online = false;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (/\/attachments\/att_[0-9A-Z]+\/view/.test(url)) {
      return Response.json({ serverSession: 's', attachment: DOC, version: 'current', text: MARKDOWN, html: null });
    }
    if (init?.method === 'POST' && url.endsWith('/annotations')) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      const annotation = body.annotation as Record<string, unknown>;
      if (typeof body.idempotency_key !== 'string') return Response.json({ annotation: recordOf(annotation) });
      const key = body.idempotency_key;
      if (!queued.has(key)) {
        queued.set(key, body);
        named.set(key, new Headers(init.headers).get('X-Plannotator-Thread'));
      }
      if (refused.has(key)) return Response.json({ error: GONE }, { status: 409, headers: { 'X-Plannotator-Outbox': 'refused' } });
      if (online && !delivered.has(key)) {
        laptopStore.set(String(annotation.id), recordOf(annotation));
        delivered.add(key);
      }
      if (delivered.has(key)) return Response.json(entry(key).answer, { headers: { 'X-Plannotator-Outbox': 'delivered' } });
      return Response.json({ outbox: entry(key), machine: laptop }, { status: 202, headers: { 'X-Plannotator-Outbox': 'queued' } });
    }
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
  globalThis.fetch = savedFetch;
  publishWindowOutbox(undefined);
  resetMachineRoutes();
  clearFileDrafts();
  clearHeldComments();
});

const noop = (): void => {};
function Pane() {
  const [records, setRecords] = useState<InboxAnnotationRecord[]>(() => [...laptopStore.values()]);
  return (
    <AttachmentPane
      attachment={DOC}
      attachments={[DOC]}
      records={records}
      agent="Claude Code"
      projectName="fern-api"
      projectRoot="/work/fern-api"
      version="current"
      onVersion={noop}
      full={false}
      onToggleFull={noop}
      focusId={null}
      readOnly={false}
      onSaved={(record) => setRecords((list) => [...list.filter((one) => one.id !== record.id), record])}
      onRemoved={noop}
      onOpenAt={noop}
      onClose={noop}
      strip={{ picks: 0, annotations: 0, onWriteReply: noop }}
      steps={STEPS}
      onStep={noop}
    />
  );
}

async function settle(ms = 25) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
async function waitFor(check: () => void, tries = 60): Promise<void> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      check();
      return;
    } catch (error) {
      last = error;
      await settle();
    }
  }
  throw last;
}

/** The window opens on the file (as after a reload: Laptop's ids learned when the file is Laptop's). */
async function mount() {
  if (linked) rememberMachine([M1, DOC.id, ...laptopStore.keys()], LAPTOP_ID);
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Pane />);
  });
  await waitFor(() => expect(host!.querySelector('.ib-docscroll')?.textContent).toContain('Partial refunds'));
  await settle();
}
/** A reload: the window and its memory go (sessionStorage stays), and it opens again on the file. */
async function reload() {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  clearFileDrafts();
  forgetHeldCommentsInMemory();
  resetMachineRoutes();
  await mount();
}
/** Laptop takes what waits, and the window reads its outbox. */
async function landAll() {
  for (const [key, body] of queued) {
    if (delivered.has(key)) continue;
    const record = recordOf(body.annotation as Record<string, unknown>);
    laptopStore.set(record.id, record);
    delivered.add(key);
  }
  await act(async () => publishWindowOutbox(new Map([...queued.keys()].map((key) => [key, entry(key)] as const))));
  await settle();
}

/** Laptop refuses what waits, and the window reads its outbox. */
async function refuseAll() {
  for (const key of queued.keys()) if (!delivered.has(key)) refused.add(key);
  await act(async () => publishWindowOutbox(new Map([...queued.keys()].map((key) => [key, entry(key)] as const))));
  await settle();
}

const popoverBox = () => document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea');
async function type(area: HTMLTextAreaElement, words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, words);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
/** Cmd+Enter in a box: its comment is pressed. */
async function press(area: HTMLTextAreaElement) {
  await act(async () => {
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
  });
  await settle();
  await settle();
}
async function openGlobal() {
  const button = [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.title) === 'Add global comment')!;
  await act(async () => button.click());
  await waitFor(() => expect(popoverBox()).not.toBeNull());
}
/** Select `phrase` in the file and open its comment box from the toolbar. */
async function commentOnPhrase(phrase: string) {
  const walker = document.createTreeWalker(host!.querySelector('.ib-docscroll')!, NodeFilter.SHOW_TEXT);
  let node: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent?.includes(phrase)) node = n as Text;
  const at = node!.textContent!.indexOf(phrase);
  const range = document.createRange();
  range.setStart(node!, at);
  range.setEnd(node!, at + phrase.length);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await act(async () => {
    (node!.parentElement!.closest('article') ?? host!).dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  });
  await settle();
  const comment = [...document.querySelectorAll<HTMLButtonElement>('.annotation-toolbar button')].find((b) => (b.getAttribute('aria-label') ?? b.title) === 'Comment');
  if (comment) await act(async () => comment.click());
  await waitFor(() => expect(popoverBox()).not.toBeNull());
}

const keyOf = (n: number) => String(posts[n]!.idempotency_key);
const idOf = (n: number) => String((posts[n]!.annotation as { id: string }).id);
const laptopWords = () => [...laptopStore.values()].map((record) => String(record.annotation.text)).sort();
/** The held status beside the file (the outbox's waiting line, not an error). */
const status = () => [...document.querySelectorAll('.ib-view-held .ib-delivered[data-outbox-line]')].filter((el) => el.textContent?.includes(SENDING)).length;
/** The comment as the pane's panel lists it (its card). */
const listedCards = (words: string) => [...host!.querySelectorAll('[data-annotation-id]')].filter((card) => card.textContent?.includes(words) && !card.querySelector('textarea')).length;

const WORDS = 'Say who owns the retry budget.';
const OTHER = 'And name the limit per tenant.';

test.skipIf(!hasDom)('file-level comment held: the box shows the words again with the status; a press again is the same write; once Laptop takes it, the box empties and it is listed once', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  expect(posts.length).toBe(1);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  expect(status()).toBe(1);
  expect(listedCards(WORDS)).toBe(0);
  // The status is drawn in the file's area beside its toolstrip, which inbox.css places it under (checked by eye).
  const line = host!.querySelector('.ib-view-held')!;
  expect(line.parentElement!.classList.contains('ib-docarea')).toBe(true);
  expect([...line.parentElement!.children].some((child) => child.classList.contains('ib-toolstrip'))).toBe(true);

  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  expect(posts.length).toBe(2);
  expect(keyOf(1)).toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));
  expect(queued.size).toBe(1);

  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(status()).toBe(0);
  expect(listedCards(WORDS)).toBe(1);
  expect(laptopWords()).toEqual(['Five is fine.', WORDS].sort());
});

test.skipIf(!hasDom)('file-level comment refused while held: the pane says so beside its box, the words stay, and a press is a new write', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  // It names no thread: its refusal is the pane's, beside the box, not the thread's.
  expect(named.get(keyOf(0))).toBeNull();
  await refuseAll();
  await waitFor(() => expect(host!.querySelector('.ib-view-error')?.textContent).toContain(GONE));
  expect(status()).toBe(0);
  expect(popoverBox()?.value).toBe(WORDS);
  await press(popoverBox()!);
  expect(posts.length).toBe(2);
  expect(keyOf(1)).not.toBe(keyOf(0));
});

test.skipIf(!hasDom)('file-level comment held, then other words pressed: a new comment, and both land', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  expect(posts.length).toBe(2);
  expect(keyOf(1)).not.toBe(keyOf(0));
  expect(idOf(1)).not.toBe(idOf(0));
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));

  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', OTHER, WORDS].sort());
  expect(listedCards(WORDS) + listedCards(OTHER)).toBe(2);
});

test.skipIf(!hasDom)('a reload while a file-level comment is held: its box opens with the words, nothing is sent, and a press is the same write', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));

  await reload();
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  expect(posts.length).toBe(1);
  await press(popoverBox()!);
  expect(posts.length).toBe(2);
  expect(keyOf(1)).toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));

  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopStore.size).toBe(2);
});

test.skipIf(!hasDom)('a reload after the held comment landed meanwhile: it is listed, and no box opens with it', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  for (const [key, body] of queued) {
    laptopStore.set(String((body.annotation as { id: string }).id), recordOf(body.annotation as Record<string, unknown>));
    delivered.add(key);
  }
  await reload();
  await settle(60);
  expect(popoverBox()).toBeNull();
  expect(listedCards(WORDS)).toBe(1);
  expect(posts.length).toBe(1);
});

test.skipIf(!hasDom)('a comment on selected words held: its box opens again on those words; a press again is the same write; it lands once with its mark', async () => {
  await mount();
  await commentOnPhrase('Partial refunds stay out of v1.');
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  expect(posts.length).toBe(1);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  expect(status()).toBe(1);
  const quote = (posts[0]!.annotation as { originalText: string }).originalText;
  expect(quote).toBe('Partial refunds stay out of v1.');

  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  expect(posts.length).toBe(2);
  expect(keyOf(1)).toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));
  expect((posts[1]!.annotation as { originalText: string }).originalText).toBe(quote);

  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopStore.size).toBe(2);
  expect(listedCards(WORDS)).toBe(1);
  // Its words in the file carry its mark, and only its.
  const marks = [...host!.querySelectorAll<HTMLElement>('.ib-docscroll [data-highlight-id]')].filter((mark) => mark.textContent?.includes('Partial refunds'));
  expect(new Set(marks.map((mark) => mark.getAttribute('data-highlight-id')))).toEqual(new Set([idOf(0)]));
});

test.skipIf(!hasDom)('a comment on selected words held, then a reload: the box opens on those words with them, and a press is the same write', async () => {
  await mount();
  await commentOnPhrase('Partial refunds stay out of v1.');
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await reload();
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  expect(posts.length).toBe(1);
  await press(popoverBox()!);
  expect(posts.length).toBe(2);
  expect(keyOf(1)).toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));
});

const editBox = () => host!.querySelector<HTMLTextAreaElement>(`[data-annotation-id="${EARLIER.id}"] textarea`);
async function startEdit() {
  await waitFor(() => expect(host!.querySelector(`[data-annotation-id="${EARLIER.id}"]`)).not.toBeNull());
  const button = host!.querySelector<HTMLButtonElement>(`[data-annotation-id="${EARLIER.id}"] button:is([title="Edit annotation"], [aria-label="Edit annotation"])`)!;
  await act(async () => button.click());
  await waitFor(() => expect(editBox()).not.toBeNull());
}

test.skipIf(!hasDom)('an edit held: the card\'s edit box shows the new words again; a press again is the same write; once Laptop takes it, the box closes on the new words', async () => {
  await mount();
  await startEdit();
  await type(editBox()!, 'Make it eight for big accounts.');
  await press(editBox()!);
  expect(posts.length).toBe(1);
  expect(idOf(0)).toBe(EARLIER.id);
  await waitFor(() => expect(editBox()?.value).toBe('Make it eight for big accounts.'));
  expect(status()).toBe(1);

  await press(editBox()!);
  await waitFor(() => expect(editBox()?.value).toBe('Make it eight for big accounts.'));
  expect(posts.length).toBe(2);
  expect(keyOf(1)).toBe(keyOf(0));

  // Other words: another write of the same comment.
  await type(editBox()!, 'Make it ten for big accounts.');
  await press(editBox()!);
  expect(posts.length).toBe(3);
  expect(keyOf(2)).not.toBe(keyOf(0));
  expect(idOf(2)).toBe(EARLIER.id);

  await landAll();
  await waitFor(() => expect(editBox()).toBeNull());
  expect(laptopWords()).toEqual(['Make it ten for big accounts.']);
  expect(listedCards('Make it ten for big accounts.')).toBe(1);
});

test.skipIf(!hasDom)('an edit held, then a reload: the card\'s edit box opens with the new words, and a press is the same write', async () => {
  await mount();
  await startEdit();
  await type(editBox()!, 'Make it eight for big accounts.');
  await press(editBox()!);
  await waitFor(() => expect(editBox()?.value).toBe('Make it eight for big accounts.'));
  await reload();
  await waitFor(() => expect(editBox()?.value).toBe('Make it eight for big accounts.'));
  expect(posts.length).toBe(1);
  await press(editBox()!);
  expect(posts.length).toBe(2);
  expect(keyOf(1)).toBe(keyOf(0));
});

test.skipIf(!hasDom)('Laptop online: a comment on selected words and an edit save at once as before (the boxes close, listed, nothing held)', async () => {
  online = true;
  await mount();
  await commentOnPhrase('Partial refunds stay out of v1.');
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  expect(posts.length).toBe(1);
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(listedCards(WORDS)).toBe(1);
  await startEdit();
  await type(editBox()!, 'Make it eight for big accounts.');
  await press(editBox()!);
  await waitFor(() => expect(editBox()).toBeNull());
  expect(listedCards('Make it eight for big accounts.')).toBe(1);
  expect(posts.length).toBe(2);
  expect(status()).toBe(0);
  await settle(60);
  expect(popoverBox()).toBeNull();
});

test.skipIf(!hasDom)('this computer\'s own file: a file-level comment saves at once as before (no key, the box closes, listed)', async () => {
  linked = false;
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  expect(posts.length).toBe(1);
  expect(posts[0]!.idempotency_key).toBeUndefined();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(listedCards(WORDS)).toBe(1);
  expect(status()).toBe(0);
});
