/**
 * A comment made in a markdown file of a linked computer's thread (Laptop), held in this Inbox's outbox (`202`) until
 * Laptop's Inbox confirms it: its file-level comment, one on selected words, an edit of a listed comment. The words
 * are back in that comment's box with the held status beside it, until it lands. A press of the same words on the
 * same thing is that write again (its annotation id and idempotency key: the outbox answers the entry it has, so
 * Laptop never gets it twice); other words (or pictures) pressed while it is held replace it: the same id under a new
 * key, so Laptop, which keeps one comment per id, ends with one comment and the last words. A reload in this tab puts
 * the held comment back in its box, sending nothing. A comment on this computer's own file saves as it always did.
 *
 * Failures to catch: the box closing with the words gone from view while held; a press again queuing a second
 * write; each changed press landing as its own comment; an earlier version's late answer listed over a later one; a
 * box left holding a comment that landed, or closed on words still on their way; a reload losing the words or sending
 * anything; a normal save that changed.
 *
 * Driven through the real AttachmentPane on a markdown file. fetch stands in for this Inbox and its outbox (one entry
 * per key, a known key answered as the route answers it) and for Laptop (one comment per id); the window's outbox
 * reads are published as the thread panes publish them. No Inbox server. DOM-gated (DOM_TESTS=1), listed in
 * tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxAttachmentState, InboxMessageWire } from '@plannotator/core/inbox-types';
import { drawMermaidFencesWithMermaid } from '@plannotator/ui/test-setup/mermaidEngine';
import { CommentUploadContext, type UploadTransport } from '@plannotator/ui/utils/upload';
import { commentBoxDrafts, joinDrafts, keptCommentDrafts, type StoredCommentDraft } from '@plannotator/ui/utils/commentDraftStore';
import type { OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { attachmentSequence } from './stepping';
import { clearFileDrafts, fileDraftKey } from './fileCommentDrafts';
import { clearHeldComments, forgetHeldCommentsInMemory, heldComments } from './heldComments';
import { forgetLeftBoxes } from './heldFileComment';
import { publishWindowOutbox } from './windowOutbox';

const hasDom = typeof document !== 'undefined';
const { AttachmentPane } = (hasDom ? await import('./components/AttachmentPane') : {}) as typeof import('./components/AttachmentPane');
const diagramSvg = hasDom ? await import('@plannotator/ui/test-setup/diagramSvg') : null;
const mermaid = hasDom ? await import('@plannotator/ui/utils/mermaid') : null;

// A diagram in the file: a stand-in Mermaid runtime draws it (fixture and geometry: DiagramBlock.askAI.test.tsx's).
drawMermaidFencesWithMermaid();
const FIXTURES = join(import.meta.dir, '..', 'ui', 'test-setup', 'fixtures', 'diagrams');
const CAPTURE_ID = 'diagram-fixture';
const SVG = readFileSync(join(FIXTURES, '06-flowchart-review-decision.svg'), 'utf8');
const GEOMETRY = JSON.parse(readFileSync(join(FIXTURES, '06-flowchart-review-decision.geometry.json'), 'utf8')) as {
  elements: Record<string, { bbox: { x: number; y: number; width: number; height: number }; ctm: DOMMatrix }>;
};
const CAPTURED = Object.entries(GEOMETRY.elements).map(([id, entry]) => [id.slice(CAPTURE_ID.length), entry] as const);
const FLOW = ['```mermaid', 'flowchart LR', '  U([Reviewer]) --> D{Approve?}', '  D -->|Yes| M[(Merge)]', '  D -->|No| R[Revise]', '```', ''].join('\n');
const svgProto = (hasDom ? ((globalThis as { SVGGraphicsElement?: typeof SVGElement }).SVGGraphicsElement ?? SVGElement).prototype : {}) as unknown as Record<string, unknown>;
const elementProto = (hasDom ? Element.prototype : {}) as unknown as Record<string, unknown>;
const savedProto = { getBBox: svgProto['getBBox'], getScreenCTM: svgProto['getScreenCTM'] };
let restoreParser: (() => void) | null = null;
beforeAll(() => {
  if (!hasDom) return;
  restoreParser = diagramSvg!.installInertDiagramSvgParser();
  mermaid!.setMermaidRuntime(
    { initialize: () => {}, render: (id: string) => Promise.resolve({ svg: SVG.replaceAll(CAPTURE_ID, id) }) } as unknown as Parameters<typeof import('@plannotator/ui/utils/mermaid').setMermaidRuntime>[0],
    'host',
  );
  elementProto['setPointerCapture'] ??= () => {};
  elementProto['releasePointerCapture'] ??= () => {};
  elementProto['hasPointerCapture'] ??= () => false;
  svgProto['getBBox'] = function (this: Element) {
    if (this.tagName.toLowerCase() === 'svg') return { x: 0, y: 0, width: 452, height: 182 };
    const found = CAPTURED.find(([suffix]) => this.id.endsWith(suffix));
    return found ? { ...found[1].bbox } : { x: 0, y: 0, width: 0, height: 0 };
  };
  svgProto['getScreenCTM'] = function (this: Element) {
    if (this.tagName.toLowerCase() === 'svg') return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    return CAPTURED.find(([suffix]) => this.id.endsWith(suffix))?.[1].ctm ?? null;
  };
});
afterAll(() => {
  if (!hasDom) return;
  svgProto['getBBox'] = savedProto.getBBox;
  svgProto['getScreenCTM'] = savedProto.getScreenCTM;
  mermaid!.__setMermaidRuntimeLoaderForTests(undefined);
  restoreParser?.();
});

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
/** Laptop's comments, one per id (a write of an id it has replaces it: store.saveAnnotation). */
let laptopStore = new Map<string, InboxAnnotationRecord>();
/** What Laptop answered each delivered key, as it was then (the outbox keeps the answer). */
let answers = new Map<string, InboxAnnotationRecord>();
/** Laptop takes the write under `key` (its comment by id) and answers it. */
const deliver = (key: string) => {
  const record = recordOf(queued.get(key)!.annotation as Record<string, unknown>);
  laptopStore.set(record.id, record);
  answers.set(key, record);
  delivered.add(key);
};
/** Every comment POST, in order. */
let posts: Record<string, unknown>[] = [];
/** Whether the file is Laptop's (a linked computer's thread) or this computer's own. */
let linked = true;
/** Laptop answers at once (its write is not held). */
let online = false;
/** The file's text (one test adds a diagram to it). */
let text = MARKDOWN;
/** The thread lists Laptop's comments again (as it does on hearing of them). */
let relist: () => void = () => {};

/** Comments sent or removed on Laptop: a write of one is refused (store.saveAnnotation's 409). */
let closed = new Set<string>();
const CLOSED = 'This annotation was already sent or removed.';
/** Laptop refuses every write at once (online, not held). */
let refuseNow = false;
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
    answer: delivered.has(key) ? { annotation: answers.get(key) ?? laptopStore.get(String((queued.get(key)!.annotation as { id: string }).id)) } : refused.has(key) ? { error: GONE } : null,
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
  closed = new Set();
  refuseNow = false;
  named = new Map();
  laptopStore = new Map([[EARLIER.id, EARLIER]]);
  answers = new Map();
  posts = [];
  linked = true;
  online = false;
  text = MARKDOWN;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (/\/attachments\/att_[0-9A-Z]+\/view/.test(url)) {
      return Response.json({ serverSession: 's', attachment: DOC, version: 'current', text, html: null });
    }
    if (init?.method === 'POST' && url.endsWith('/annotations')) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      const annotation = body.annotation as Record<string, unknown>;
      if (typeof body.idempotency_key !== 'string') return Response.json({ annotation: recordOf(annotation) });
      if (refuseNow || closed.has(String(annotation.id))) return Response.json({ error: CLOSED, code: 'annotation_closed' }, { status: 409, headers: { 'X-Plannotator-Outbox': 'refused' } });
      const key = body.idempotency_key;
      if (!queued.has(key)) {
        queued.set(key, body);
        named.set(key, new Headers(init.headers).get('X-Plannotator-Thread'));
      }
      if (refused.has(key)) return Response.json({ error: GONE }, { status: 409, headers: { 'X-Plannotator-Outbox': 'refused' } });
      if (online && !delivered.has(key)) deliver(key);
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
  forgetLeftBoxes();
});

const noop = (): void => {};
function Pane() {
  const [records, setRecords] = useState<InboxAnnotationRecord[]>(() => [...laptopStore.values()]);
  relist = () => setRecords([...laptopStore.values()]);
  // The window's comment boxes take files (CommentPictures): an upload stands in, named by the file.
  return (
    <CommentUploadContext.Provider value={UPLOADS}>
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
    </CommentUploadContext.Provider>
  );
}
const UPLOADS: UploadTransport = { files: true, upload: async (file) => ({ path: `up_1/${file.name}`, originalName: file.name }) };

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
  forgetLeftBoxes();
  resetMachineRoutes();
  await mount();
}
/** The file closed (the thread takes the pane away: its words are kept as the file's drafts) and opened again. */
async function closeAndOpen() {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  await mount();
}
/** Laptop takes what waits, and the window reads its outbox. */
async function landAll() {
  for (const key of queued.keys()) if (!delivered.has(key)) deliver(key);
  await readOutbox();
}
/** The window reads its outbox (each entry as it is now). */
async function readOutbox() {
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
    // A person types into a comment box once it has focus (it focuses itself as it opens).
    if (area.closest('[data-comment-popover]') && document.activeElement !== area) area.focus();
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

const THIRD = 'Or drop the budget and say why.';
test.skipIf(!hasDom)('file-level comment held, then other words pressed twice: each replaces it; Laptop ends with one comment, the third words', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  await type(popoverBox()!, THIRD);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(THIRD));
  expect(status()).toBe(1);
  expect(posts.length).toBe(3);
  // Each a write of its own (queued in order), of the one comment.
  expect(new Set([keyOf(0), keyOf(1), keyOf(2)]).size).toBe(3);
  expect(new Set([idOf(0), idOf(1), idOf(2)])).toEqual(new Set([idOf(0)]));

  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', THIRD].sort());
  expect(listedCards(THIRD)).toBe(1);
  expect(listedCards(WORDS) + listedCards(OTHER)).toBe(0);
  expect(status()).toBe(0);
});

test.skipIf(!hasDom)('file-level comment held, other words pressed, then those words again: the same write again; one comment lands', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(3);
  expect(keyOf(2)).toBe(keyOf(1));
  expect(queued.size).toBe(2);
  expect(idOf(1)).toBe(idOf(0));

  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
  expect(listedCards(OTHER)).toBe(1);
});

test.skipIf(!hasDom)('a comment on selected words held, then other words pressed twice: one comment on those words, the last words, one mark', async () => {
  await mount();
  await commentOnPhrase('Partial refunds stay out of v1.');
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  await type(popoverBox()!, THIRD);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(THIRD));
  expect(posts.length).toBe(3);
  expect(new Set([idOf(0), idOf(1), idOf(2)])).toEqual(new Set([idOf(0)]));
  for (const post of posts) expect((post.annotation as { originalText: string }).originalText).toBe('Partial refunds stay out of v1.');

  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', THIRD].sort());
  expect(listedCards(THIRD)).toBe(1);
  const marks = [...host!.querySelectorAll<HTMLElement>('.ib-docscroll [data-highlight-id]')].filter((mark) => mark.textContent?.includes('Partial refunds'));
  expect(new Set(marks.map((mark) => mark.getAttribute('data-highlight-id')))).toEqual(new Set([idOf(0)]));
});

test.skipIf(!hasDom)('file-level comment held, Laptop takes it while the box holds other words, then they are pressed: they replace it, one comment', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  // Laptop is back and takes the first words; the window hears it before the press.
  await landAll();
  await waitFor(() => expect(listedCards(WORDS)).toBe(1));
  expect(popoverBox()?.value).toBe(OTHER);
  online = true;
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(posts.length).toBe(2);
  expect(idOf(1)).toBe(idOf(0));
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
  await waitFor(() => expect(listedCards(OTHER)).toBe(1));
  expect(listedCards(WORDS)).toBe(0);
});

test.skipIf(!hasDom)('file-level comment held, Laptop takes it just as other words are pressed: one comment, and the first one\'s late answer is not listed over them', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  // Laptop takes the first words; the window has not read it yet when the press goes (and is answered at once).
  deliver(keyOf(0));
  online = true;
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(idOf(1)).toBe(idOf(0));
  await waitFor(() => expect(listedCards(OTHER)).toBe(1));
  // Now the window reads its outbox: the first write's answer (its words) comes late.
  await readOutbox();
  await settle(60);
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
  expect(listedCards(OTHER)).toBe(1);
  expect(listedCards(WORDS)).toBe(0);
  expect(popoverBox()).toBeNull();
});

test.skipIf(!hasDom)('file-level comment held, a reload, then other words pressed: they replace it, one comment', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await reload();
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(2);
  expect(keyOf(1)).not.toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));
  await reload();
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(2);

  // No press followed them since the reload: the thread lists Laptop's comments again on hearing of them.
  await landAll();
  await act(async () => relist());
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
  expect(listedCards(OTHER)).toBe(1);
  // Nothing of it waits any more: the earlier words do not come back in a box.
  await settle(60);
  expect(popoverBox()).toBeNull();
  await reload();
  await settle(60);
  expect(popoverBox()).toBeNull();
  expect(posts.length).toBe(2);
});

test.skipIf(!hasDom)('file-level comment held, other words held, Laptop takes the first and refuses the other: the card says what Laptop has, the box keeps the other words with why', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  // The outbox sends in order: the first lands (the second still waits), then the second is refused.
  deliver(keyOf(0));
  await readOutbox();
  await waitFor(() => expect(listedCards(WORDS)).toBe(1));
  await settle(60);
  expect(popoverBox()?.value).toBe(OTHER);
  expect(status()).toBe(1);
  refused.add(keyOf(1));
  await readOutbox();
  await waitFor(() => expect(host!.querySelector('.ib-view-error')?.textContent).toContain(GONE));
  expect(popoverBox()?.value).toBe(OTHER);
  expect(listedCards(WORDS)).toBe(1);
  expect(laptopWords()).toEqual(['Five is fine.', WORDS].sort());
});

test.skipIf(!hasDom)('file-level comment held, other words held, Laptop takes only the first, then a reload: the box has the other words, and they land as the one comment', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  deliver(keyOf(0));
  await readOutbox();
  await waitFor(() => expect(listedCards(WORDS)).toBe(1));

  await reload();
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(listedCards(WORDS)).toBe(1);
  expect(posts.length).toBe(2);
  await press(popoverBox()!);
  expect(keyOf(2)).toBe(keyOf(1));
  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
  await waitFor(() => expect(listedCards(OTHER)).toBe(1));
  expect(listedCards(WORDS)).toBe(0);
});

test.skipIf(!hasDom)('file-level comment held, then the same words pressed with a picture added: it replaces it; one comment lands, with the picture', async () => {
  await mount();
  await openGlobal();
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  // A file added to the box on this press only.
  const attach = document.querySelector<HTMLButtonElement>('[data-comment-popover] button[aria-label="Attachments"]')!;
  await act(async () => attach.click());
  await waitFor(() => expect(document.querySelector('input[type="file"]')).not.toBeNull());
  const chooser = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(chooser, 'files', { configurable: true, value: [new File(['retry budget'], 'shot.txt', { type: 'text/plain' })] });
  await act(async () => {
    chooser.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
  await press(popoverBox()!);
  expect(posts.length).toBe(2);
  expect((posts[1]!.annotation as { images?: { path: string }[] }).images?.map((image) => image.path)).toEqual(['up_1/shot.txt']);
  expect(keyOf(1)).not.toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));

  await landAll();
  await waitFor(() => expect(laptopWords()).toEqual(['Five is fine.', WORDS].sort()));
  const landed = [...laptopStore.values()].find((record) => record.annotation.text === WORDS)!;
  expect((landed.annotation as { images?: { path: string }[] }).images?.map((image) => image.path)).toEqual(['up_1/shot.txt']);
  expect(listedCards(WORDS)).toBe(1);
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

const RETRIES = 'Who owns this heading?';
test.skipIf(!hasDom)('two held comments, the file closed and opened again (one back in its box, one waiting), both listed: opened once more, neither is back in a box', async () => {
  await mount();
  await commentOnPhrase('Harbor client');
  await type(popoverBox()!, RETRIES);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(RETRIES));
  // Its box closed (Escape): it is still held, and the box was holding it.
  await act(async () => {
    popoverBox()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  });
  await waitFor(() => expect(popoverBox()).toBeNull());
  await commentOnPhrase('Partial refunds stay out of v1.');
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  expect(posts.length).toBe(2);

  await closeAndOpen();
  await waitFor(() => expect(popoverBox()).not.toBeNull());
  // Laptop takes both (no press followed them since the file opened), and the thread lists them.
  await landAll();
  await act(async () => relist());
  await waitFor(() => expect(popoverBox()?.value ?? null).toBeNull());
  expect(listedCards(RETRIES) + listedCards(WORDS)).toBe(2);

  await closeAndOpen();
  await settle(60);
  expect(popoverBox()?.value ?? null).toBeNull();
  expect(posts.length).toBe(2);
});

/** Escape in the comment box: it closes (its words wait as the file's draft, as before). */
async function closeBox() {
  await act(async () => {
    popoverBox()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  });
  await waitFor(() => expect(popoverBox()).toBeNull());
}
async function holdGlobal(words: string) {
  await openGlobal();
  await type(popoverBox()!, words);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(words));
}
/** The closed box's kept words, opened again (`open`) and emptied by the person: the next box there is a fresh one. */
async function emptyKept(open: () => Promise<void>, kept: string) {
  await open();
  expect(popoverBox()!.value).toBe(kept);
  await type(popoverBox()!, '');
  await closeBox();
}

test.skipIf(!hasDom)('file-level comment held, its box closed and its kept words emptied, then a new file-level comment: a comment of its own, and both land', async () => {
  await mount();
  await holdGlobal(WORDS);
  await closeBox();
  await emptyKept(openGlobal, WORDS);
  await holdGlobal(OTHER);
  expect(posts.length).toBe(2);
  expect(idOf(1)).not.toBe(idOf(0));
  expect(keyOf(1)).not.toBe(keyOf(0));
  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', WORDS, OTHER].sort());
  await waitFor(() => expect(listedCards(WORDS) + listedCards(OTHER)).toBe(2));
});

test.skipIf(!hasDom)('a comment on selected words held, its box closed and its kept words emptied, then a new comment on the same words: a comment of its own, and both land', async () => {
  const phrase = 'Partial refunds stay out of v1.';
  await mount();
  await commentOnPhrase(phrase);
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await closeBox();
  await emptyKept(() => commentOnPhrase(phrase), WORDS);
  await commentOnPhrase(phrase);
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(2);
  expect(idOf(1)).not.toBe(idOf(0));
  for (const post of posts) expect((post.annotation as { originalText: string }).originalText).toBe(phrase);
  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', WORDS, OTHER].sort());
});

test.skipIf(!hasDom)('file-level comment held, a reload, its box closed and its kept words emptied, then a new file-level comment: a comment of its own, and both land', async () => {
  await mount();
  await holdGlobal(WORDS);
  await reload();
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await closeBox();
  await emptyKept(openGlobal, WORDS);
  await holdGlobal(OTHER);
  expect(posts.length).toBe(2);
  expect(idOf(1)).not.toBe(idOf(0));
  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', WORDS, OTHER].sort());
});

test.skipIf(!hasDom)('file-level comment held, its box closed and its kept words emptied, a new box open with other words as it lands: their press is a new comment, the landed one stays', async () => {
  await mount();
  await holdGlobal(WORDS);
  await closeBox();
  await emptyKept(openGlobal, WORDS);
  await openGlobal();
  await type(popoverBox()!, OTHER);
  await landAll();
  await waitFor(() => expect(listedCards(WORDS)).toBe(1));
  expect(popoverBox()?.value).toBe(OTHER);
  online = true;
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(posts.length).toBe(2);
  expect(idOf(1)).not.toBe(idOf(0));
  expect(laptopWords()).toEqual(['Five is fine.', WORDS, OTHER].sort());
  await waitFor(() => expect(listedCards(OTHER)).toBe(1));
  expect(listedCards(WORDS)).toBe(1);
});

test.skipIf(!hasDom)('file-level comment held, it lands while its box holds other words, then it is removed on Laptop: their press is a new comment, nothing refused or lost', async () => {
  await mount();
  await holdGlobal(WORDS);
  await type(popoverBox()!, OTHER);
  await landAll();
  await waitFor(() => expect(listedCards(WORDS)).toBe(1));
  // Removed on Laptop (its Remove): the window lists it no more, and a write of it would be refused.
  const first = idOf(0);
  laptopStore.delete(first);
  closed.add(first);
  await act(async () => relist());
  await waitFor(() => expect(listedCards(WORDS)).toBe(0));
  expect(popoverBox()?.value).toBe(OTHER);
  online = true;
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(posts.length).toBe(2);
  expect(idOf(1)).not.toBe(first);
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
  await waitFor(() => expect(listedCards(OTHER)).toBe(1));
  expect(host!.querySelector('.ib-view-error')).toBeNull();
});

test.skipIf(!hasDom)('file-level comment held, other words pressed in its box and refused at once: the box keeps them, with why', async () => {
  await mount();
  await holdGlobal(WORDS);
  await type(popoverBox()!, OTHER);
  online = true;
  refuseNow = true;
  await press(popoverBox()!);
  await waitFor(() => expect(host!.querySelector('.ib-view-error')).not.toBeNull());
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(2);
});

test.skipIf(!hasDom)('file-level comment held, its box closed, Global comment again: the box shows it and is still its own, so other words pressed there replace it and one comment lands', async () => {
  await mount();
  await holdGlobal(WORDS);
  await closeBox();
  await openGlobal();
  expect(popoverBox()!.value).toBe(WORDS);
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(2);
  expect(idOf(1)).toBe(idOf(0));
  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
});

/** Other words typed in the held comment's box, closed unpressed, the file closed and opened: the box shows them. */
async function changedClosedReopened() {
  await holdGlobal(WORDS);
  await type(popoverBox()!, OTHER);
  await closeBox();
  await closeAndOpen();
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  // A boolean, not the two elements: a failed try would print both whole trees (it waits for the box's own focus).
  await waitFor(() => expect(document.activeElement === popoverBox()).toBe(true));
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(2);
  expect(idOf(1)).toBe(idOf(0));
  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
}

test.skipIf(!hasDom)('other words typed in a held comment\'s box, closed unpressed, the file closed and opened: the box shows them, is its own, and their press replaces it', async () => {
  await mount();
  await changedClosedReopened();
});

test.skipIf(!hasDom)("file-level comment held, a closed tab's words on the same thing: the box has only those, and each is saved once", async () => {
  await mount();
  await holdGlobal(WORDS);
  await closeBox();
  const [[key, held]] = keptCommentDrafts('inbox-file:').boxes as [[string, StoredCommentDraft]];
  commentBoxDrafts.set(key, joinDrafts(held, { text: OTHER, images: [], mark: { ids: ['theirs.1'], over: [] } }));
  await closeAndOpen();
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  await press(popoverBox()!);
  await waitFor(() => expect(posts.length).toBe(2));
  await landAll();
  await waitFor(() => expect(laptopWords()).toEqual(['Five is fine.', WORDS, OTHER].sort()));
});

test.skipIf(!hasDom)('threads side by side: another pane never takes this pane\'s box as its held comment\'s own', async () => {
  // The same file open in a pane beside it, there first (so it hears each focus first).
  if (linked) rememberMachine([M1, DOC.id, ...laptopStore.keys()], LAPTOP_ID);
  const beside = document.createElement('div');
  beside.className = 'pn-inbox';
  document.body.appendChild(beside);
  const besideRoot = createRoot(beside);
  await act(async () => besideRoot.render(<Pane />));
  try {
    await mount();
    await changedClosedReopened();
  } finally {
    await act(async () => besideRoot.unmount());
    beside.remove();
  }
});

/** As on a touch screen: the comment boxes opened while `run` runs never take focus. */
async function withoutFocus(run: () => Promise<void>) {
  const proto = HTMLTextAreaElement.prototype as unknown as Record<string, unknown>;
  const had = Object.getOwnPropertyDescriptor(proto, 'focus');
  Object.defineProperty(proto, 'focus', { value: noop, configurable: true, writable: true });
  try {
    await run();
  } finally {
    if (had) Object.defineProperty(proto, 'focus', had);
    else delete proto.focus;
  }
}
/** A tap on the open comment box's Save (a touch: the press, then the click), its text never touched. */
async function tapSave() {
  const save = [...document.querySelectorAll<HTMLButtonElement>('[data-comment-popover] button')].find((b) => /^(Save|Add)$/.test(b.textContent?.trim() ?? ''))!;
  const Ctor = (globalThis as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent;
  await act(async () => {
    save.dispatchEvent(new Ctor('pointerdown', { bubbles: true, cancelable: true, button: 0, ...(Ctor !== MouseEvent ? { pointerId: 1, pointerType: 'touch' } : {}) } as MouseEventInit));
    save.click();
  });
  await settle();
  await settle();
}

test.skipIf(!hasDom)('on a touch screen: a held comment\'s own box on selected words changed, closed, opened again without focus and its Save tapped: the words replace it and one comment lands', async () => {
  const phrase = 'Partial refunds stay out of v1.';
  await mount();
  await commentOnPhrase(phrase);
  await type(popoverBox()!, WORDS);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
  await type(popoverBox()!, OTHER);
  await closeBox();
  await withoutFocus(async () => {
    await commentOnPhrase(phrase);
    await settle();
    expect(popoverBox()!.value).toBe(OTHER);
    await tapSave();
  });
  expect(posts.length).toBe(2);
  expect(idOf(1)).toBe(idOf(0));
  await landAll();
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
});

// The box the pane puts back after a held press is the held comment's own as it opens, focused or not: once the
// comment lands it closes and the comment is listed once; tapped again unchanged before then, it is the same write.
for (const before of ['nothing', 'its Save tapped again unchanged'] as const) {
  test.skipIf(!hasDom)(`on a touch screen: a file-level comment held, its box put back never focused (${before}); it lands: the box closes and it is listed once`, async () => {
    await mount();
    await withoutFocus(async () => {
      await openGlobal();
      await type(popoverBox()!, WORDS);
      await tapSave();
      await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
      expect(posts.length).toBe(1);
      if (before === 'its Save tapped again unchanged') {
        await tapSave();
        await waitFor(() => expect(popoverBox()?.value).toBe(WORDS));
        expect(posts.length).toBe(2);
        expect(keyOf(1)).toBe(keyOf(0));
      }
      await landAll();
      await waitFor(() => expect(popoverBox() === null).toBe(true));
    });
    expect(queued.size).toBe(1);
    expect(laptopWords()).toEqual(['Five is fine.', WORDS].sort());
    await waitFor(() => expect(listedCards(WORDS)).toBe(1));
  });
}

// Whether another box took focus meanwhile (before or after the landing) is not seen, so it changes nothing.
for (const between of ['no other box', 'another box focused before it lands', 'another box focused after it lands'] as const) {
  test.skipIf(!hasDom)(`file-level comment held, its box closed, it lands (${between}): Global comment shows its words, and pressed unchanged it is that comment written again with the same words, one comment`, async () => {
    await mount();
    await holdGlobal(WORDS);
    await closeBox();
    const another = async () => {
      await commentOnPhrase('Partial refunds stay out of v1.');
      await act(async () => popoverBox()!.focus());
      await closeBox();
    };
    if (between === 'another box focused before it lands') await another();
    await landAll();
    await waitFor(() => expect(listedCards(WORDS)).toBe(1));
    if (between === 'another box focused after it lands') await another();
    await openGlobal();
    expect(popoverBox()!.value).toBe(WORDS);
    await waitFor(() => expect(document.activeElement === popoverBox()).toBe(true));
    online = true;
    await press(popoverBox()!);
    await waitFor(() => expect(popoverBox()).toBeNull());
    expect(posts.length).toBe(2);
    expect(idOf(1)).toBe(idOf(0));
    expect(laptopWords()).toEqual(['Five is fine.', WORDS].sort());
    await waitFor(() => expect(listedCards(WORDS)).toBe(1));
  });
}

test.skipIf(!hasDom)('file-level comment held, its box closed; a box on selected words opened again holding its own other words, emptied and closed: it never took the held comment\'s place, so Global comment is still its own', async () => {
  const phrase = 'Partial refunds stay out of v1.';
  await mount();
  await holdGlobal(WORDS);
  await closeBox();
  await commentOnPhrase(phrase);
  await type(popoverBox()!, THIRD);
  await closeBox();
  await emptyKept(() => commentOnPhrase(phrase), THIRD);
  await openGlobal();
  expect(popoverBox()!.value).toBe(WORDS);
  await type(popoverBox()!, OTHER);
  await press(popoverBox()!);
  await waitFor(() => expect(popoverBox()?.value).toBe(OTHER));
  expect(posts.length).toBe(2);
  expect(idOf(1)).toBe(idOf(0));
  await landAll();
  await waitFor(() => expect(popoverBox()).toBeNull());
  expect(laptopWords()).toEqual(['Five is fine.', OTHER].sort());
});

const EIGHT = 'Make it eight for big accounts.';
const TEN = 'Make it ten for big accounts.';
const heldEdits = () => heldComments(fileDraftKey(DOC.id, 'current')).filter((one) => one.row.on === `edit:${EARLIER.id}`);
test.skipIf(!hasDom)('an edit held, then another edit of it held: one held edit, the newer; after a reload the box has its words; both landed, a reload opens no edit box', async () => {
  await mount();
  await startEdit();
  await type(editBox()!, EIGHT);
  await press(editBox()!);
  await waitFor(() => expect(editBox()?.value).toBe(EIGHT));
  await type(editBox()!, TEN);
  await press(editBox()!);
  await waitFor(() => expect(editBox()?.value).toBe(TEN));
  expect(posts.length).toBe(2);
  expect(keyOf(1)).not.toBe(keyOf(0));
  expect(heldEdits().map((one) => one.row.text)).toEqual([TEN]);

  await reload();
  await waitFor(() => expect(editBox()?.value).toBe(TEN));
  expect(posts.length).toBe(2);
  // Laptop takes both in order (one queue per machine): its comment says the newer words.
  await landAll();
  expect(laptopWords()).toEqual([TEN]);
  await reload();
  await settle(60);
  expect(editBox()?.value ?? null).toBeNull();
  expect(listedCards(TEN)).toBe(1);
  expect(heldEdits().map((one) => one.row.text)).toEqual([]);
  expect(posts.length).toBe(2);
});

test.skipIf(!hasDom)('an edit held, then Laptop back and another edit of it saved at once: the held edit waits no more', async () => {
  await mount();
  await startEdit();
  await type(editBox()!, EIGHT);
  await press(editBox()!);
  await waitFor(() => expect(editBox()?.value).toBe(EIGHT));
  await reload();
  await waitFor(() => expect(editBox()?.value).toBe(EIGHT));
  online = true;
  await type(editBox()!, TEN);
  await press(editBox()!);
  await waitFor(() => expect(editBox()?.value ?? null).toBeNull());
  expect(heldEdits().map((one) => one.row.text)).toEqual([]);
  await reload();
  await settle(60);
  expect(editBox()?.value ?? null).toBeNull();
});

const partBox = () => host!.querySelector<HTMLTextAreaElement>('[data-diagram-composer] textarea');
test.skipIf(!hasDom)('a diagram part\'s comment held: as before (not covered): it is not kept as a held file comment', async () => {
  text = `${MARKDOWN}\n${FLOW}`;
  await mount();
  await waitFor(() => expect(host!.querySelector('[id$="-flowchart-D-1"]')).not.toBeNull());
  const node = host!.querySelector('[id$="-flowchart-D-1"]')!;
  const Ctor = (globalThis as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent;
  const fire = (kind: string) =>
    node.dispatchEvent(new Ctor(kind, { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 0, ...(Ctor !== MouseEvent ? { pointerId: 1 } : {}) } as MouseEventInit));
  await act(async () => {
    fire('pointerdown');
    fire('pointerup');
  });
  await waitFor(() => expect(partBox()).not.toBeNull());
  await type(partBox()!, WORDS);
  await press(partBox()!);
  expect(posts.length).toBe(1);
  expect((posts[0]!.annotation as { diagramAnchor?: unknown }).diagramAnchor).toBeDefined();
  expect(heldComments(fileDraftKey(DOC.id, 'current')).filter((one) => one.row.on !== undefined).map((one) => one.row.on)).toEqual([]);
});
