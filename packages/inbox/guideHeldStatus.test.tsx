/**
 * A guided review on a linked computer (Laptop): a comment the person adds there waits in this Inbox's outbox until
 * Laptop's Inbox takes it (`202`), and says "Sending to Laptop: this applies once Laptop confirms." That is a status,
 * not a failure: drawn as the review's red save line, the owner read it as broken.
 *
 * Failures to catch: the held sentence drawn as the review's error (`.ib-gerror`, `role="alert"`); the status still
 * there after the outbox says Laptop took it; a refusal there not said (the review covers the thread, so nothing
 * else on screen says it) or said twice.
 *
 * The real ReviewPane, its reader and its global comment composer; fetch is stubbed, no Inbox server. DOM-gated
 * (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { plugin } from 'bun';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resolve } from 'node:path';
import { buildGuideSnapshot } from '@plannotator/core/guide-format';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';



// The window's tsconfig points `#guide-reader` at the reader's type shape (reader-module.d.ts), which Bun
// would load as the module; the real reader is package.json's `imports` entry (as guideDiffStyle.test.tsx).
plugin({
  name: 'inbox-guide-reader',
  setup(build) {
    build.onLoad({ filter: /guide\/reader-module\.d\.ts$/ }, () => ({
      contents: `export { default } from ${JSON.stringify(resolve(import.meta.dir, 'guide/GuideReader.tsx'))};`,
      loader: 'ts',
    }));
  },
});
// The review app's worker pool imports Vite's `?worker&inline`, which Bun cannot load.
mock.module(resolve(import.meta.dir, '../review-editor/workerPool.tsx'), () => ({
  ReviewWorkerPoolProvider: ({ children }: { children: unknown }) => children,
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== 'undefined';
const { ReviewPane } = (hasDom ? await import('./components/ReviewPane') : {}) as typeof import('./components/ReviewPane');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}R`;
const PROJECT: InboxProject = { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' };
const GUIDE = 'msg_01KHELDGUIDESTATUS00000001';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const REFUSED = 'Not delivered: That review was closed on Laptop.';
const laptop = (): MachineView => ({ id: LAPTOP_ID, name: 'Laptop', self: false, state: 'online', since: '2026-11-20T10:00:00.000Z', reason: null, version: '0.29.7', address: null, both_ways: true, waiting: 0, message_deletions: true });
const snapshot = buildGuideSnapshot({
  guide: {
    title: 'Token refresh',
    intent: 'Refresh tokens before they expire.',
    sections: [{ title: 'The guard', overview: 'Where the refresh happens.', diffs: [{ file: 'src/auth.ts', summary: 'Adds the refresh guard.' }] }],
  },
  reviewed: [false],
  review: { rawPatch: 'diff --git a/src/auth.ts b/src/auth.ts\n--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1 +1 @@\n-old\n+new\n', gitRef: 'main...HEAD', source: { kind: 'local' } },
  exportedAt: '2026-10-11T10:40:00.000Z',
});

function messageOf(id: string): InboxMessageWire {
  return {
    id,
    project_id: PROJECT.id,
    thread_id: id,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_review', name: null },
    subject: 'Token refresh',
    body: 'I wrote a review.',
    created_at: '2026-10-11T10:41:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
    guide: { sha256: 'a', input_sha256: 'b', bytes: 1, title: 'Token refresh', sections: 1, files: 1, additions: 1, deletions: 0, review: true, chapters: ['The guard'] },
  } as InboxMessageWire;
}
const message = messageOf(GUIDE);
const thread: InboxThread = { thread_id: GUIDE, project: PROJECT, subject: 'Token refresh', thread_name: null, resolved_at: null, messages: [message] };

const entry = (key: string, state: OutboxView['state']): OutboxView => ({
  key,
  machine: LAPTOP_ID,
  route: `messages/${GUIDE}/guide/annotations`,
  thread: GUIDE,
  state,
  queued_at: '2026-11-20T10:50:00.000Z',
  settled_at: state === 'queued' ? null : '2026-11-20T11:00:00.000Z',
  status: state === 'refused' ? 409 : state === 'delivered' ? 200 : null,
  answer: state === 'refused' ? { error: 'That review was closed on Laptop.' } : state === 'delivered' ? {} : null,
  notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
  dismissed: false,
});

let root: Root | null = null;
let sent = 0;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let saves: string[] = [];
/** Each comment write's annotation, in order. */
let written: Record<string, unknown>[] = [];
/** How a comment save is answered: held (the default), kept at once by Laptop, or held only after `gate` opens. */
let saveMode: 'held' | 'kept' = 'held';
let gate: Promise<void> | null = null;
/** Every other POST, by path, in order. */
let others: string[] = [];
/** Each verdict's body, as sent. */
let replies: string[] = [];

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  savedFetch = globalThis.fetch;
  saves = [];
  written = [];
  others = [];
  replies = [];
  saveMode = 'held';
  gate = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.includes('/guide/annotations')) {
      saves.push(path);
      const annotation = (JSON.parse(String(init.body)) as { annotation: Record<string, unknown> }).annotation;
      written.push(annotation);
      if (saveMode === 'kept') return Response.json(keptOnLaptop(annotation));
      if (gate) await gate;
      return Response.json({ outbox: entry('k1', 'queued'), machine: laptop() }, { status: 202 });
    }
    if (init?.method === 'POST') {
      others.push(path);
      if (path.endsWith('/reply')) replies.push(String(init.body));
      // Laptop is away: a removal and the verdict wait in the outbox.
      if (path.endsWith('/remove') || path.endsWith('/reply')) return Response.json({ outbox: { ...entry(`k${others.length + 1}`, 'queued'), route: path.replace(/^.*\/m\/[^/]+\//, '') }, machine: laptop() }, { status: 202 });
      return Response.json({});
    }
    if (path.includes('/guide')) return Response.json({ message_id: GUIDE, guide: message.guide, snapshot });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [], asker: { session: 'ses_review', live: true } });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  resetMachineRoutes();
});

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  }
}

const draw = (outbox: ReadonlyMap<string, OutboxView>) => (
  <div className="pn-inbox">
    <ReviewPane thread={thread} message={message} outbox={outbox} codeReview onBack={() => {}} onClose={() => {}} onSent={() => void (sent += 1)} />
  </div>
);

async function render() {
  sent = 0;
  rememberMachine([GUIDE], LAPTOP_ID);
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(draw(new Map()));
  });
  await settle();
}

async function frame(outbox: ReadonlyMap<string, OutboxView>) {
  await act(async () => root!.render(draw(outbox)));
  await settle();
}

/** A global comment, through the review's own composer and its Add. */
async function comment(text: string) {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-guide-global-comment-add]')!.click());
  await settle();
  const field = document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add a global comment..."]')!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text);
  await act(async () => field.dispatchEvent(new Event('input', { bubbles: true })));
  const add = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === 'Add')!;
  await act(async () => add.click());
  await settle();
}

const having = (selector: string, words: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(words));
const errorWith = (words: string) => having('.ib-error, .ib-gerror, [role="alert"]', words).length;
const statusWith = (words: string) => having('.ib-delivered[data-outbox-line]', words).filter((el) => !el.closest('.ib-error, [role="alert"]')).length;

test.skipIf(!hasDom)("a comment on Laptop's guided review, held: a status in the review, gone once Laptop confirms", async () => {
  await render();
  await comment('Split the guard and the retry into two PRs.');
  expect(saves).toEqual([`/api/inbox/m/${LAPTOP_ID}/messages/${GUIDE}/guide/annotations`]);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(having('[role="status"][data-held-live]', SENDING).length).toBe(1);

  await frame(new Map([['k1', entry('k1', 'delivered')]]));
  expect(statusWith(SENDING)).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
});

test.skipIf(!hasDom)("refused on Laptop: the review says it once, as an error", async () => {
  await render();
  await comment('Split the guard and the retry into two PRs.');
  await frame(new Map([['k1', entry('k1', 'refused')]]));
  expect(statusWith(SENDING)).toBe(0);
  expect(having('.ib-error, .ib-delivered', REFUSED).length).toBe(1);
  expect(errorWith(REFUSED)).toBe(1);
});

/** The global comment composer opened again, and the words it holds. */
async function reopened(): Promise<string> {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-guide-global-comment-add]')!.click());
  await settle();
  return document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add a global comment..."]')!.value;
}

/** What Laptop's Inbox kept for the comment the review sent. */
const keptOnLaptop = (annotation: Record<string, unknown>) => ({
  annotation: { id: String(annotation.id), project_id: PROJECT.id, thread_id: GUIDE, message_id: GUIDE, attachment_id: '', path: '', version: 'current', guide: { title: 'Token refresh', file: '', side: 'new' }, annotation, created_at: '2026-11-20T11:00:00.000Z', updated_at: '2026-11-20T11:00:00.000Z', removed_at: null, sent_reply_id: null },
});

test.skipIf(!hasDom)('held: the composer opens empty again, so the comment cannot go twice; Laptop took it: it is listed', async () => {
  await render();
  await comment('Split the guard and the retry into two PRs.');
  expect(await reopened()).toBe('');
  const add = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === 'Add');
  if (add && !add.disabled) await act(async () => add.click());
  await settle();
  expect(written.length).toBe(1);
  const listed = () => having('.pn-inbox *', 'Split the guard and the retry into two PRs.').filter((el) => el.children.length === 0 && !el.closest('textarea')).length;
  expect(listed()).toBe(0);
  await frame(new Map([['k1', { ...entry('k1', 'delivered'), answer: keptOnLaptop(written[0]!) }]]));
  expect(listed()).toBeGreaterThan(0);
  expect(written.length).toBe(1);
});

test.skipIf(!hasDom)('refused on Laptop: the words wait in the composer again', async () => {
  await render();
  await comment('Split the guard and the retry into two PRs.');
  await frame(new Map([['k1', entry('k1', 'refused')]]));
  expect(errorWith(REFUSED)).toBe(1);
  expect(await reopened()).toBe('Split the guard and the retry into two PRs.');
});

const menuItem = (words: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((el) => el.textContent?.includes(words));
const buttonNamed = (words: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((el) => el.textContent?.trim() === words);

test.skipIf(!hasDom)('Approve, discard 1 comment… while Laptop is away: the held removal carries on, the verdict goes after it, and nothing says it failed', async () => {
  saveMode = 'kept';
  await render();
  await comment('Split the guard and the retry into two PRs.');
  expect(written.length).toBe(1);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-decision-caret]')!.click());
  await settle();
  const discard = menuItem('Approve, discard');
  expect(discard).toBeDefined();
  await act(async () => discard!.click());
  await settle();
  await act(async () => buttonNamed('Discard & approve')!.click());
  await settle();
  expect(others.map((p) => p.split('/').slice(-1)[0])).toEqual(['remove', 'reply']);
  expect(errorWith('Sending to Laptop')).toBe(0);
  expect(errorWith('not removed')).toBe(0);
  expect(sent).toBe(1);
});

const WORDS = 'Split the guard and the retry into two PRs.';
const approve = async () => act(async () => document.querySelector<HTMLButtonElement>('[data-decision-primary]')!.click());
const landed = () => new Map([['k1', { ...entry('k1', 'delivered'), answer: keptOnLaptop(written[0]!) }]]);
/** The verdict waiting: the comment's status only, nothing red, nothing sent. */
const waits = () => {
  expect(statusWith(SENDING)).toBe(1);
  expect(errorWith('The comment was not saved.')).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
  expect(replies.length).toBe(0);
  expect(sent).toBe(0);
};

test.skipIf(!hasDom)('a comment still on its way when Approve is pressed: its status stays, the verdict waits, then goes once with its words', async () => {
  await render();
  let open = () => {};
  gate = new Promise<void>((done) => (open = done));
  await comment(WORDS);
  await approve();
  open();
  await settle();
  await settle();
  waits();
  await frame(landed());
  expect(replies.length).toBe(1);
  expect(replies[0]!.includes(WORDS)).toBe(true);
  expect(sent).toBe(1);
  await frame(landed());
  expect(replies.length).toBe(1);
});

test.skipIf(!hasDom)('Approve pressed after a comment was held: kept until Laptop takes the comment, sent once with its words; a second press sends nothing more', async () => {
  await render();
  await comment(WORDS);
  await approve();
  await settle();
  waits();
  await approve();
  await settle();
  waits();
  await frame(landed());
  expect(replies.length).toBe(1);
  expect(replies[0]!.includes(WORDS)).toBe(true);
  expect(sent).toBe(1);
});

test.skipIf(!hasDom)('the held comment refused on Laptop: the verdict is not sent, the refusal is said once, and Approve can be pressed again', async () => {
  await render();
  await comment(WORDS);
  await approve();
  await settle();
  waits();
  await frame(new Map([['k1', entry('k1', 'refused')]]));
  expect(replies.length).toBe(0);
  expect(sent).toBe(0);
  expect(errorWith(REFUSED)).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(document.querySelector<HTMLButtonElement>('[data-decision-primary]')!.disabled).toBe(false);
  await approve();
  await settle();
  expect(replies.length).toBe(1);
  expect(sent).toBe(1);
});

test.skipIf(!hasDom)('leaving the review while the verdict waits: nothing is sent and nothing throws', async () => {
  await render();
  await comment(WORDS);
  await approve();
  await settle();
  waits();
  act(() => root!.unmount());
  root = null;
  host?.remove();
  await settle();
  expect(replies.length).toBe(0);
  expect(sent).toBe(0);
  await render();
  expect(document.querySelector<HTMLButtonElement>('[data-decision-primary]')!.disabled).toBe(false);
});

test.skipIf(!hasDom)('a removal held when Approve is pressed: the verdict waits for it, then goes once without the removed comment', async () => {
  saveMode = 'kept';
  await render();
  await comment(WORDS);
  const remove = document.querySelector<HTMLButtonElement>('button[title="Delete annotation"]');
  expect(remove).not.toBeNull();
  await act(async () => remove!.click());
  await settle();
  expect(others.filter((p) => p.endsWith('/remove')).length).toBe(1);
  await approve();
  await settle();
  expect(replies.length).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  await frame(new Map([['k2', entry('k2', 'delivered')]]));
  expect(replies.length).toBe(1);
  expect(replies[0]!.includes(WORDS)).toBe(false);
  expect(sent).toBe(1);
});

test.skipIf(!hasDom)('a real failure of the reviewed tick: said in red, as before', async () => {
  await render();
  const failing = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'POST' && String(input).includes('/guide/reviewed') ? Response.json({ error: 'That review was closed on Laptop.' }, { status: 409 }) : failing(input, init)) as typeof fetch;
  const tick = document.querySelector<HTMLElement>('button[aria-label="Mark as reviewed"], button[title="Mark as reviewed"]');
  expect(tick).not.toBeNull();
  await act(async () => tick!.click());
  await settle();
  expect(errorWith('That review was closed on Laptop.')).toBe(1);
  expect(statusWith('That review was closed')).toBe(0);
});
