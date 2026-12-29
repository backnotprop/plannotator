/**
 * Files in a New message to a linked computer, in the real dialog (owner's report: "Can't send images across
 * computers … I had to remove the image in order to send it"). Compose uploads its files to this Inbox whatever its
 * To says; the Send names them in `uploads` and goes through the forward (`/api/inbox/m/<id>/messages`), whose
 * outbox carries the files there. Here: a restored draft's picture stays on its tile and rides a Send to a running
 * agent on the other computer, To picked after the file was there; a new session there takes files too (no "Files
 * can't go" stop); a refusal from there shows its words and keeps the message and its files; a Send held while that
 * computer sleeps, then cancelled, puts the files back in Drafts with the words; "Send to that thread" into a thread
 * there, after the Send was refused for its name, goes under its own key with the files. A thread mentioned in the
 * words goes the same ways: its reference is for the agent on that computer, not for one here.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeLaunch, InboxComposeProject, InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import type { DraftView, MachineView } from './api';
import type { ComposeHeld, ComposeJoined, ComposeSent } from './compose/ComposeDialog';
import type { InboxToastModel } from './components/Toast';
import { INBOX_THREAD_MENTION_WORDS as W } from '@plannotator/core/inbox-thread-mention';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { heldLaunchToast } = (hasDom ? await import('./compose/heldLaunch') : {}) as typeof import('./compose/heldLaunch');
const { setSelfMachine, resetMachineRoutes, rememberMachine } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('./compose/useMachineLaunches') : {}) as typeof import('./compose/useMachineLaunches');

const SELF = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const ATLAS = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const UPLOAD = 'upl_01ARZ3NDEKTSV4RRFFQ69G5FU1';

const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: false, state: 'online', since: '2026-11-30T09:10:00.000Z', reason: null, version: '0.30.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over }) as MachineView;
const SELF_VIEW = view(SELF, 'Studio', { self: true, launch: null });
const live = (session: string, label: string) => ({ session, host: 'claude-code', label, busy: false, started_at: '2026-11-30T08:00:00.000Z', last_seen_at: '2026-11-30T09:00:00.000Z', idle_since: null, last_thread: null });
const HERE_LAUNCH: InboxComposeLaunch = { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [{ id: 'prj_qd', name: 'quill-docs', root: '/Users/me/quill-docs', exists: true }] };
const ATLAS_LAUNCH: InboxComposeLaunch = { agents: [{ agent: 'claude-code', name: 'Claude Code' }], projects: [{ id: 'prj_hb', name: 'harbor', root: '/Users/laptop/harbor', exists: true }] };
const ATLAS_LIVE: InboxComposeProject[] = [{ project: { id: 'prj_hb', name: 'harbor', root: '/Users/laptop/harbor' }, sessions: [live('ses_certs', 'Staging certs')] }];

/** A draft saved earlier with a pasted picture, To not chosen yet. */
const DRAFT = {
  v: 1,
  id: 'drf_01ARZ3NDEKTSV4RRFFQ69G5FT2',
  created_at: '2026-11-30T09:00:00.000Z',
  updated_at: '2026-11-30T09:00:00.000Z',
  body: 'The chart is off by one.',
  to: null,
  project: null,
  files: [{ upload_id: UPLOAD, name: 'shot.png', size: 12, kind: 'image', sha256: 'a'.repeat(64), created_at: '2026-11-30T09:00:00.000Z', media_type: 'image/png', width: 2, height: 3 }],
  status: 'none',
} as unknown as DraftView;

/** Laptop's open thread named "Export": the person started it with the running agent there, which answered. */
const ROOT_ID = 'msg_01ARZ3NDEKTSV4RRFFQ69G5FR1';
const ANSWER_ID = 'msg_01ARZ3NDEKTSV4RRFFQ69G5FR2';
function holderThread(): InboxThread {
  const project = { id: 'prj_hb', key: 'harbor-abcdef', name: 'harbor', root: '/Users/laptop/harbor', created_at: '2026-11-30T08:00:00.000Z' };
  const base = { project_id: project.id, thread_id: ROOT_ID, subject_question: null, resolved_at: null };
  const first = { ...base, id: ROOT_ID, reply_to: null, author: { kind: 'person' }, subject: 'Export', body: 'Fix the export.', created_at: '2026-11-30T08:30:00.000Z', idempotency_key: 'e1', to: { host: 'claude-code', session: 'ses_certs' }, started_by_person: true, thread_name: 'Export' } as InboxMessageWire;
  const answer = { ...base, id: ANSWER_ID, reply_to: ROOT_ID, author: { kind: 'agent', host: 'claude-code', session: 'ses_certs', name: null }, subject: null, body: 'On it.', created_at: '2026-11-30T08:31:00.000Z', idempotency_key: 'e2' } as InboxMessageWire;
  return { thread_id: ROOT_ID, project, subject: 'Export', thread_name: 'Export', resolved_at: null, messages: [first, answer] };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let requests: { method: string; path: string; body: Record<string, any> | null }[] = [];
let sendAnswer: () => Response;
let replyAnswer: () => Response;
let sent: ComposeSent[] = [];
let held: ComposeHeld[] = [];
let joined: ComposeJoined[] = [];

beforeEach(() => {
  if (!hasDom) return;
  window.localStorage.clear();
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine(SELF);
  requests = [];
  sent = [];
  held = [];
  joined = [];
  sendAnswer = () => Response.json({ thread_id: 'msg_01ARZ3NDEKTSV4RRFFQ69G5FT1' });
  replyAnswer = () => Response.json({ reply: {}, questions: [], replayed: false });
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    requests.push({ method, path, body });
    if (method === 'POST') {
      if (path === `/api/inbox/m/${ATLAS}/messages`) return sendAnswer();
      if (path === `/api/inbox/m/${ATLAS}/messages/${ANSWER_ID}/reply`) return replyAnswer();
      if (path.startsWith('/api/inbox/outbox/')) return Response.json({ entry: { key: 'k1', state: 'cancelled' } });
      if (/^\/api\/inbox\/drafts\/[^/]+$/.test(path)) return Response.json({ draft: { ...DRAFT, ...body, id: path.split('/').pop(), updated_at: '2026-11-30T09:05:00.000Z' } });
      return Response.json({ ok: true });
    }
    if (path.startsWith(`/api/inbox/m/${ATLAS}/threads/${ROOT_ID}`)) return Response.json({ serverSession: 't', cursor: 2, thread: holderThread() });
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: SELF, machines: [SELF_VIEW, view(ATLAS, 'Laptop')] });
    if (path.startsWith(`/api/inbox/m/${ATLAS}/sessions`)) return Response.json({ serverSession: 't', home: '/Users/laptop', projects: ATLAS_LIVE, launch: ATLAS_LAUNCH });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: [], launch: HERE_LAUNCH });
    if (path.startsWith('/api/inbox/skills')) return Response.json({ skills: [] });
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
});

const inDialog = (selector: string) => document.querySelector('dialog[data-compose]')?.querySelector<HTMLElement>(selector) ?? null;
const click = (el: HTMLElement | null) => {
  if (!el) throw new Error('nothing to click');
  act(() => el.click());
};
const messagePosts = () => requests.filter((r) => r.method === 'POST' && r.path === `/api/inbox/m/${ATLAS}/messages`);

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Compose reopened from the draft with the picture; Laptop's agents read. */
async function openDraft(draft: DraftView = DRAFT) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<ComposeDialog request={{ draft }} phone={false} current={null} lastSent={null} home="/Users/me" launchTip={null} onSent={(s) => sent.push(s)} onHeld={(h) => held.push(h)} onJoined={(j) => joined.push(j)} onSaved={() => {}} onDeleted={() => {}} onClose={() => {}} />);
  });
  await until(() => inDialog('[data-compose-to]:not([data-loading])') !== null, 'To');
  await until(() => requests.some((r) => r.path.startsWith(`/api/inbox/m/${ATLAS}/sessions`)), "Laptop's read");
  expect(inDialog('[data-compose-file-name="shot.png"]')).not.toBeNull();
}

/** The same draft, its words naming a thread of Laptop and one of this computer. */
const FAR_THREAD = 'msg_01ARZ3NDEKTSV4RRFFQ69G5FM1';
const NEAR_THREAD = 'msg_01ARZ3NDEKTSV4RRFFQ69G5FM2';
const MENTIONS = [
  { thread_id: FAR_THREAD, title: 'Certs', label: 'Certs', at: 5, machine: ATLAS },
  { thread_id: NEAR_THREAD, title: 'Rate limit', label: 'Rate limit', at: 15, machine: SELF },
];
const MENTIONING = { ...DRAFT, body: 'Read Certs and Rate limit', mentions: MENTIONS } as DraftView;

/** The held answer of a computer that sleeps. */
const heldThere = () =>
  new Response(JSON.stringify({ outbox: { key: 'k1', machine: ATLAS, route: 'messages', state: 'queued', queued_at: '2026-11-30T09:06:00.000Z', settled_at: null, status: null, answer: null }, machine: view(ATLAS, 'Laptop', { state: 'offline' }) }), {
    status: 202,
    headers: { 'Content-Type': 'application/json' },
  });

/** To: on Laptop, its running agent, or (`start`) a new Claude Code session there. */
async function pickOnLaptop(start = false) {
  click(inDialog('button[data-compose-to]'));
  await until(() => inDialog(`[data-compose-switch="${ATLAS}"]`) !== null, 'the switch');
  click(inDialog(`[data-compose-switch="${ATLAS}"]`));
  click(inDialog(start ? '[data-compose-start="claude-code"]' : '[data-compose-session="ses_certs"]'));
}

test.skipIf(!hasDom)("a restored draft's picture, To then set to the other computer's running agent: the tile stays and the Send carries it, with no error", async () => {
  await openDraft();
  await pickOnLaptop();
  expect(inDialog('[data-compose-file-name="shot.png"]')).not.toBeNull();
  click(inDialog('[data-compose-send]'));
  await until(() => sent.length === 1, 'the send');
  expect(messagePosts().map((r) => [r.body!.to, r.body!.uploads])).toEqual([[{ host: 'claude-code', session: 'ses_certs' }, [UPLOAD]]]);
  expect(sent[0]).toMatchObject({ machine: ATLAS });
  expect(inDialog('[data-compose-error]')).toBeNull();
});

test.skipIf(!hasDom)('a new session on the other computer takes the files too: the Send goes with them, never stopped before it', async () => {
  await openDraft();
  await pickOnLaptop(true);
  click(inDialog('[data-compose-send]'));
  await until(() => sent.length === 1 || inDialog('[data-compose-error]') !== null, 'the send');
  expect(inDialog('[data-compose-error]')).toBeNull();
  expect(messagePosts().map((r) => [r.body!.to, r.body!.uploads])).toEqual([[{ launch: { agent: 'claude-code', project_id: 'prj_hb' } }, [UPLOAD]]]);
  expect(sent[0]).toMatchObject({ launched: true, machine: ATLAS });
});

test.skipIf(!hasDom)('the other computer refuses the file: its words show, and the message, its To and its picture stay for another try', async () => {
  sendAnswer = () => Response.json({ code: 'upload_too_large', error: 'Not attached: a file is at most 100 MB.' }, { status: 413 });
  await openDraft();
  await pickOnLaptop();
  click(inDialog('[data-compose-send]'));
  await until(() => inDialog('[data-compose-error]') !== null, 'the refusal');
  expect(inDialog('[data-compose-error]')!.textContent).toBe('Not attached: a file is at most 100 MB.');
  expect(sent).toEqual([]);
  expect((inDialog('textarea') as HTMLTextAreaElement).value).toBe('The chart is off by one.');
  expect(inDialog('[data-compose-file-name="shot.png"]')).not.toBeNull();
  expect(inDialog('button[data-compose-to]')!.getAttribute('data-compose-to')).toBe('ses_certs');
});

test.skipIf(!hasDom)('held while the other computer sleeps, then cancelled: the picture goes back in Drafts with the words', async () => {
  sendAnswer = heldThere;
  await openDraft();
  await pickOnLaptop();
  click(inDialog('[data-compose-send]'));
  await until(() => held.length === 1, 'the held answer');
  expect(held[0]).toMatchObject({ key: 'k1', queued: true, files: [UPLOAD] });
  const shown: Omit<InboxToastModel, 'id'>[] = [];
  const { toast } = heldLaunchToast(held[0]!, (t) => shown.push(t), () => {});
  const before = requests.length;
  await act(async () => toast.action!.onPress());
  await until(() => shown.length === 1, 'the cancelled toast');
  const saved = requests.slice(before).find((r) => r.method === 'POST' && /^\/api\/inbox\/drafts\/drf_/.test(r.path));
  expect(saved!.body).toMatchObject({ body: 'The chart is off by one.', files: [UPLOAD] });
  expect(shown[0]!.lead).toBe('Cancelled. Nothing was sent; your words are in Drafts.');
});

test.skipIf(!hasDom)("Send to that thread into the other computer's thread: the press has its own key, not the refused Send's (which that computer's outbox holds for the Send's route), the same again on a retry, and the picture goes with it", async () => {
  // The window's list already placed Laptop's thread, as it does for every linked computer's thread.
  rememberMachine([ROOT_ID, ANSWER_ID], ATLAS);
  sendAnswer = () => Response.json({ code: 'thread_name_taken', error: 'Another open thread in this project is already named "Export".', field: 'thread_name', thread_id: ROOT_ID }, { status: 409 });
  let fails = 1;
  replyAnswer = () => (fails-- > 0 ? Response.json({ code: 'machine_unreachable', error: 'Laptop did not answer.' }, { status: 503 }) : Response.json({ reply: {}, questions: [], replayed: false }));
  await openDraft();
  await pickOnLaptop();
  const name = inDialog('input[aria-label="Thread name"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Export');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  click(inDialog('[data-compose-send]'));
  await until(() => inDialog('[data-compose-thread-name-join]') !== null, 'the offer');
  click(inDialog('[data-compose-thread-name-join]'));
  await until(() => inDialog('[data-compose-error]') !== null, 'the failed press');
  click(inDialog('[data-compose-thread-name-join]'));
  await until(() => joined.length === 1, 'the retried press');
  const sendKey = messagePosts()[0]!.body!.idempotency_key as string;
  const replies = requests.filter((r) => r.method === 'POST' && r.path === `/api/inbox/m/${ATLAS}/messages/${ANSWER_ID}/reply`);
  expect(replies.map((r) => r.body!.uploads)).toEqual([[UPLOAD], [UPLOAD]]);
  const keys = replies.map((r) => r.body!.idempotency_key as string);
  expect(keys[0]).not.toBe(sendKey);
  expect(keys[1]).toBe(keys[0]);
});

test.skipIf(!hasDom)("mentioned threads are referenced for the agent on the other computer: its own it reads, one of a computer it is not linked to it cannot", async () => {
  await openDraft(MENTIONING);
  await pickOnLaptop();
  expect(inDialog('[data-mention-unreadable]')?.textContent).toContain('Rate limit');
  click(inDialog('[data-compose-send]'));
  await until(() => sent.length === 1, 'the send');
  const body = messagePosts()[0]!.body!.body as string;
  expect(body).toContain(W.read(FAR_THREAD));
  expect(body).not.toContain(W.read(NEAR_THREAD));
});

test.skipIf(!hasDom)('held while the other computer sleeps, then cancelled: the draft holds the mentions again', async () => {
  sendAnswer = heldThere;
  await openDraft(MENTIONING);
  await pickOnLaptop();
  click(inDialog('[data-compose-send]'));
  await until(() => held.length === 1, 'the held answer');
  const { toast } = heldLaunchToast(held[0]!, () => {}, () => {});
  const before = requests.length;
  await act(async () => toast.action!.onPress());
  const saved = () => requests.slice(before).find((r) => r.method === 'POST' && /^\/api\/inbox\/drafts\/drf_/.test(r.path));
  await until(() => saved() !== undefined, 'the save');
  expect(saved()!.body).toMatchObject({ body: MENTIONING.body, mentions: MENTIONS });
});

test.skipIf(!hasDom)('Send to that thread gives its agent the references too', async () => {
  rememberMachine([ROOT_ID, ANSWER_ID], ATLAS);
  sendAnswer = () => Response.json({ code: 'thread_name_taken', error: 'Another open thread in this project is already named "Export".', field: 'thread_name', thread_id: ROOT_ID }, { status: 409 });
  await openDraft({ ...MENTIONING, thread_name: 'Export' });
  await pickOnLaptop();
  click(inDialog('[data-compose-send]'));
  await until(() => inDialog('[data-compose-thread-name-join]') !== null, 'the offer');
  click(inDialog('[data-compose-thread-name-join]'));
  await until(() => joined.length === 1, 'the press');
  const reply = requests.find((r) => r.method === 'POST' && r.path === `/api/inbox/m/${ATLAS}/messages/${ANSWER_ID}/reply`);
  expect(reply!.body!.words).toContain(W.read(FAR_THREAD));
});
