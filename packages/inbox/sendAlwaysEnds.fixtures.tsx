/** Fake Inbox and thread window shared by sendAlwaysEnds and replyDuringSend. */
import { expect } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxQuestion, InboxReplyDraft, InboxThread } from '@plannotator/core/inbox-types';
import { setWriteIdleForTests } from './apiWrite';
import { resetLoneInboxQueryClientForTests } from './data/client';
import { sendErrors, unconfirmed } from './data/actions/sendLanded';

export const hasDom = typeof document !== 'undefined';
export const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

/** The limit in these tests; the Send must end well within LIMIT + the read back. */
export const LIMIT = 300;
export const MAY_HAVE_GONE = 'The reply may not have gone. Send again: it looks for this one first, so it is not sent twice.';

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-27T09:00:00.000Z' };
const A: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
export const THREAD = 'msg_01M7SA0000000000000000001';
export const ASKED = 'msg_01M7SA0000000000000000002';
const CARD = ['Which region first?', '', ':::question', 'Which region should go first?', '', '- [ ] eu-west', '- [ ] us-east', ':::'].join('\n');

/** Session B, whose question a two-session Send answers in its own reply before the words go to A. */
const B: Extract<InboxAuthor, { kind: 'agent' }> = { kind: 'agent', host: 'claude-code', session: 'ses_b', name: 'Claude Code' };
const ASKED_B = 'msg_01M7SA0000000000000000003';

function questions(revision: number, messageId = ASKED, asker = A.session): InboxQuestion[] {
  return parseInboxQuestionBlocks(CARD).map(
    (q) =>
      ({
        key: q.key,
        position: q.position,
        kind: q.kind,
        prompt: q.prompt,
        context: q.parsed.context,
        choices: q.parsed.choices,
        recommendation: null,
        suggested_text: null,
        stopped: q.stopped,
        holds_up: q.holds_up,
        asked_by_agent_id: asker,
        orphaned: false,
        state: 'picked',
        answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [q.parsed.choices[0]!.label] },
        revision,
        sent_revision: 0,
        picked_by: 'person',
        picked_at: '2026-11-27T10:03:00.000Z',
        sent_reply_id: null,
        message_id: messageId,
        superseded_by: null,
      }) as unknown as InboxQuestion,
  );
}

const agentMessage = (id: string, body: string, revision?: number): InboxMessageWire => ({
  id,
  project_id: PROJECT.id,
  thread_id: THREAD,
  reply_to: id === THREAD ? null : THREAD,
  author: A,
  subject: id === THREAD ? 'Rollout order' : null,
  body,
  created_at: id === THREAD ? '2026-11-27T10:01:00.000Z' : '2026-11-27T10:02:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  ...(revision === undefined ? {} : { questions: questions(revision) }),
});

/** The thread as the fake Inbox holds it: the agent's messages and every reply it wrote. */
export function threadNow(asks: boolean, revision: number): InboxThread {
  const replies = [...stored.values()].map(
    (r, i) =>
      ({
        id: r.id,
        project_id: PROJECT.id,
        thread_id: THREAD,
        reply_to: ASKED,
        author: { kind: 'person' },
        subject: null,
        body: r.words,
        created_at: `2026-11-27T10:1${i}:00.000Z`,
        resolved_at: null,
        idempotency_key: r.key,
      }) as InboxMessageWire,
  );
  return {
    thread_id: THREAD,
    project: PROJECT,
    subject: 'Rollout order',
    thread_name: null,
    resolved_at: null,
    messages: [
      agentMessage(THREAD, 'The rollout plan is ready.'),
      // Two sessions: B asked first, then A wrote last (the words answer A).
      ...(inbox.twoSessions ? [{ ...agentMessage(ASKED_B, CARD), author: B, created_at: '2026-11-27T10:01:30.000Z', questions: questions(revision, ASKED_B, B.session) }] : []),
      agentMessage(ASKED, asks ? CARD : 'Both regions are built.', asks ? revision : undefined),
      ...replies,
    ],
  };
}

type ReplyMode = 'ok' | 'hang' | 'land-then-hang' | 'conflict-then-ok' | 'conflict-then-hang' | 'refuse-4xx' | 'refused';

export const WORDS = 'eu-west first, then us-east.';

/** Settings and draft state the tests can change while a request is in flight. */
export let inbox: {
  root: Root | null;
  host: HTMLElement | null;
  replyMode: ReplyMode;
  /** Answers for the next POSTs, before replyMode takes over. */
  replyModes: ReplyMode[];
  twoSessions: boolean;
  /** The live sessions read answers without its list (an Inbox that answers it in another shape). */
  sessionsBroken: boolean;
  /** Hold a read with the thread as it was when asked, as on a slow link. */
  threadGate: Promise<void> | null;
  threadFails: boolean;
  draftSaveHangs: boolean;
  messageHangs: boolean;
  hungBody: { key: string; words: string } | null;
  draftNow: string | null;
};
let savedFetch: typeof fetch;
/** The fake Inbox's replies, by idempotency key: one per key, as the store keeps them. */
export let stored: Map<string, { id: string; key: string; words: string }>;
export let replyPosts: { key: string; words: string; revisions: number[] }[];
export let threadReads: number;
export let messagePosts: { key: string; body: string }[];
let revision: number;

/** A request whose connection died without a word: it never answers, and ends only when the window gives it up. */
function silent(init?: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    if (signal.aborted) reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true });
  });
}

export function write(key: string, words: string): Response {
  const had = stored.get(key);
  if (!had) store(key, words);
  return Response.json({ message_id: ASKED, questions: [], reply: { id: stored.get(key)!.id }, replayed: !!had });
}

export function store(key: string, words: string): void {
  stored.set(key, { id: `msg_reply_${stored.size + 1}`, key, words });
  if (inbox.draftNow !== null && inbox.draftNow.trim() === words.trim()) inbox.draftNow = null;
}

export function landLate(): void {
  if (inbox.hungBody && !stored.has(inbox.hungBody.key)) store(inbox.hungBody.key, inbox.hungBody.words);
}

export function startInbox() {
  if (!hasDom) return;
  setWriteIdleForTests(LIMIT);
  inbox = {
    root: null, host: null, replyMode: 'ok', replyModes: [], twoSessions: false, sessionsBroken: false,
    threadGate: null, threadFails: false, draftSaveHangs: false, messageHangs: false,
    hungBody: null, draftNow: WORDS,
  };
  stored = new Map();
  replyPosts = [];
  threadReads = 0;
  messagePosts = [];
  revision = 1;
  savedFetch = globalThis.fetch;
  const draft = (body: string | null): InboxReplyDraft | null => (body === null ? null : { v: 1, thread_id: THREAD, body, created_at: '2026-11-27T10:05:00.000Z', updated_at: '2026-11-27T10:05:00.000Z' });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // A thread's first read may ask for its owner (`?machines=1`): matched by pathname.
    const path = String(input).split('?')[0]!;
    const post = init?.method === 'POST';
    if (path.includes('/draft') && post && inbox.draftSaveHangs) return silent(init);
    if (path.endsWith('/draft/delete') && post) {
      inbox.draftNow = null;
      return Response.json({ ok: true, deleted: true });
    }
    // The box opens holding a saved draft; a save is taken as it is.
    if (path.includes('/draft') && post) {
      const save = JSON.parse(String(init!.body)) as { body: string; base?: string | null };
      // As the Inbox does: a save over a draft that is gone (sent or discarded elsewhere) is refused.
      if (save.base && inbox.draftNow === null) return Response.json({ error: 'The draft changed.', code: 'draft_conflict' }, { status: 409 });
      inbox.draftNow = save.body;
    }
    if (path.includes('/draft')) return Response.json({ serverSession: 's', draft: draft(inbox.draftNow) });
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions') && inbox.sessionsBroken) return Response.json({ serverSession: 's' });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    if (path.endsWith(`/threads/${THREAD}/message`) && post) {
      const body = JSON.parse(String(init!.body)) as { idempotency_key: string; body: string };
      messagePosts.push({ key: body.idempotency_key, body: body.body });
      if (inbox.messageHangs) return silent(init);
      return write(body.idempotency_key, body.body);
    }
    if (path.endsWith('/reply') && post) {
      const body = JSON.parse(String(init!.body)) as { idempotency_key: string; words: string; questions: { revision: number }[] };
      replyPosts.push({ key: body.idempotency_key, words: body.words, revisions: body.questions.map((q) => q.revision) });
      const first = replyPosts.length === 1;
      const replyMode = inbox.replyModes.shift() ?? inbox.replyMode;
      if (replyMode === 'hang') {
        inbox.hungBody = { key: body.idempotency_key, words: body.words };
        return silent(init);
      }
      if (replyMode === 'refused') throw new TypeError('Load failed');
      if (replyMode === 'refuse-4xx') return Response.json({ error: "EACCES: permission denied, open '/work/inbox/threads/x.jsonl'", code: 'validation_error' }, { status: 400 });
      if (replyMode === 'land-then-hang') {
        write(body.idempotency_key, body.words);
        return silent(init);
      }
      if ((replyMode === 'conflict-then-ok' || replyMode === 'conflict-then-hang') && first) {
        // Another client saved the same answer meanwhile: the Inbox's revision moved on.
        revision = 2;
        return Response.json({ error: 'That question changed since you read it.', code: 'question_revision_conflict' }, { status: 409 });
      }
      if (replyMode === 'conflict-then-hang') return silent(init);
      return write(body.idempotency_key, body.words);
    }
    if (path.endsWith(`/threads/${THREAD}`) && !post) {
      threadReads += 1;
      if (inbox.threadFails) throw new TypeError('Load failed');
      const asOfAsking = threadNow(inbox.replyMode.startsWith('conflict'), revision);
      if (inbox.threadGate) await inbox.threadGate;
      return Response.json({ serverSession: 's', thread: asOfAsking });
    }
    return Response.json({});
  }) as typeof fetch;
}

export async function stopInbox() {
  if (!hasDom) return;
  act(() => inbox.root?.unmount());
  inbox.host?.remove();
  inbox.root = null;
  inbox.host = null;
  // Words a failed Send saved back land on the stub before the real fetch is back.
  await new Promise((resolve) => setTimeout(resolve, 50));
  globalThis.fetch = savedFetch;
  setWriteIdleForTests(null);
  // A Send given up outlives its pane (it may still land): each case starts with none.
  unconfirmed.clear();
  sendErrors.clear();
  // Each case reuses the thread id. A sent preview survives unmount until a read confirms it.
  resetLoneInboxQueryClientForTests();
}

export async function settle(turns = 4, ms = 20) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }
}

export const pane = (asks: boolean, chat = false) => (
  <div className="pn-inbox">
    <ThreadPane coordinatorChat={chat} thread={threadNow(asks, 1)} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone />
  </div>
);

/** The thread open (the box opens holding its draft, when there is one). */
export async function mount(asks = false, chat = false): Promise<HTMLElement> {
  inbox.host = document.createElement('div');
  document.body.appendChild(inbox.host);
  act(() => {
    inbox.root = createRoot(inbox.host!);
    inbox.root.render(pane(asks, chat));
  });
  await settle();
  return inbox.host;
}

export async function open(asks = false): Promise<HTMLElement> {
  const el = await mount(asks);
  expect(!!el.querySelector('.ib-rbox textarea')).toBe(true);
  return el;
}

/** The thread read again (the live stream after a record), drawn with every reply the fake Inbox holds now. */
export async function readAgain(): Promise<void> {
  act(() => inbox.root!.render(pane(false)));
  await settle(6);
}

/** The person leaves the thread (the pane goes). */
export function leave(): void {
  act(() => inbox.root?.unmount());
  inbox.host?.remove();
  inbox.root = null;
  inbox.host = null;
}

export const liveText = (el: HTMLElement) => [...el.querySelectorAll('[aria-live]')].map((n) => n.textContent).join(' ');
/** The thread's foot offers the kept draft ("Edit draft") rather than an empty Reply. */
export const footDraft = (el: HTMLElement) => [...el.querySelectorAll('.ib-pfoot button')].some((b) => b.textContent?.replace(/\s+/g, ' ').trim() === 'Edit draft');

export const type = (el: HTMLElement, words: string) =>
  act(() => {
    const field = el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

/** What the person is left with: the line under the box, the box's words, and whether Send can be pressed. */
export function state(el: HTMLElement) {
  const alert = el.querySelector<HTMLElement>('.ib-pfoot .ib-error[role="alert"]');
  const line = alert ? [...alert.childNodes].filter((n) => !(n instanceof HTMLElement && n.matches('[data-error-details]'))).map((n) => n.textContent).join('').trim() : null;
  const send = el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]');
  return { line, words: el.querySelector<HTMLTextAreaElement>('.ib-rbox textarea')?.value ?? null, sendable: !!send && !send.disabled };
}

/** The Send is on its way (its button there and dim); after a Send that went, the box closes and no button is left. */
export const busy = (el: HTMLElement) => !!el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]')?.disabled;

export const pressSend = async (el: HTMLElement) => {
  const send = el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]');
  expect(!!send && !send.disabled).toBe(true);
  await act(async () => send!.click());
};

/** Waits (in real time) until `done` holds, at most `ms`. */
export async function until(done: () => boolean, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await settle(1, 25);
}

export const OTHER = 'msg_01M7SA0000000000000000009';
const OTHER_ASKED = 'msg_01M7SA0000000000000000010';
export const OTHER_WORDS = 'Bill monthly.';
const otherThread = (): InboxThread => ({
  thread_id: OTHER,
  project: PROJECT,
  subject: 'Billing',
  thread_name: null,
  resolved_at: null,
  messages: [
    { ...agentMessage(THREAD, 'Billing is next.'), id: OTHER, thread_id: OTHER, subject: 'Billing' },
    { ...agentMessage(ASKED, 'Monthly or yearly?'), id: OTHER_ASKED, thread_id: OTHER, reply_to: OTHER },
  ],
});
export const otherPane = () => (
  <div className="pn-inbox">
    <ThreadPane thread={otherThread()} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone />
  </div>
);
/** A second thread, with its own draft; its replies never answer (`otherPosts` counts them, `otherDraftWrites` its draft's writes). */
export let otherPosts = 0;
export let otherDraftWrites: string[] = [];
export function withOther(): void {
  const inner = globalThis.fetch;
  otherPosts = 0;
  otherDraftWrites = [];
  const draft = { v: 1, thread_id: OTHER, body: OTHER_WORDS, created_at: '2026-11-27T10:05:00.000Z', updated_at: '2026-11-27T10:05:00.000Z' };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const at = String(input).split('?')[0]!;
    if (at.includes(`/messages/${OTHER_ASKED}/reply`)) {
      otherPosts += 1;
      return silent(init);
    }
    if (at.endsWith(`/threads/${OTHER}`)) return Response.json({ serverSession: 's', thread: otherThread() });
    if (at.includes(`/threads/${OTHER}/draft`)) {
      if (init?.method === 'POST') otherDraftWrites.push(at);
      return Response.json({ serverSession: 's', draft });
    }
    return inner(input, init);
  }) as typeof fetch;
}
