/**
 * A comment on a linked computer's file (Laptop) that Laptop's Inbox has not confirmed yet waits in this Inbox's
 * outbox (`202`). It is on its way, so the comment box takes it as sent and empties; if Laptop then refuses it, its
 * words come back into the box and the reason is said once. Before, the box kept the words while the status said
 * "Sending to Laptop…", and a second press made a new comment (a new id and a new key): Laptop got it twice.
 *
 * Failures to catch: a second press while held writing again; the words left in the box while held; a refusal that
 * loses the words, or writes over words typed since; a comment Laptop took that never shows in the file's list;
 * with two comments held, the first refused and the second taken, the refusal said nowhere; an empty error drawn as
 * an empty red box.
 *
 * Driven through the real ThreadPane with an open picture; fetch is stubbed, no Inbox server. DOM-gated
 * (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { threadOutbox } from './machines';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}S`;
const PROJECT: InboxProject = { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' };
const AGENT: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const M1 = 'msg_01KHELDCOMMENTKEPT0000001';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const REFUSED = 'Not delivered: That file is gone on Laptop.';
const IMAGE: InboxAttachmentState = {
  id: 'att_01KHELDCOMMENTKEPT00000IMG',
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
      attachments: [IMAGE],
    } as InboxMessageWire,
  ],
};

/** What Laptop's Inbox kept for a comment the window sent (`annotation`: as posted). */
const recordOf = (annotation: Record<string, unknown>): InboxAnnotationRecord => ({
  id: String(annotation.id),
  project_id: PROJECT.id,
  thread_id: M1,
  message_id: M1,
  attachment_id: IMAGE.id,
  path: IMAGE.path,
  version: 'current',
  annotation,
  created_at: '2026-11-20T11:00:00.000Z',
  updated_at: '2026-11-20T11:00:00.000Z',
  removed_at: null,
  sent_reply_id: null,
});

const entry = (key: string, state: OutboxView['state'], answer: unknown = null): OutboxView => ({
  key,
  machine: LAPTOP_ID,
  route: 'annotations',
  thread: null,
  state,
  queued_at: '2026-11-20T10:50:00.000Z',
  settled_at: state === 'queued' ? null : '2026-11-20T11:00:00.000Z',
  status: state === 'refused' ? 409 : state === 'delivered' ? 200 : null,
  answer: state === 'refused' ? { error: 'That file is gone on Laptop.' } : answer,
  notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
  dismissed: false,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** Every comment write's annotation, in order. */
let written: Record<string, unknown>[] = [];
/** How the next comment write is answered: held (each with its own key), or refused at once with these words. */
let answer: { held: true } | { refused: string } = { held: true };

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  written = [];
  answer = { held: true };
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/annotations')) {
      written.push((JSON.parse(String(init.body)) as { annotation: Record<string, unknown> }).annotation);
      if ('refused' in answer) return Response.json({ error: answer.refused }, { status: 422 });
      return Response.json({ outbox: entry(`k${written.length}`, 'queued'), machine: laptop() }, { status: 202 });
    }
    if (init?.method === 'POST') return Response.json({});
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [IMAGE], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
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

let outbox: ReadonlyMap<string, OutboxView> = new Map();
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
    file={{ id: IMAGE.id, version: 'current', focus: null, view: 'full' }}
    onOpenFile={() => {}}
    onOpenGuide={() => {}}
  />
);

async function mount(node: () => ReactNode) {
  rememberMachine([M1, IMAGE.id], LAPTOP_ID);
  outbox = new Map();
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node());
  });
  await settle();
  await settle();
}

async function frame(next: ReadonlyMap<string, OutboxView>) {
  outbox = next;
  await act(async () => root!.render(pane()));
  await settle();
}

const box = () => document.querySelector<HTMLTextAreaElement>('[data-image-composer] textarea')!;
const typeInto = async (value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(box(), value);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const press = async () => {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-image-comment-save]')!.click());
  await settle();
};

const having = (selector: string, words: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(words));
const errorWith = (words: string) => having('.ib-error, [role="alert"]', words).length;
const statusWith = (words: string) => having('.ib-delivered[data-outbox-line]', words).filter((el) => !el.closest('.ib-error, [role="alert"]')).length;
/** The comment as the file's pane lists it (its text on the page, outside the comment box). */
const listed = (words: string) => having('[data-attachment-pane] *', words).filter((el) => el.children.length === 0 && !el.closest('[data-image-composer]')).length > 0;

test.skipIf(!hasDom)('a comment held for Laptop: the box empties, a second press writes nothing, and the comment is listed once Laptop took it', async () => {
  await mount(pane);
  await typeInto('The legend is cut off.');
  await press();
  expect(written.length).toBe(1);
  expect(box().value).toBe('');
  expect(statusWith(SENDING)).toBe(1);
  expect(errorWith(SENDING)).toBe(0);
  // Pressed again while it waits: the box is empty, so nothing is written again.
  await press();
  await press();
  expect(written.length).toBe(1);
  expect(listed('The legend is cut off.')).toBe(false);

  await frame(new Map([['k1', entry('k1', 'delivered', { annotation: recordOf(written[0]!) })]]));
  expect(statusWith(SENDING)).toBe(0);
  expect(written.length).toBe(1);
  expect(listed('The legend is cut off.')).toBe(true);
});

test.skipIf(!hasDom)('refused on Laptop: the words are back in the empty box, the reason said once', async () => {
  await mount(pane);
  await typeInto('The legend is cut off.');
  await press();
  expect(box().value).toBe('');
  await frame(new Map([['k1', entry('k1', 'refused')]]));
  expect(box().value).toBe('The legend is cut off.');
  expect(errorWith(REFUSED)).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(listed('The legend is cut off.')).toBe(false);
});

test.skipIf(!hasDom)('refused after the person typed another comment: neither is lost, the typed words stay after the refused ones', async () => {
  await mount(pane);
  await typeInto('The legend is cut off.');
  await press();
  await typeInto('And the axis has no unit.');
  await frame(new Map([['k1', entry('k1', 'refused')]]));
  expect(box().value).toBe('The legend is cut off.\n\nAnd the axis has no unit.');
  expect(errorWith(REFUSED)).toBe(1);
});

test.skipIf(!hasDom)('two comments held: the first refused, the second taken; the refusal is still said, and the first words come back', async () => {
  await mount(pane);
  await typeInto('The legend is cut off.');
  await press();
  await typeInto('And the axis has no unit.');
  await press();
  expect(written.length).toBe(2);
  expect(written[0]!.id).not.toBe(written[1]!.id);
  expect(statusWith(SENDING)).toBe(1);
  await frame(new Map([['k1', entry('k1', 'refused')], ['k2', entry('k2', 'delivered', { annotation: recordOf(written[1]!) })]]));
  expect(errorWith(REFUSED)).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(box().value).toBe('The legend is cut off.');
  expect(listed('And the axis has no unit.')).toBe(true);
});

test.skipIf(!hasDom)('the first of two held comments taken: the status stays until the second is', async () => {
  await mount(pane);
  await typeInto('The legend is cut off.');
  await press();
  await typeInto('And the axis has no unit.');
  await press();
  await frame(new Map([['k1', entry('k1', 'delivered', { annotation: recordOf(written[0]!) })], ['k2', entry('k2', 'queued')]]));
  expect(statusWith(SENDING)).toBe(1);
  await frame(new Map([['k1', entry('k1', 'delivered', { annotation: recordOf(written[0]!) })], ['k2', entry('k2', 'delivered', { annotation: recordOf(written[1]!) })]]));
  expect(statusWith(SENDING)).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
});

test.skipIf(!hasDom)('a real refusal at once: the red line, and the words stay in the box; an empty one draws no empty red box', async () => {
  await mount(pane);
  answer = { refused: 'That picture is too large to comment on.' };
  await typeInto('The legend is cut off.');
  await press();
  expect(errorWith('That picture is too large to comment on.')).toBe(1);
  expect(box().value).toBe('The legend is cut off.');
  expect(statusWith(SENDING)).toBe(0);
  await act(async () => document.querySelector<HTMLButtonElement>('.ib-view-error button, [data-error-dismiss]')?.click());
  answer = { refused: '' };
  await press();
  expect([...document.querySelectorAll('.ib-view-error')].filter((el) => (el.textContent ?? '').trim() === '').length).toBe(0);
});
