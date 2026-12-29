/**
 * A comment on a picture or a film in a linked computer's thread (Laptop), held in this Inbox's outbox (`202`) until
 * Laptop's Inbox confirms it. The words stay in the comment box under the held status. Identity follows content: a
 * press whose row holds exactly what was sent is that write again (its id and idempotency key: the outbox answers the
 * entry it has, so Laptop can never get it twice); a press that differs in any way is a new comment, as without a
 * link. The remembered write is forgotten only when it lands or is refused, never on a failure to reach this Inbox.
 * Nothing is sent that the person did not press: reopening the file or reloading the window sends nothing.
 *
 * Failures to catch: a press again (after a reload, a network error or a 5xx too) queuing a second write; a different
 * comment replacing a held one on Laptop; one comment's landing or refusal emptying or forgetting another; anything
 * sent on a reopen or a reload; a film's frame stripped; words lost when the file closed or the window reloaded;
 * words emptied by hand coming back; a refusal said nowhere or twice; a normal save or a real error otherwise than
 * before; the thread header on a file comment that is not a picture's or a film's own row.
 *
 * Driven through the real ThreadPane with an open picture or film. fetch (and the upload XHR) stand in for this
 * Inbox and its outbox (one entry per key, a known key answered as the real route answers it) and for Laptop (one
 * comment per id); no Inbox server. DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { inboxApi, type MachineView, type OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { threadOutbox } from './machines';
import { clearFileDrafts, fileDraftKey } from './fileCommentDrafts';
import { INBOX_FILE_SOURCE } from './fileSource';
import { clearHeldComments, forgetHeldCommentsInMemory, heldComments } from './heldComments';
import { INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from '@plannotator/core/server-session';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}S`;
const PROJECT: InboxProject = { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const M1 = 'msg_01KHELDDURABLE0000000001';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const GONE = 'That file is gone on Laptop.';
const REFUSED = `Not delivered: ${GONE}`;
const FRAME = '/tmp/plannotator-markups/harbor-frame.jpg';
const IMAGE: InboxAttachmentState = {
  id: 'att_01KHELDDURABLE00000000IMG',
  message_id: M1,
  path: '/work/fern-api/harbor.png',
  named_path: null,
  name: 'harbor.png',
  kind: 'image',
  sent_sha256: 'a'.repeat(64),
  size: 68,
  sent_at: '2026-11-20T10:15:00.000Z',
  sent_mtime: '2026-11-20T10:15:00.000Z',
  media_type: 'image/png',
  width: 1,
  height: 1,
  current: { sha256: 'a'.repeat(64), size: 68, mtime: '2026-11-20T10:15:00.000Z' },
  changed_since_sent: false,
  unavailable: null,
};
const FILM: InboxAttachmentState = {
  ...IMAGE,
  id: 'att_01KHELDDURABLE0000000FILM',
  path: '/work/fern-api/harbor-walkthrough.mp4',
  name: 'harbor-walkthrough.mp4',
  kind: 'video',
  media_type: 'video/mp4',
  duration_ms: 90_000,
  width: 1280,
  height: 720,
};
const FILE = fileDraftKey(IMAGE.id, 'current');
const FILM_FILE = fileDraftKey(FILM.id, 'current');
/** The file the thread has open. */
let openId = IMAGE.id;
const laptop = (): MachineView => ({ id: LAPTOP_ID, name: 'Laptop', self: false, state: 'online', since: '2026-11-20T10:00:00.000Z', reason: null, version: '0.29.7', address: null, both_ways: true, waiting: 0, message_deletions: true });

const thread: InboxThread = {
  thread_id: M1,
  project: PROJECT,
  subject: 'Harbor client',
  thread_name: null,
  resolved_at: null,
  messages: [
    {
      id: M1,
      project_id: PROJECT.id,
      thread_id: M1,
      reply_to: null,
      author: AGENT,
      subject: 'Harbor client',
      body: 'The harbor chart for review.',
      created_at: '2026-11-20T10:15:00.000Z',
      resolved_at: null,
      idempotency_key: null,
      wakes: true,
      attachments: [IMAGE, FILM],
    } as InboxMessageWire,
  ],
};

/** What Laptop's Inbox keeps for a comment (`annotation`: as posted). */
const recordOf = (annotation: Record<string, unknown>): InboxAnnotationRecord => ({
  id: String(annotation.id),
  project_id: PROJECT.id,
  thread_id: M1,
  message_id: M1,
  attachment_id: openId,
  path: openId === FILM.id ? FILM.path : IMAGE.path,
  version: 'current',
  annotation,
  created_at: '2026-11-20T11:00:00.000Z',
  updated_at: '2026-11-20T11:00:00.000Z',
  removed_at: null,
  sent_reply_id: null,
});

/** This Inbox's outbox: one entry per idempotency key (the body as first sent, the thread the window named). */
let queued = new Map<string, { annotation: Record<string, unknown>; thread: string | null }>();
/** How each entry stands (absent: queued), and what Laptop answered it. */
let states = new Map<string, OutboxView['state']>();
let answers = new Map<string, { status: number; body: Record<string, unknown> }>();
/** Laptop's comments, one per id: a write of an id it has replaces it (store.saveAnnotation upserts by id). */
let laptopStore = new Map<string, InboxAnnotationRecord>();
/** Every comment POST, in order (a press again of the same write is a POST that queues nothing). */
let posts: { url: string; body: Record<string, unknown> }[] = [];
/**
 * How a new write fares: held (`202`), taken or refused at once by Laptop, this Inbox not reached (offline, a 5xx), or
 * refused by this Inbox before its outbox (`stale`: it restarted while the page stayed open).
 */
let next: 'held' | 'taken' | { refused: string } | 'offline' | 'restarting' | 'stale' = 'held';
/** Set: a comment's save waits here before it is answered. */
let slow: Promise<void> | null = null;

const annotationOf = (key: string) => queued.get(key)!.annotation;
const deliver = (key: string) => {
  const record = recordOf(annotationOf(key));
  laptopStore.set(record.id, record);
  states.set(key, 'delivered');
  answers.set(key, { status: 200, body: { annotation: record } });
};
const refuse = (key: string, words = GONE, status = 409) => {
  states.set(key, 'refused');
  answers.set(key, { status, body: { error: words } });
};
const entry = (key: string): OutboxView => {
  const state = states.get(key) ?? 'queued';
  const settled = state !== 'queued';
  return {
    key,
    machine: LAPTOP_ID,
    route: 'annotations',
    thread: queued.get(key)!.thread,
    state,
    queued_at: '2026-11-20T10:50:00.000Z',
    settled_at: settled ? '2026-11-20T11:00:00.000Z' : null,
    status: answers.get(key)?.status ?? null,
    answer: answers.get(key)?.body ?? null,
    notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
    dismissed: false,
  };
};
/** The ids and words of Laptop's comments. */
const laptopComments = () => laptopStore.size;
const laptopWords = () => [...laptopStore.values()].map((record) => String(record.annotation.text)).sort();
const keyOf = (n: number) => String(posts[n]!.body.idempotency_key);
const idOf = (n: number) => String((posts[n]!.body.annotation as { id: string }).id);

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedXhr: typeof XMLHttpRequest;
let uploads = 0;
/** Frames kept on Laptop, where its agent reads them (POST /markups there; a copy is posted here too). */
let markupPosts = 0;
/** Set: an upload waits here, unanswered, until the test lets it finish. */
let parked: (() => void)[] | null = null;
const restores: (() => void)[] = [];
function stub(target: object, key: string, descriptor: PropertyDescriptor) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  restores.push(() => (previous ? Object.defineProperty(target, key, previous) : delete (target as Record<string, unknown>)[key]));
}

/** The upload of a file added to the comment (an XHR), answered at once. */
class FakeXhr {
  status = 0;
  responseText = '';
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open() {}
  setRequestHeader() {}
  abort() {}
  send(file: File) {
    uploads += 1;
    const upload = { upload_id: `upl_01KHELDDURABLE000000000${uploads}`, name: file?.name ?? 'notes.txt', size: 5, kind: 'text', sha256: String(uploads).repeat(64).slice(0, 64), created_at: '2026-11-20T10:40:00.000Z' };
    const done = () => {
      this.status = 200;
      this.responseText = JSON.stringify({ upload });
      this.onload?.();
    };
    if (parked) parked.push(done);
    else setTimeout(done, 0);
  }
}

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  clearFileDrafts();
  clearHeldComments();
  queued = new Map();
  states = new Map();
  answers = new Map();
  laptopStore = new Map();
  posts = [];
  next = 'held';
  slow = null;
  uploads = 0;
  markupPosts = 0;
  parked = null;
  openId = IMAGE.id;
  savedFetch = globalThis.fetch;
  savedXhr = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  // happy-dom's film keeps no time and draws no frame: a field stands in for the time, a tiny JPEG for the frame.
  stub(HTMLMediaElement.prototype, 'pause', { value: () => {}, writable: true });
  stub(HTMLMediaElement.prototype, 'currentTime', {
    get(this: { _t?: number }) {
      return this._t ?? 0;
    },
    set(this: { _t?: number }, value: number) {
      this._t = value;
    },
  });
  stub(HTMLVideoElement.prototype, 'videoWidth', { get: () => 1280 });
  stub(HTMLVideoElement.prototype, 'videoHeight', { get: () => 720 });
  stub(HTMLCanvasElement.prototype, 'getContext', { value: () => ({ drawImage: () => {} }), writable: true });
  stub(HTMLCanvasElement.prototype, 'toBlob', { value: (cb: (blob: Blob) => void, type: string) => cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type })), writable: true });
  stub(URL, 'createObjectURL', { value: () => 'blob:frame', writable: true });
  stub(URL, 'revokeObjectURL', { value: () => {}, writable: true });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/annotations')) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body });
      if (slow) await slow;
      if (next === 'offline') throw new TypeError('Failed to fetch');
      if (next === 'restarting') return Response.json({ error: 'The Inbox is starting.' }, { status: 503 });
      if (next === 'stale') return Response.json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), { status: 409 });
      const annotation = body.annotation as Record<string, unknown>;
      // This computer's own file: saved here at once, no key.
      if (typeof body.idempotency_key !== 'string') return Response.json({ annotation: recordOf(annotation) });
      const key = body.idempotency_key;
      // Rule 1: a key already queued answers the entry it made and queues nothing.
      if (!queued.has(key)) {
        queued.set(key, { annotation, thread: new Headers(init.headers).get('X-Plannotator-Thread') });
        if (next === 'taken') deliver(key);
        else if (typeof next === 'object') refuse(key, next.refused, 422);
      }
      // As the route answers (inbox-machines.ts outboxAnswer): Laptop's own answer once settled, else 202 and the entry,
      // each saying how the outbox holds it.
      const settled = answers.get(key);
      const headers = { 'X-Plannotator-Outbox': entry(key).state };
      if (settled) return Response.json(settled.body, { status: settled.status, headers });
      return Response.json({ outbox: entry(key), machine: laptop() }, { status: 202, headers });
    }
    if (init?.method === 'POST' && url.includes('/markups') && (!url.includes('/api/inbox/m/') || ++markupPosts)) return Response.json({ path: FRAME, name: 'harbor-frame.jpg', url: '/api/inbox/markups/harbor-frame.jpg' });
    if (init?.method === 'POST') return Response.json({});
    if (url.includes(`/threads/${M1}`) && !url.includes('/attachments') && !url.includes('/sessions')) return Response.json({ serverSession: 's', thread, cursor: 1 });
    if (url.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [IMAGE, FILM], annotations: [...laptopStore.values()] });
    if (url.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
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
  globalThis.fetch = savedFetch;
  globalThis.XMLHttpRequest = savedXhr;
  for (const restore of restores.splice(0).reverse()) restore();
  resetMachineRoutes();
  clearFileDrafts();
  clearHeldComments();
});

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });

let outbox: ReadonlyMap<string, OutboxView> = new Map();
let open = true;
const pane = () => (
  <ThreadPane
    thread={thread}
    machine={laptop()}
    outbox={threadOutbox(outbox, thread)}
    outboxAll={outbox}
    sent={{ at: '2026-11-20T10:20:00.000Z', checked_at: null }}
    onQuestions={() => {}}
    onChanged={async () => {}}
    onClose={() => {}}
    file={open ? { id: openId, version: 'current', focus: null, view: 'full' } : null}
    onOpenFile={() => {}}
    onOpenGuide={() => {}}
  />
);

/** The window opens on the thread (as after a reload: Laptop's ids learned, the thread read, the outbox read whole). */
async function mount(read: ReadonlyMap<string, OutboxView> = new Map()) {
  rememberMachine([M1, IMAGE.id, FILM.id], LAPTOP_ID);
  await inboxApi.thread(M1).catch(() => null);
  outbox = read;
  open = true;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(pane());
  });
  await settle();
  await settle();
}

/** A reload: the window and its memory go (sessionStorage stays), and it opens again. */
async function reload() {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  clearFileDrafts();
  forgetHeldCommentsInMemory();
  resetMachineRoutes();
  // The outbox read whole: the entries still waiting and the notices.
  const read = new Map([...queued.keys()].filter((key) => states.get(key) !== 'delivered').map((key) => [key, entry(key)] as const));
  await mount(read);
}

/** An outbox frame: every key as it stands now. */
async function frame() {
  outbox = new Map([...queued.keys()].map((key) => [key, entry(key)] as const));
  await act(async () => root!.render(pane()));
  await settle();
}
/** Laptop takes what waits, in order (one queue per machine). */
const landAll = async () => {
  for (const key of queued.keys()) if (!states.has(key)) deliver(key);
  await frame();
};
const refuseAll = async () => {
  for (const key of queued.keys()) if (!states.has(key)) refuse(key);
  await frame();
};
const showFile = async (shown: boolean) => {
  open = shown;
  await act(async () => root!.render(pane()));
  await settle();
  await settle();
};

const box = () => document.querySelector<HTMLTextAreaElement>('[data-image-composer] textarea');
const typeInto = async (value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(box()!, value);
    box()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};
const press = async () => {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-image-comment-save], [data-video-comment-save]')!.click());
  await settle();
};
const attach = async (name: string) => {
  const input = document.querySelector<HTMLInputElement>('[data-image-composer] input[type="file"][data-comment-attach]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['notes'], name, { type: 'text/plain' })] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await settle();
};
const tiles = () => document.querySelectorAll('[data-image-composer] [data-comment-files] [data-compose-file]').length;
/** The film plays on to `seconds`. */
const playTo = async (seconds: number) => {
  const video = document.querySelector<HTMLVideoElement>('video[data-video-player]')!;
  video.currentTime = seconds;
  await act(async () => video.dispatchEvent(new Event('timeupdate', { bubbles: true })));
};

const having = (selector: string, words: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(words));
/** How many times the page says these words (the innermost element only). */
const said = (words: string) => having('body *', words).filter((el) => ![...el.children].some((child) => child.textContent?.includes(words))).filter((el) => !el.closest('.ib-sr')).length;
const statusWith = (words: string) => having('.ib-delivered[data-outbox-line]', words).filter((el) => !el.closest('.ib-error, [role="alert"]')).length;
/** The comment as the file's pane lists it (its text on the page, outside the comment box). */
const listed = (words: string) => having('[data-attachment-pane] *', words).filter((el) => el.children.length === 0 && !el.closest('[data-image-composer]')).length > 0;

const WORDS = 'The legend is cut off.';
const OTHER = 'The axis labels overlap.';

test.skipIf(!hasDom)('held: the words stay under the status; a press again is the same write; once Laptop takes it, it is listed once and nothing waits', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  expect(posts.length).toBe(1);
  expect(box()!.value).toBe(WORDS);
  expect(statusWith(SENDING)).toBe(1);
  // The thread is named to this Inbox, so a refusal there can be shown in it.
  expect(queued.get(keyOf(0))!.thread).toBe(M1);
  await press();
  await press();
  expect(posts.length).toBe(3);
  expect(new Set(posts.map((_, n) => keyOf(n))).size).toBe(1);
  expect(queued.size).toBe(1);
  expect(statusWith(SENDING)).toBe(1);

  await landAll();
  expect(statusWith(SENDING)).toBe(0);
  expect(listed(WORDS)).toBe(true);
  expect(box()!.value).toBe('');
  expect(heldComments(FILE).length).toBe(0);
  expect(laptopComments()).toBe(1);
});

const notSaved = (words: string) => listed(words) && document.querySelector('[data-attachment-pane] [data-comment-not-saved]') !== null;
const tryAgain = async () => {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-attachment-pane] [data-comment-try-again]')!.click());
  await settle();
};

test.skipIf(!hasDom)('refused with the box open: the comment is listed as not saved, the refusal is said once, and trying again saves it', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await refuseAll();
  expect(box()!.value).toBe('');
  expect(said(REFUSED)).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(notSaved(WORDS)).toBe(true);
  expect(heldComments(FILE).length).toBe(0);
  next = 'taken';
  await tryAgain();
  expect(keyOf(1)).not.toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));
  expect(notSaved(WORDS)).toBe(false);
  expect(laptopWords()).toEqual([WORDS]);
});

test.skipIf(!hasDom)('held, the file closed, then refused: the thread says so once, and the words and the file are back when it opens again', async () => {
  await mount();
  await typeInto(WORDS);
  await attach('notes.txt');
  expect(tiles()).toBe(1);
  await press();
  expect(tiles()).toBe(1);
  await showFile(false);
  expect(box()).toBe(null);
  await refuseAll();
  expect(said(REFUSED)).toBe(1);
  await showFile(true);
  expect(box()!.value).toBe(WORDS);
  expect(tiles()).toBe(1);
  expect(said(REFUSED)).toBe(1);
  expect(posts.length).toBe(1);
});

test.skipIf(!hasDom)('held, the file closed, then taken: opening it again shows the comment listed and an empty box, and sends nothing', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await showFile(false);
  await landAll();
  // The thread reads its files again (as on Laptop's event of it, or the window's focus).
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();
  await showFile(true);
  expect(box()!.value).toBe('');
  expect(listed(WORDS)).toBe(true);
  expect(heldComments(FILE).length).toBe(0);
  expect(laptopComments()).toBe(1);
  expect(posts.length).toBe(1);
});

test.skipIf(!hasDom)('held, then a reload: the words and the file are back, nothing is sent until a press, which is the same write; once taken the box empties', async () => {
  await mount();
  await typeInto(WORDS);
  await attach('notes.txt');
  await press();
  await reload();
  expect(box()!.value).toBe(WORDS);
  expect(tiles()).toBe(1);
  expect(posts.length).toBe(1);
  await press();
  expect(posts.length).toBe(2);
  expect(keyOf(1)).toBe(keyOf(0));
  expect(queued.size).toBe(1);
  expect(statusWith(SENDING)).toBe(1);
  await landAll();
  expect(statusWith(SENDING)).toBe(0);
  expect(box()!.value).toBe('');
  expect(listed(WORDS)).toBe(true);
  expect(laptopComments()).toBe(1);
});

/** Words and file A held, then file B still uploading as it lands (the box open, or the file closed meanwhile). */
for (const closed of [false, true]) {
  test.skipIf(!hasDom)(`words and a file held, another still uploading as it lands${closed ? ' (the file closed)' : ''}: the words and the first file go, the other stays and finishes`, async () => {
    await mount();
    await typeInto(WORDS);
    await attach('a.txt');
    await press();
    parked = [];
    await attach('b.txt');
    if (closed) await showFile(false);
    await landAll();
    expect(laptopComments()).toBe(1);
    const finish = parked.splice(0);
    parked = null;
    await act(async () => finish.forEach((done) => done()));
    if (closed) {
      // The thread reads its files again (as on Laptop's event of it, or the window's focus).
      await act(async () => window.dispatchEvent(new Event('focus')));
      await settle();
      await showFile(true);
    }
    await settle();
    expect(box()!.value).toBe('');
    expect(tiles()).toBe(1);
    await typeInto(OTHER);
    await press();
    const images = (posts.at(-1)!.body.annotation as { images?: { path: string }[] }).images ?? [];
    expect(images.map((image) => image.path.split('/')[0])).toEqual(['upl_01KHELDDURABLE0000000002']);
  });
}

/** A page URL, so the picture's route parses (at about:blank happy-dom fails it, and Mark up is off). */
function pageUrl() {
  const happy = (globalThis as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  const was = location.href;
  happy.setURL('http://127.0.0.1:4100/');
  restores.push(() => happy.setURL(was));
}

/** The drawing screen can draw: happy-dom has no Path2D and no pointer capture; its 2D context draws nothing. */
function drawable() {
  const ctx = new Proxy({}, { get: () => () => {} });
  stub(HTMLCanvasElement.prototype, 'getContext', { value: () => ctx, writable: true });
  stub(Element.prototype, 'setPointerCapture', { value: () => {}, writable: true });
  stub(globalThis, 'Path2D', { value: class {}, writable: true });
}

/** Draw one stroke on the drawing screen and press its ✓ (the drawing goes as its own comment). */
async function drawAndCheck() {
  drawable();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-image-composer] [data-markup-open]')!.click());
  await settle();
  const stage = document.querySelector('[data-pn-image-annotator-stage]')!;
  await act(async () => stage.querySelector('img')!.dispatchEvent(new Event('load')));
  const canvas = stage.querySelector('canvas')!;
  const at = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
  await act(async () => at('pointerdown', 10, 10));
  await act(async () => at('pointermove', 40, 30));
  await act(async () => at('pointerup', 40, 30));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-pn-image-annotator-toolbar] button[title^="Save"]')!.click());
  await settle();
}

test.skipIf(!hasDom)('a file in the box, no words, a drawing checked and held: once it lands the file is still in the box (it never went)', async () => {
  pageUrl();
  await mount();
  await attach('notes.txt');
  await drawAndCheck();
  expect(posts.length).toBe(1);
  expect((posts[0]!.body.annotation as { images?: { path: string }[] }).images?.length).toBe(1);
  expect(tiles()).toBe(1);
  await landAll();
  expect(laptopComments()).toBe(1);
  expect(tiles()).toBe(1);
  expect(heldComments(FILE).length).toBe(0);
});

test.skipIf(!hasDom)('the same with the file closed while it was held: opened again, the drawing is gone (it landed) and the file is still there', async () => {
  pageUrl();
  await mount();
  await attach('notes.txt');
  await drawAndCheck();
  await showFile(false);
  await landAll();
  // The thread reads its files again (as on Laptop's event of it, or the window's focus).
  await act(async () => window.dispatchEvent(new Event('focus')));
  await settle();
  await showFile(true);
  expect(tiles()).toBe(1);
  expect(document.querySelector('[data-image-composer] [data-markup-open]')!.getAttribute('aria-label')).toBe('Mark up');
  expect(posts.length).toBe(1);
});

test.skipIf(!hasDom)('a note onto a listed drawing, held: as before (no edit box opens in the comments, nothing kept as a file comment)', async () => {
  pageUrl();
  next = 'taken';
  await mount();
  await drawAndCheck();
  expect(posts.length).toBe(1);
  expect(laptopComments()).toBe(1);
  next = 'held';
  await typeInto(WORDS);
  await press();
  expect(posts.length).toBe(2);
  expect(idOf(1)).toBe(idOf(0));
  expect(heldComments(FILE).filter((one) => one.row.on !== undefined).map((one) => one.row.on)).toEqual([]);
  expect(document.querySelectorAll('[data-attachment-pane] [data-annotation-id] textarea').length).toBe(0);
});

test.skipIf(!hasDom)('held, the window reloaded, refused meanwhile: the words are back in the box, the refusal is said once, nothing is sent', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  for (const key of queued.keys()) refuse(key);
  await reload();
  expect(box()!.value).toBe(WORDS);
  expect(said(REFUSED)).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(posts.length).toBe(1);
});

test.skipIf(!hasDom)('taken while the window was away: after the reload it is listed, the box is empty and nothing is sent', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  for (const key of queued.keys()) deliver(key);
  await reload();
  expect(box()!.value).toBe('');
  expect(listed(WORDS)).toBe(true);
  expect(posts.length).toBe(1);
  expect(heldComments(FILE).length).toBe(0);
});

test.skipIf(!hasDom)('taken, then removed on Laptop while the file was closed: reopening and reloading send nothing', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await showFile(false);
  for (const key of queued.keys()) deliver(key);
  laptopStore.clear();
  await showFile(true);
  expect(posts.length).toBe(1);
  await reload();
  expect(posts.length).toBe(1);
  expect(laptopComments()).toBe(0);
});

test.skipIf(!hasDom)('held, then a trailing space or new line typed: the words sent are the same, so a press again is the same write', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await typeInto(`${WORDS} \n`);
  await press();
  expect(keyOf(1)).toBe(keyOf(0));
  expect(idOf(1)).toBe(idOf(0));
  expect(queued.size).toBe(1);
  await landAll();
  expect(laptopComments()).toBe(1);
  expect(box()!.value).toBe('');
});

test.skipIf(!hasDom)('held, then a different comment pressed: a new comment, and both land (neither replaces the other)', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  // Read as sent: the box emptied by hand, another comment written.
  await typeInto('');
  await typeInto(OTHER);
  await press();
  expect(posts.length).toBe(2);
  expect(idOf(1)).not.toBe(idOf(0));
  expect(keyOf(1)).not.toBe(keyOf(0));
  await landAll();
  expect(laptopWords()).toEqual([OTHER, WORDS].sort());
});

test.skipIf(!hasDom)('edited while held, then pressed: a new comment; the first landing neither empties the box nor forgets the second', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await typeInto(`${WORDS} And the scale.`);
  await press();
  expect(idOf(1)).not.toBe(idOf(0));
  // Laptop takes the first only.
  deliver(keyOf(0));
  await frame();
  expect(box()!.value).toBe(`${WORDS} And the scale.`);
  expect(heldComments(FILE).map((one) => one.key)).toEqual([keyOf(1)]);
  expect(statusWith(SENDING)).toBe(1);
  // A press again of the second is still its own write.
  await press();
  expect(keyOf(2)).toBe(keyOf(1));
  expect(queued.size).toBe(2);
  // Refused: it is listed as not saved, said once; the first is listed.
  refuse(keyOf(1));
  await frame();
  expect(box()!.value).toBe('');
  expect(notSaved(`${WORDS} And the scale.`)).toBe(true);
  expect(said(REFUSED)).toBe(1);
  expect(listed(WORDS)).toBe(true);
});

test.skipIf(!hasDom)('two held comments: a refusal of one leaves the other remembered, and its press again is its own write', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await typeInto(OTHER);
  await press();
  refuse(keyOf(0));
  await frame();
  expect(heldComments(FILE).map((one) => one.key)).toEqual([keyOf(1)]);
  expect(box()!.value).toBe(OTHER);
  await press();
  expect(keyOf(2)).toBe(keyOf(1));
  expect(queued.size).toBe(2);
});

test.skipIf(!hasDom)('held, then this Inbox not reached (offline, restarting): a press again after it is back is still the same write', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  next = 'offline';
  await press();
  next = 'restarting';
  await press();
  expect(heldComments(FILE).map((one) => one.key)).toEqual([keyOf(0)]);
  next = 'held';
  await press();
  expect(posts.length).toBe(4);
  expect(keyOf(3)).toBe(keyOf(0));
  expect(idOf(3)).toBe(idOf(0));
  expect(queued.size).toBe(1);
  expect(statusWith(SENDING)).toBe(1);
});

test.skipIf(!hasDom)("held, then this Inbox refuses a press before its outbox (the page out of date): the write still waits there, so the next press is the same write", async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  next = 'stale';
  await press();
  expect(heldComments(FILE).map((one) => one.key)).toEqual([keyOf(0)]);
  next = 'held';
  await reload();
  expect(box()!.value).toBe(WORDS);
  await press();
  expect(keyOf(2)).toBe(keyOf(0));
  expect(idOf(2)).toBe(idOf(0));
  expect(queued.size).toBe(1);
  await landAll();
  expect(laptopComments()).toBe(1);
});

test.skipIf(!hasDom)('held, refused while no pane followed it: a press again hears the refusal (its 4xx), and the comment is listed as not saved', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await showFile(false);
  for (const key of queued.keys()) refuse(key);
  await showFile(true);
  expect(box()!.value).toBe(WORDS);
  await press();
  expect(keyOf(1)).toBe(keyOf(0));
  expect(heldComments(FILE).length).toBe(0);
  expect(box()!.value).toBe('');
  expect(notSaved(WORDS)).toBe(true);
  expect(queued.size).toBe(1);
});

test.skipIf(!hasDom)('held, the box emptied by hand: it stays empty when the file opens again and after a reload; the same words pressed again are the same write', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await typeInto('');
  await showFile(false);
  await showFile(true);
  expect(box()!.value).toBe('');
  await reload();
  expect(box()!.value).toBe('');
  await typeInto(WORDS);
  await press();
  expect(keyOf(1)).toBe(keyOf(0));
  expect(queued.size).toBe(1);
});

test.skipIf(!hasDom)('a stored value not of this shape (another or older one under the name) is dropped: the row works and the press is a new comment', async () => {
  const bad = [{ key: 'old-key', annotation: { id: 'ann-old' } }, { key: 'k2', annotation: { id: 'a2' }, row: { text: 1 }, at: Date.now(), boxed: true }, null, 'x'];
  sessionStorage.setItem(`plannotator-inbox-held-comments:${FILE}`, JSON.stringify(bad));
  forgetHeldCommentsInMemory();
  await mount();
  expect(heldComments(FILE).length).toBe(0);
  await typeInto(WORDS);
  await press();
  expect(posts.length).toBe(1);
  expect(box()!.value).toBe(WORDS);
  expect(heldComments(FILE).map((one) => one.key)).toEqual([keyOf(0)]);
});

test.skipIf(!hasDom)('a save Laptop answers at once: listed, the box empties, nothing waits (as before)', async () => {
  await mount();
  next = 'taken';
  await typeInto(WORDS);
  await press();
  expect(posts.length).toBe(1);
  expect(listed(WORDS)).toBe(true);
  expect(box()!.value).toBe('');
  expect(statusWith(SENDING)).toBe(0);
  expect(heldComments(FILE).length).toBe(0);
});

test.skipIf(!hasDom)('a real error: the red line, and the comment is listed as not saved until trying again saves it', async () => {
  await mount();
  next = { refused: 'That picture is too large to comment on.' };
  await typeInto(WORDS);
  await press();
  expect(having('.ib-error, [role="alert"]', 'That picture is too large to comment on.').length).toBe(1);
  expect(box()!.value).toBe('');
  expect(notSaved(WORDS)).toBe(true);
  expect(statusWith(SENDING)).toBe(0);
  next = 'taken';
  await tryAgain();
  expect(posts.length).toBe(2);
  expect(idOf(1)).toBe(idOf(0));
  expect(notSaved(WORDS)).toBe(false);
  expect(having('.ib-error, [role="alert"]', 'That picture is too large to comment on.').length).toBe(0);
});

test.skipIf(!hasDom)("a comment on this computer's own picture: the request is as before (no key of the window's own)", async () => {
  // No machine remembered: the file is this Inbox's own.
  outbox = new Map();
  open = true;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<ThreadPane thread={thread} sent={{ at: '2026-11-20T10:20:00.000Z', checked_at: null }} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={{ id: IMAGE.id, version: 'current', focus: null, view: 'full' }} onOpenFile={() => {}} onOpenGuide={() => {}} />);
  });
  await settle();
  await settle();
  await typeInto(WORDS);
  await press();
  expect(posts.length).toBe(1);
  expect(posts[0]!.url).toBe('/api/inbox/annotations');
  expect(Object.keys(posts[0]!.body).filter((name) => name !== 'serverSession').sort()).toEqual(['annotation', 'attachment_id', 'version']);
  expect(box()!.value).toBe('');
});

test.skipIf(!hasDom)("a file comment that is not a picture's or a film's own row names no thread (its refusal stays the pane's)", async () => {
  rememberMachine([M1, IMAGE.id, FILM.id], LAPTOP_ID);
  await inboxApi.thread(M1).catch(() => null);
  const annotation = { id: 'ann-line', type: 'COMMENT', text: WORDS };
  await INBOX_FILE_SOURCE.saveAnnotation(IMAGE, 'current', annotation).catch(() => null);
  await INBOX_FILE_SOURCE.saveAnnotation(IMAGE, 'current', { ...annotation, id: 'ann-row' }, 'row-key').catch(() => null);
  expect([...queued.values()].map((write) => write.thread)).toEqual([null, M1]);
});

// A film's own comment row: the same, its moment and its frame kept with the words.
const FILM_WORDS = 'The harbor crane clips the title here.';
const FILM_OTHER = 'The audio drops here.';

test.skipIf(!hasDom)('a film: held, a press again is the same write; taken, it is listed once and the row empties', async () => {
  openId = FILM.id;
  await mount();
  await typeInto(FILM_WORDS);
  await press();
  expect(box()!.value).toBe(FILM_WORDS);
  expect(statusWith(SENDING)).toBe(1);
  await press();
  expect(keyOf(1)).toBe(keyOf(0));
  expect(queued.size).toBe(1);
  await landAll();
  expect(statusWith(SENDING)).toBe(0);
  expect(box()!.value).toBe('');
  expect(heldComments(FILM_FILE).length).toBe(0);
  expect(laptopComments()).toBe(1);
});

test.skipIf(!hasDom)('a film: held at 0:10, the row emptied, another comment at 1:30: two comments at their moments, neither replaced', async () => {
  openId = FILM.id;
  await mount();
  await playTo(10);
  await typeInto(FILM_WORDS);
  await press();
  await typeInto('');
  await playTo(90);
  await typeInto(FILM_OTHER);
  await press();
  expect(idOf(1)).not.toBe(idOf(0));
  await landAll();
  const times = [...laptopStore.values()].map((record) => `${record.annotation.text}@${(record.annotation.inboxVideo as { time: number }).time}`).sort();
  expect(times).toEqual([`${FILM_OTHER}@90`, `${FILM_WORDS}@10`]);
});

test.skipIf(!hasDom)('a film: held, then a reload: nothing is sent; the same words pressed are the same write with its frame; other words a new comment', async () => {
  openId = FILM.id;
  await mount();
  await playTo(10);
  await typeInto(FILM_WORDS);
  await press();
  const first = posts[0]!.body.annotation as { images?: { path: string }[] };
  expect(first.images?.map((image) => image.path)).toEqual([FRAME]);
  await reload();
  expect(box()!.value).toBe(FILM_WORDS);
  expect(posts.length).toBe(1);
  await press();
  expect(keyOf(1)).toBe(keyOf(0));
  expect(posts[1]!.body.annotation).toEqual(posts[0]!.body.annotation);
  await typeInto(`${FILM_WORDS} Twice.`);
  await press();
  expect(idOf(2)).not.toBe(idOf(0));
  await landAll();
  // The first comment keeps its frame on Laptop.
  expect((laptopStore.get(idOf(0))!.annotation.images as { path: string }[]).map((image) => image.path)).toEqual([FRAME]);
  expect(laptopComments()).toBe(2);
});

test.skipIf(!hasDom)('a film: held at 0:10, then a reload: a new comment at that moment carries its frame', async () => {
  openId = FILM.id;
  await mount();
  await playTo(10);
  await typeInto(FILM_WORDS);
  await press();
  await reload();
  await typeInto(FILM_OTHER);
  await press();
  expect(idOf(1)).not.toBe(idOf(0));
  const second = posts[1]!.body.annotation as { images?: { path: string }[]; inboxVideo?: { time: number } };
  expect(second.images?.map((image) => image.path)).toEqual([FRAME]);
  expect(second.inboxVideo?.time).toBe(10);
});

/**
 * The film moved on after the reload, and Comment brings it back to 0:10 first. `arrives`: the seek lands (its
 * `seeked`); else it is still on its way (the film read from Laptop) when the wait gives up, which runs at once here.
 */
for (const arrives of [true, false]) {
  test.skipIf(!hasDom)(`a film: held at 0:10, a reload, the film moved on, a new comment: ${arrives ? 'brought back, it carries the frame of 0:10' : 'the seek not done, it goes without a frame (never another moment’s)'}`, async () => {
    openId = FILM.id;
    await mount();
    await playTo(10);
    await typeInto(FILM_WORDS);
    await press();
    await reload();
    await playTo(30);
    stub(HTMLMediaElement.prototype, 'seeking', { get: () => !arrives });
    stub(HTMLMediaElement.prototype, 'currentTime', {
      get(this: { _t?: number }) {
        return this._t ?? 0;
      },
      set(this: HTMLMediaElement & { _t?: number }, value: number) {
        if (!arrives) return;
        this._t = value;
        this.dispatchEvent(new Event('seeked'));
      },
    });
    const wait = globalThis.setTimeout;
    stub(globalThis, 'setTimeout', { value: (run: () => void, ms?: number) => wait(run, ms === 15_000 ? 0 : ms), writable: true });
    await typeInto(FILM_OTHER);
    await press();
    const second = posts[1]!.body.annotation as { images?: { path: string }[]; inboxVideo?: { time: number } };
    expect(idOf(1)).not.toBe(idOf(0));
    expect(second.inboxVideo?.time).toBe(10);
    expect((second.images ?? []).map((image) => image.path)).toEqual(arrives ? [FRAME] : []);
    expect(markupPosts).toBe(arrives ? 2 : 1);
  });
}

test.skipIf(!hasDom)('a film: held, a press again (and again after a reload) is the same write and keeps no frame again', async () => {
  openId = FILM.id;
  await mount();
  await playTo(10);
  await typeInto(FILM_WORDS);
  await press();
  expect(markupPosts).toBe(1);
  await press();
  await reload();
  await press();
  expect(posts.length).toBe(3);
  expect(keyOf(2)).toBe(keyOf(0));
  expect(keyOf(1)).toBe(keyOf(0));
  expect(markupPosts).toBe(1);
  expect(said('The frame was not kept')).toBe(0);
});

test.skipIf(!hasDom)('a film: held, the file closed, then refused: the thread says so once and the words are back', async () => {
  openId = FILM.id;
  await mount();
  await typeInto(FILM_WORDS);
  await press();
  await showFile(false);
  await refuseAll();
  expect(said(REFUSED)).toBe(1);
  await showFile(true);
  expect(box()!.value).toBe(FILM_WORDS);
  expect(posts.length).toBe(1);
});

test.skipIf(!hasDom)('the file closed while its comment saves, and the save fails: the comment is listed with its words, and trying again saves it', async () => {
  await mount();
  next = 'offline';
  let answer = () => {};
  slow = new Promise((done) => (answer = done));
  await typeInto(WORDS);
  await press();
  await showFile(false);
  answer();
  await settle();
  await showFile(true);
  expect(box()!.value).toBe('');
  expect(listed(WORDS)).toBe(true);
  next = 'taken';
  slow = null;
  await tryAgain();
  expect(laptopWords()).toEqual([WORDS]);
  expect(idOf(1)).toBe(idOf(0));
  expect(document.querySelector('[data-comment-not-saved]')).toBeNull();
});
