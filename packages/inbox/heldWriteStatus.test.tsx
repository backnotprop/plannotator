/**
 * A write to a linked computer that its Inbox has not confirmed yet (linked machines, rule 12) waits in this Inbox's
 * outbox (`202`), and says "Sending to Laptop: this applies once Laptop confirms." That is a status, not a failure:
 * the owner saw it in red and asked why. The thread's foot is threadFootHeld.test.tsx; these are the other places
 * a held write's words reach the screen.
 *
 * Failures to catch, per place: the held sentence drawn as that place's error (its red line, `role="alert"`, or the
 * error hook its CSS and tests key on); the status still there after the outbox says the other computer took it;
 * a refusal not said where nothing else on screen says it, or said twice.
 *
 * Driven through the real components (ThreadPane with an open file, ReviewPane); fetch is stubbed, no Inbox server.
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { threadOutbox } from './machines';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}Q`;
const PROJECT: InboxProject = { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const M1 = 'msg_01KHELDPANESTATUS00000001';
const REPLY = 'msg_01KHELDPANESTATUS00000002';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const WAITING = 'Waiting for Laptop: this applies when Laptop is back.';
const REFUSED = 'Not delivered: That file is gone on Laptop.';
const IMAGE: InboxAttachmentState = {
  id: 'att_01KHELDPANESTATUS000000IMG',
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

const laptop = (state: MachineView['state'] = 'online'): MachineView => ({
  id: LAPTOP_ID,
  name: 'Laptop',
  self: false,
  state,
  since: '2026-11-20T10:00:00.000Z',
  reason: null,
  version: '0.29.7',
  address: null,
  both_ways: true,
  waiting: 0,
  message_deletions: true,
});

function threadOf(options: { image?: boolean; reply?: boolean } = {}): InboxThread {
  const asked: InboxMessageWire = {
    id: M1,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: null,
    author: AGENT,
    subject: 'Harbor client',
    body: 'Moved the retry into the harbor client. Anything else?',
    created_at: '2026-11-20T10:15:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
    ...(options.image ? { attachments: [IMAGE] } : {}),
  };
  const reply: InboxMessageWire = {
    id: REPLY,
    project_id: PROJECT.id,
    thread_id: M1,
    reply_to: M1,
    author: { kind: 'person' },
    subject: null,
    body: 'Yes: also bump the version.',
    created_at: '2026-11-20T10:20:00.000Z',
    resolved_at: null,
    idempotency_key: 'k0',
  };
  return { thread_id: M1, project: PROJECT, subject: asked.subject, thread_name: null, resolved_at: null, messages: options.reply ? [asked, reply] : [asked] };
}

/** An outbox entry for `route`; `thread`: the thread the write names (none for a file's comment). */
const entry = (key: string, state: OutboxView['state'], route: string, thread: string | null = null): OutboxView => ({
  key,
  machine: LAPTOP_ID,
  route,
  thread,
  state,
  queued_at: '2026-11-20T10:50:00.000Z',
  settled_at: state === 'queued' ? null : '2026-11-20T11:00:00.000Z',
  status: state === 'refused' ? 409 : state === 'delivered' ? 200 : null,
  answer: state === 'refused' ? { error: 'That file is gone on Laptop.' } : state === 'delivered' ? {} : null,
  notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
  dismissed: false,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** Every POST, by path. */
let posts: string[] = [];
/** Routes (a path's end) answered 202 held for Laptop, by the outbox key each gets. */
let heldRoutes: Map<string, string> = new Map();
let laptopState: MachineView['state'] = 'online';

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  posts = [];
  heldRoutes = new Map();
  laptopState = 'online';
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posts.push(path);
      for (const [end, key] of heldRoutes) {
        if (path.endsWith(end)) return Response.json({ outbox: entry(key, 'queued', end.replace(/^\//, '')), machine: laptop(laptopState) }, { status: 202 });
      }
      return Response.json({ message: {} });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [IMAGE], annotations: [] });
    if (path.includes('/sessions')) {
      const asked = new URL(path, 'http://inbox.test').searchParams.get('asker');
      return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [], ...(asked ? { asker: { session: asked, live: true, connection: { busy: true, idle_since: null, send_now: true } } } : {}) });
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
  globalThis.fetch = savedFetch;
  resetMachineRoutes();
});

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });

async function mount(node: () => ReactNode) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node());
  });
  await settle();
  await settle();
  return host;
}

/** The thread on Laptop, drawn as the window draws it (ThreadSlot), with the window's whole outbox `outbox`. */
function pane(thread: InboxThread, outbox: ReadonlyMap<string, OutboxView>, extra: { file?: boolean; machine?: MachineView } = {}) {
  return (
    <ThreadPane
      thread={thread}
      machine={extra.machine ?? laptop()}
      outbox={threadOutbox(outbox, thread)}
      outboxAll={outbox}
      sent={{ at: '2026-11-20T10:20:00.000Z', checked_at: null }}
      onQuestions={() => {}}
      onChanged={async () => {}}
      onClose={() => {}}
      file={extra.file ? { id: IMAGE.id, version: 'current', focus: null, view: 'full' } : null}
      onOpenFile={() => {}}
      onOpenGuide={() => {}}
    />
  );
}

const having = (selector: string, words: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(words));
/** Red: an error line, or any alert. */
const errorWith = (words: string) => having('.ib-error, [role="alert"]', words).length;
/** The thread's own held-write look, nowhere inside an error. */
const statusWith = (words: string) => having('.ib-delivered[data-outbox-line]', words).filter((el) => !el.closest('.ib-error, [role="alert"]'));
const announcedWith = (words: string) => having('[role="status"][data-held-live]', words).length;

const typeInto = async (area: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** A comment on the open picture, with the row's Comment button. */
async function commentOnFile(words: string) {
  await typeInto(document.querySelector<HTMLTextAreaElement>('[data-image-composer] textarea')!, words);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-image-comment-save]')!.click());
  await settle();
}

test.skipIf(!hasDom)("a comment on a Laptop thread's file, held: a status where the file's error goes, gone once Laptop confirms", async () => {
  rememberMachine([M1, IMAGE.id], LAPTOP_ID);
  heldRoutes.set('/annotations', 'k1');
  let outbox: ReadonlyMap<string, OutboxView> = new Map();
  const thread = threadOf({ image: true });
  await mount(() => pane(thread, outbox, { file: true }));
  await commentOnFile('The legend is cut off.');
  expect(posts.filter((p) => p.endsWith('/annotations'))).toEqual([`/api/inbox/m/${LAPTOP_ID}/annotations`]);
  expect(errorWith(SENDING)).toBe(0);
  expect(document.querySelector('.ib-view-error')?.textContent ?? null).toBeNull();
  const status = statusWith(SENDING);
  expect(status.length).toBe(1);
  expect(status[0]!.closest('[data-attachment-pane]')).not.toBeNull();
  expect(announcedWith(SENDING)).toBe(1);

  // Laptop took it: the status goes.
  outbox = new Map([['k1', entry('k1', 'delivered', 'annotations')]]);
  await act(async () => root!.render(pane(thread, outbox, { file: true })));
  await settle();
  expect(statusWith(SENDING).length).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
});

test.skipIf(!hasDom)("a file's comment refused on Laptop: said once, as an error, where the thread shows nothing for it", async () => {
  rememberMachine([M1, IMAGE.id], LAPTOP_ID);
  heldRoutes.set('/annotations', 'k1');
  let outbox: ReadonlyMap<string, OutboxView> = new Map();
  const thread = threadOf({ image: true });
  await mount(() => pane(thread, outbox, { file: true }));
  await commentOnFile('The legend is cut off.');
  outbox = new Map([['k1', entry('k1', 'refused', 'annotations')]]);
  await act(async () => root!.render(pane(thread, outbox, { file: true })));
  await settle();
  expect(statusWith(SENDING).length).toBe(0);
  expect(having('.ib-error, .ib-delivered', REFUSED).length).toBe(1);
  expect(errorWith(REFUSED)).toBe(1);
});

test.skipIf(!hasDom)('held while Laptop is away, and Laptop going away meanwhile: the words follow it, as the icon does', async () => {
  rememberMachine([M1, IMAGE.id], LAPTOP_ID);
  heldRoutes.set('/annotations', 'k1');
  const outbox: ReadonlyMap<string, OutboxView> = new Map([['k1', entry('k1', 'queued', 'annotations')]]);
  const thread = threadOf({ image: true });
  await mount(() => pane(thread, outbox, { file: true }));
  await commentOnFile('The legend is cut off.');
  expect(statusWith(SENDING).length).toBe(1);
  await act(async () => root!.render(pane(thread, outbox, { file: true, machine: laptop('offline') })));
  await settle();
  expect(statusWith(SENDING).length).toBe(0);
  const waiting = statusWith(WAITING);
  expect(waiting.length).toBe(1);
  expect(waiting[0]!.querySelector('svg')?.getAttribute('data-icon')).toBe('clock');
  expect(errorWith(WAITING)).toBe(0);
});

test.skipIf(!hasDom)("Send now on a Laptop thread, held: a status under the reply, not Send now's error; gone, and the thread read again, once Laptop confirms", async () => {
  rememberMachine([M1, REPLY], LAPTOP_ID);
  heldRoutes.set('/send-now', 'k2');
  let changed = 0;
  let outbox: ReadonlyMap<string, OutboxView> = new Map();
  const thread = threadOf({ reply: true });
  const draw = () => <ThreadPane thread={thread} machine={laptop()} outbox={threadOutbox(outbox, thread)} outboxAll={outbox} sent={{ at: '2026-11-20T10:20:00.000Z', checked_at: null }} onQuestions={() => {}} onChanged={async () => void (changed += 1)} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />;
  await mount(draw);
  const button = document.querySelector<HTMLButtonElement>('[data-send-now]');
  expect(button).not.toBeNull();
  await act(async () => button!.click());
  await settle();
  expect(posts.filter((p) => p.endsWith('/send-now'))).toEqual([`/api/inbox/m/${LAPTOP_ID}/messages/${REPLY}/send-now`]);
  expect(document.querySelector('[data-send-now-error]')?.textContent ?? null).toBeNull();
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING).length).toBe(1);
  expect(announcedWith(SENDING)).toBe(1);
  expect(changed).toBe(0);

  outbox = new Map([['k2', entry('k2', 'delivered', `messages/${REPLY}/send-now`, M1)]]);
  await act(async () => root!.render(draw()));
  await settle();
  expect(statusWith(SENDING).length).toBe(0);
  expect(changed).toBe(1);
});

test.skipIf(!hasDom)("Send now refused on Laptop: said once, by the thread's own \"Not delivered … · Dismiss\"", async () => {
  rememberMachine([M1, REPLY], LAPTOP_ID);
  heldRoutes.set('/send-now', 'k2');
  let outbox: ReadonlyMap<string, OutboxView> = new Map();
  const thread = threadOf({ reply: true });
  await mount(() => pane(thread, outbox));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-send-now]')!.click());
  await settle();
  outbox = new Map([['k2', entry('k2', 'refused', `messages/${REPLY}/send-now`, M1)]]);
  await act(async () => root!.render(pane(thread, outbox)));
  await settle();
  expect(statusWith(SENDING).length).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
  expect(having('.ib-error, .ib-delivered', REFUSED).length).toBe(1);
  // The thread's own line for that write is the one that says it.
  expect(document.querySelector('[data-outbox="k2"][data-outbox-state="refused"]')?.textContent).toContain(REFUSED);
});

test.skipIf(!hasDom)("another thread in the same pane: the last thread's held Send now neither acts there nor comes back red", async () => {
  const other: InboxThread = { ...threadOf({ reply: true }), thread_id: 'msg_01KHELDPANESTATUS0000000B1', messages: threadOf({ reply: true }).messages.map((m, at) => ({ ...m, id: `${m.id.slice(0, -2)}9${at}`, thread_id: 'msg_01KHELDPANESTATUS0000000B1', reply_to: m.reply_to ? 'msg_01KHELDPANESTATUS0000000B1' : null })) };
  rememberMachine([M1, REPLY, other.thread_id, ...other.messages.map((m) => m.id)], LAPTOP_ID);
  heldRoutes.set('/send-now', 'k2');
  let changed = 0;
  let outbox: ReadonlyMap<string, OutboxView> = new Map();
  let shownThread = threadOf({ reply: true });
  const draw = () => <ThreadPane thread={shownThread} machine={laptop()} outbox={threadOutbox(outbox, shownThread)} outboxAll={outbox} sent={{ at: '2026-11-20T10:20:00.000Z', checked_at: null }} onQuestions={() => {}} onChanged={async () => void (changed += 1)} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />;
  const redraw = async () => {
    await act(async () => root!.render(draw()));
    await settle();
  };
  await mount(draw);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-send-now]')!.click());
  await settle();
  expect(statusWith(SENDING).length).toBe(1);

  shownThread = other;
  await redraw();
  expect(statusWith(SENDING).length).toBe(0);
  // The first thread's press lands while the pane shows the other one: nothing of it acts here.
  outbox = new Map([['k2', entry('k2', 'delivered', `messages/${REPLY}/send-now`, M1)]]);
  await redraw();
  expect(changed).toBe(0);

  shownThread = threadOf({ reply: true });
  outbox = new Map();
  await redraw();
  expect(errorWith(SENDING)).toBe(0);
});
