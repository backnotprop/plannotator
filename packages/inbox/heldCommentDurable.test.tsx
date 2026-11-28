/**
 * A comment on a picture in a linked computer's thread (Laptop), held in this Inbox's outbox (`202`) until Laptop's
 * Inbox confirms it. The words stay in the comment box under the held status, kept as the row's draft; a press
 * again is the same comment and, with the same words, the same write (its idempotency key), so Laptop, which keeps a
 * comment by its id, can never get it twice; a reload keeps the words (sessionStorage) and says the status again.
 * Laptop refusing it says so once, in the thread, even with the file closed; the words (and files) come back.
 *
 * Failures to catch: a second press (or a press after a reload) queuing a second write or a second comment id; the
 * words or files lost when the file closed or the window reloaded before Laptop answered; a refusal said nowhere
 * with the file closed, or said twice; a comment Laptop took left in the box or not listed; a normal save or a real
 * error behaving otherwise than before.
 *
 * Driven through the real ThreadPane with an open picture; fetch (and the upload XHR) stubbed, no Inbox server.
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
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
import { clearHeldComments, forgetHeldCommentsInMemory, heldComment } from './heldComments';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}S`;
const PROJECT: InboxProject = { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const M1 = 'msg_01KHELDDURABLE0000000001';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const REFUSED = 'Not delivered: That file is gone on Laptop.';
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

/** This Inbox's outbox, as the server keeps it: one entry per idempotency key, the thread the window named. */
type Queued = { annotation: Record<string, unknown>; thread: string | null };
let queued = new Map<string, Queued>();
/** Every comment POST, in order (a press again of the same write is a POST that queues nothing). */
let posts: { url: string; body: Record<string, unknown> }[] = [];
/** How the outbox stands per key (absent: queued). */
let states = new Map<string, OutboxView['state']>();
/** Answer comment writes at once: saved (`ok`), or refused with these words (a real error). */
let atOnce: { ok: true } | { error: string } | null = null;

const entry = (key: string): OutboxView => {
  const state = states.get(key) ?? 'queued';
  const write = queued.get(key)!;
  return {
    key,
    machine: LAPTOP_ID,
    route: 'annotations',
    thread: write.thread,
    state,
    queued_at: '2026-11-20T10:50:00.000Z',
    settled_at: state === 'queued' ? null : '2026-11-20T11:00:00.000Z',
    status: state === 'refused' ? 409 : state === 'delivered' ? 200 : null,
    answer: state === 'refused' ? { error: 'That file is gone on Laptop.' } : state === 'delivered' ? { annotation: recordOf(write.annotation) } : null,
    notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
    dismissed: false,
  };
};
/** The comments Laptop holds once every queued write landed (it keeps one per id). */
const laptopComments = () => new Set([...queued.values()].map((write) => write.annotation.id)).size;
/** What Laptop lists for the file (read again after a reload). */
let listedThere: InboxAnnotationRecord[] = [];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedXhr: typeof XMLHttpRequest;
let uploads = 0;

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
    setTimeout(() => {
      this.status = 200;
      this.responseText = JSON.stringify({ upload });
      this.onload?.();
    }, 0);
  }
}

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  clearFileDrafts();
  clearHeldComments();
  queued = new Map();
  posts = [];
  states = new Map();
  atOnce = null;
  listedThere = [];
  uploads = 0;
  openId = IMAGE.id;
  savedFetch = globalThis.fetch;
  savedXhr = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/annotations')) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body });
      const annotation = body.annotation as Record<string, unknown>;
      if (atOnce && 'error' in atOnce) return Response.json({ error: atOnce.error }, { status: 422 });
      if (atOnce) return Response.json({ annotation: recordOf(annotation) });
      const key = String(body.idempotency_key);
      // Rule 1: the same key again answers the entry it made and queues nothing.
      if (!queued.has(key)) queued.set(key, { annotation, thread: new Headers(init.headers).get('X-Plannotator-Thread') });
      return Response.json({ outbox: entry(key), machine: laptop() }, { status: 202 });
    }
    if (init?.method === 'POST') return Response.json({});
    if (url.includes(`/threads/${M1}`) && !url.includes('/attachments') && !url.includes('/sessions')) return Response.json({ serverSession: 's', thread, cursor: 1 });
    if (url.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [IMAGE, FILM], annotations: listedThere });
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
const landAll = async () => {
  for (const key of queued.keys()) states.set(key, 'delivered');
  await frame();
};
const refuseAll = async () => {
  for (const key of queued.keys()) states.set(key, 'refused');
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

const having = (selector: string, words: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(words));
/** How many times the page says these words (the innermost element only). */
const said = (words: string) => having('body *', words).filter((el) => ![...el.children].some((child) => child.textContent?.includes(words))).filter((el) => !el.closest('.ib-sr')).length;
const statusWith = (words: string) => having('.ib-delivered[data-outbox-line]', words).filter((el) => !el.closest('.ib-error, [role="alert"]')).length;
/** The comment as the file's pane lists it (its text on the page, outside the comment box). */
const listed = (words: string) => having('[data-attachment-pane] *', words).filter((el) => el.children.length === 0 && !el.closest('[data-image-composer]')).length > 0;

const WORDS = 'The legend is cut off.';

test.skipIf(!hasDom)('held: the words stay under the status; a press again is the same write; once Laptop takes it, it is listed once and nothing waits', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  expect(posts.length).toBe(1);
  expect(box()!.value).toBe(WORDS);
  expect(statusWith(SENDING)).toBe(1);
  // The thread is named to this Inbox, so a refusal there can be shown in it.
  expect(queued.get(String(posts[0]!.body.idempotency_key))!.thread).toBe(M1);
  await press();
  await press();
  expect(posts.length).toBe(3);
  expect(queued.size).toBe(1);
  expect(laptopComments()).toBe(1);
  expect(statusWith(SENDING)).toBe(1);

  await landAll();
  expect(statusWith(SENDING)).toBe(0);
  expect(listed(WORDS)).toBe(true);
  expect(box()!.value).toBe('');
  expect(heldComment(FILE)).toBe(null);
  expect(laptopComments()).toBe(1);
});

test.skipIf(!hasDom)('refused with the box open: the words stay, the refusal is said once, and a press again is the same comment', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await refuseAll();
  expect(box()!.value).toBe(WORDS);
  expect(said(REFUSED)).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(listed(WORDS)).toBe(false);
  // Written again: a new write (the refused one is spent), of the same comment.
  states = new Map();
  await press();
  expect(queued.size).toBe(2);
  expect(laptopComments()).toBe(1);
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
});

test.skipIf(!hasDom)('held, the file closed, then taken: opening it again shows the comment listed and an empty box', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  await showFile(false);
  await landAll();
  await showFile(true);
  expect(box()!.value).toBe('');
  expect(listed(WORDS)).toBe(true);
  expect(heldComment(FILE)).toBe(null);
  expect(laptopComments()).toBe(1);
});

test.skipIf(!hasDom)('held, then a reload: the words and the file are back under the status, a press again is the same write, and once taken the box empties', async () => {
  await mount();
  await typeInto(WORDS);
  await attach('notes.txt');
  await press();
  await reload();
  expect(box()!.value).toBe(WORDS);
  expect(tiles()).toBe(1);
  expect(statusWith(SENDING)).toBe(1);
  await press();
  expect(queued.size).toBe(1);
  expect(laptopComments()).toBe(1);
  await landAll();
  expect(statusWith(SENDING)).toBe(0);
  expect(box()!.value).toBe('');
  expect(listed(WORDS)).toBe(true);
  expect(laptopComments()).toBe(1);
});

test.skipIf(!hasDom)('held, the window reloaded, refused meanwhile: the words are back in the box and the refusal is said once', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  for (const key of queued.keys()) states.set(key, 'refused');
  await reload();
  expect(box()!.value).toBe(WORDS);
  expect(said(REFUSED)).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
});

test.skipIf(!hasDom)('taken while the window was away: after the reload it is listed, the box is empty and nothing is written again', async () => {
  await mount();
  await typeInto(WORDS);
  await press();
  for (const key of queued.keys()) states.set(key, 'delivered');
  listedThere = [...queued.values()].map((write) => recordOf(write.annotation));
  await reload();
  expect(box()!.value).toBe('');
  expect(listed(WORDS)).toBe(true);
  expect(queued.size).toBe(1);
  expect(heldComment(FILE)).toBe(null);
});

test.skipIf(!hasDom)('a save Laptop answers at once: listed, the box empties, nothing waits (as before)', async () => {
  await mount();
  atOnce = { ok: true };
  await typeInto(WORDS);
  await press();
  expect(posts.length).toBe(1);
  expect(listed(WORDS)).toBe(true);
  expect(box()!.value).toBe('');
  expect(statusWith(SENDING)).toBe(0);
  expect(heldComment(FILE)).toBe(null);
});

test.skipIf(!hasDom)('a real error: the red line, the words stay, nothing waits, and the next press is a new comment (as before)', async () => {
  await mount();
  atOnce = { error: 'That picture is too large to comment on.' };
  await typeInto(WORDS);
  await press();
  expect(having('.ib-error, [role="alert"]', 'That picture is too large to comment on.').length).toBe(1);
  expect(box()!.value).toBe(WORDS);
  expect(statusWith(SENDING)).toBe(0);
  expect(heldComment(FILE)).toBe(null);
  await press();
  expect(posts.length).toBe(2);
  expect(posts[0]!.body.annotation).not.toEqual(undefined);
  expect((posts[0]!.body.annotation as { id: string }).id).not.toBe((posts[1]!.body.annotation as { id: string }).id);
});

test.skipIf(!hasDom)("a comment on this computer's own picture: the request is as before (no key of the window's own)", async () => {
  // No machine remembered: the file is this Inbox's own.
  outbox = new Map();
  open = true;
  atOnce = { ok: true };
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

// A film's own comment row: the same, its moment kept with the words.
const FILM_WORDS = 'The harbor crane clips the title here.';

test.skipIf(!hasDom)('a film: held, a press again is the same write; taken, it is listed once and the row empties', async () => {
  openId = FILM.id;
  await mount();
  await typeInto(FILM_WORDS);
  await press();
  expect(box()!.value).toBe(FILM_WORDS);
  expect(statusWith(SENDING)).toBe(1);
  await press();
  expect(queued.size).toBe(1);
  expect(laptopComments()).toBe(1);
  await landAll();
  expect(statusWith(SENDING)).toBe(0);
  expect(box()!.value).toBe('');
  expect(heldComment(fileDraftKey(FILM.id, 'current'))).toBe(null);
  expect(laptopComments()).toBe(1);
});

test.skipIf(!hasDom)('a film: held, then a reload: the words are back under the status and a press again is the same write', async () => {
  openId = FILM.id;
  await mount();
  await typeInto(FILM_WORDS);
  await press();
  await reload();
  expect(box()!.value).toBe(FILM_WORDS);
  expect(statusWith(SENDING)).toBe(1);
  await press();
  expect(queued.size).toBe(1);
  expect(laptopComments()).toBe(1);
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
  states = new Map();
  await press();
  expect(laptopComments()).toBe(1);
});
