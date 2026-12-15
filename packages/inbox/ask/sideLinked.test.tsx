/**
 * `/side` on a thread that lives on another of the person's linked computers (mark `side-chat`; "Side chat on a linked
 * computer's thread" in docs/agent-guides/inbox-machines.md): the words are asked in that thread's side chat, on the
 * computer that owns it, as on this computer's threads.
 *
 * Failures to catch: the question asked of this Inbox (which has no such thread) instead of the thread's computer; the
 * words posted into the thread; an older computer (no mark) asked anything, or `/side` saying other than
 * "The side chat isn't available here"; a computer that is away taking the words silently, or saying other than its
 * own words; a cold link (the thread's computer not known yet) asking this Inbox's `/ask` for a far id; Laptop's chat
 * read over the network on every one of this Inbox's `deliveries` frames instead of on its own `ask` event.
 *
 * The real useInboxAsk, ThreadPane, composer field and machine routing (inboxUrl.ts), with fetch answering for the
 * Inbox and its forward; no Inbox server. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { useAskThread, useInboxAsk } = (hasDom ? await import('./useInboxAsk') : {}) as typeof import('./useInboxAsk');
const { SideButtonContext } = (hasDom ? await import('./sideButton') : {}) as typeof import('./sideButton');
const { emitAskChange } = (hasDom ? await import('./askEvents') : {}) as typeof import('./askEvents');
const { sideOffWords } = (hasDom ? await import('./sideButton') : {}) as typeof import('./sideButton');
const { NO_SIDE_HERE } = (hasDom ? await import('./sideCommand') : {}) as typeof import('./sideCommand');
const { rememberMachine, resetMachineRoutes, setSelfMachine } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');
const { resetSkillCatalogCache, setSkillCatalogTransport, resetSkillCatalogTransport } = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');

const STUDIO = 'ibx_01K7S7D000000000000000ST01';
const LAPTOP = 'ibx_01K7S7D000000000000000AP01';
const PROJECT: InboxProject = { id: 'prj_harbor', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-15T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_laptop', name: 'Claude Code' };
const ROOT = 'msg_01K7SIDELINKEDSIDELINKED01';
const THREAD = {
  thread_id: ROOT,
  project: PROJECT,
  subject: 'Harbor search index',
  thread_name: null,
  resolved_at: null,
  messages: [{ id: ROOT, project_id: PROJECT.id, thread_id: ROOT, reply_to: null, author: AGENT, subject: 'Harbor search index', subject_question: null, body: 'The index is built on Laptop.', created_at: '2026-12-15T09:00:00.000Z', resolved_at: null, idempotency_key: null, attachments: [], questions: [] } as unknown as InboxMessageWire],
} as unknown as InboxThread;
const FAR_ASK = `/api/inbox/m/${LAPTOP}/threads/${ROOT}/ask`;

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
/** Every request the window made, in order. */
let requests: { method: string; url: string; body: Record<string, unknown> }[] = [];

beforeAll(() => {
  if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  if (hasDom) {
    resetMachineRoutes();
    resetSkillCatalogTransport();
    resetSkillCatalogCache();
    document.body.replaceChildren();
    window.sessionStorage.clear();
  }
});

/** Laptop as Studio's merged list names it: with the mark or without (an older Plannotator), online or away. */
function placeOnLaptop(marks: string[], known = true) {
  setSelfMachine(STUDIO, [{ id: STUDIO, self: true, name: 'Studio' }, { id: LAPTOP, name: 'Laptop', marks, list_cursor: 3, state: 'online' }]);
  if (known) rememberMachine([ROOT, PROJECT.id], LAPTOP);
}

/** Studio's Inbox and its forward to Laptop: `away` answers Laptop's reads and writes as the forward does while it sleeps. */
/** Laptop's agent for the thread: connected (asked there), or gone (Side dims with Laptop's reason). */
let farAgent: 'connected' | 'gone' = 'connected';

function serve(away = false) {
  requests = [];
  farAgent = 'connected';
  const turns: Record<string, unknown>[] = [];
  resetSkillCatalogCache();
  setSkillCatalogTransport(async () => []);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    requests.push({ method, url, body });
    if (url.startsWith(FAR_ASK) && away) return Response.json({ error: 'Laptop cannot be reached now.', code: 'machine_offline' }, { status: 503 });
    if (method === 'GET' && url === FAR_ASK) {
      const conversation = turns.length ? { v: 1, thread_id: ROOT, seen_at: null, turns } : null;
      const can = farAgent === 'connected';
      return Response.json({ subject: THREAD.subject, project: PROJECT.name, conversation, running: null, can_ask: can, ...(can ? {} : { ask_reason: 'not_connected' }), ask_possible: true, agent: { host: 'claude-code', name: 'Claude Code', session: 'ses_laptop' } });
    }
    if (method === 'POST' && url === FAR_ASK) {
      const turn = { id: body.turn_id, at: '2026-12-15T09:05:00.000Z', session: 'ses_laptop', host: 'claude-code', question: body.question };
      turns.push(turn);
      return Response.json({ conversation: { v: 1, thread_id: ROOT, seen_at: null, turns }, turn, provider_id: null });
    }
    if (url.includes('/draft')) return Response.json({ draft: null });
    if (url.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    return Response.json({});
  }) as typeof fetch;
}

/** The thread and the window's Ask, wired as App wires them: the side chat follows `useAskThread` of the open thread. */
function ThreadWithAsk() {
  const ask = useInboxAsk({ on: true, codeReview: false, threadId: useAskThread(ROOT), phone: false, openThread: () => {}, replyInThread: () => {} });
  return (
    <SideButtonContext.Provider value={ask.sideButton}>
      <div className="pn-inbox">
        <ThreadPane thread={THREAD} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} phone={false} onSide={ask.side} onSideWords={ask.sideWords} />
        {ask.layer}
        <span data-side-off={ask.sideButton.off ?? ''} data-side-can={ask.side ? 'yes' : 'no'} />
      </div>
    </SideButtonContext.Provider>
  );
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};
async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}
const replyBox = () => document.querySelector<HTMLTextAreaElement>('.ib-rbox:not(.ib-askbox) textarea.ib-rtext');
const footLine = () => document.querySelector<HTMLElement>('.ib-error[role="alert"]');
const chatShows = (words: string) => (document.querySelector('[data-chat-window]')?.textContent ?? '').includes(words);
/** Requests about a side chat: the thread's `/ask` here or there. */
const askRequests = () => requests.filter((r) => /\/ask(\/|$|\?)/.test(r.url));

async function show() {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<ThreadWithAsk />);
  });
  await settle();
}

async function sendReply(words: string) {
  // The reply box may be open already, with words this page kept from an earlier test's thread.
  await until(() => document.querySelector('[data-reply-button]') !== null || replyBox() !== null, 'the Reply button');
  if (!replyBox()) await act(async () => document.querySelector<HTMLElement>('[data-reply-button]')!.click());
  await until(() => replyBox() !== null, 'the reply box');
  const box = replyBox()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
    box.selectionStart = box.selectionEnd = words.length;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  await act(async () => document.querySelector<HTMLElement>('[data-reply-send]')!.click());
  await settle();
}

test.skipIf(!hasDom)("/side on Laptop's thread asks Laptop's side chat, never this Inbox's, and nothing goes to the thread", async () => {
  placeOnLaptop(['side-chat']);
  serve();
  await show();
  await until(() => requests.some((r) => r.method === 'GET' && r.url === FAR_ASK), "the chat read on Laptop");
  await sendReply('/side Why build the index on Laptop?');
  await until(() => chatShows('Why build the index on Laptop?'), 'the side chat showing the words');
  expect(askRequests().filter((r) => r.method === 'POST').map((r) => [r.url, r.body.question])).toEqual([[FAR_ASK, 'Why build the index on Laptop?']]);
  // This Inbox's own `/ask` is never asked for Laptop's thread, and no reply went to the thread.
  expect(askRequests().every((r) => r.url.startsWith(FAR_ASK))).toBe(true);
  expect(requests.filter((r) => r.method === 'POST' && /\/reply$/.test(r.url))).toEqual([]);
  expect(footLine()).toBeNull();
});

test.skipIf(!hasDom)('an older Laptop (no mark) is asked nothing: /side says the side chat is not available here and keeps the words', async () => {
  placeOnLaptop([]);
  serve();
  await show();
  await sendReply('/side Why build the index on Laptop?');
  await until(() => footLine() !== null, 'the line under the box');
  expect(footLine()!.textContent).toContain(NO_SIDE_HERE);
  expect(askRequests()).toEqual([]);
  expect(replyBox()!.value).toBe('/side Why build the index on Laptop?');
});

test.skipIf(!hasDom)('Laptop away: /side says so in the forward\'s words, keeps the words, and nothing is asked', async () => {
  placeOnLaptop(['side-chat']);
  serve(true);
  await show();
  await until(() => requests.some((r) => r.url === FAR_ASK), "the chat read on Laptop");
  await sendReply('/side Why build the index on Laptop?');
  await until(() => footLine() !== null, 'the line under the box');
  expect(footLine()!.textContent).toContain('Laptop cannot be reached now.');
  expect(askRequests().filter((r) => r.method === 'POST')).toEqual([]);
  expect(replyBox()!.value).toBe('/side Why build the index on Laptop?');
});

test.skipIf(!hasDom)("a cold link: nothing is asked until the thread's computer is known, then Laptop is", async () => {
  placeOnLaptop(['side-chat'], false);
  serve();
  await show();
  expect(askRequests()).toEqual([]);
  rememberMachine([ROOT, PROJECT.id], LAPTOP);
  // The machines' facts move (as the merged list's next read does): the window places the thread and reads its chat there.
  placeOnLaptop(['side-chat', 'run-steps']);
  await until(() => requests.some((r) => r.url === FAR_ASK), "the chat read on Laptop");
  expect(askRequests().every((r) => r.url.startsWith(FAR_ASK))).toBe(true);
});

test.skipIf(!hasDom)("Laptop's chat is read on its own change, not on each of this Inbox's deliveries frames", async () => {
  placeOnLaptop(['side-chat']);
  serve();
  await show();
  await until(() => requests.some((r) => r.url === FAR_ASK), "the chat read on Laptop");
  const reads = () => requests.filter((r) => r.method === 'GET' && r.url === FAR_ASK).length;
  const before = reads();
  // A `deliveries` frame, a reconnect: anything here may have moved (null), nothing of Laptop's chat.
  for (let i = 0; i < 3; i++) await act(async () => emitAskChange(null));
  await settle();
  expect(reads()).toBe(before);
  // Laptop says its chat changed (its `ask` event, passed on here): read once more.
  await act(async () => emitAskChange(ROOT));
  await until(() => reads() === before + 1, 'the chat read again on its change');
});

test.skipIf(!hasDom)("Laptop's agent leaving dims Side with its reason, and coming back lets it ask, with no reopen and no read between", async () => {
  placeOnLaptop(['side-chat']);
  serve();
  await show();
  const side = () => document.querySelector<HTMLElement>('[data-side-off]')!;
  const reads = () => requests.filter((r) => r.method === 'GET' && r.url === FAR_ASK).length;
  await until(() => reads() > 0 && side().dataset.sideOff === '', 'Side on');
  // The agent on Laptop leaves: Laptop's Inbox says the thread's `ask` changed (its askability), and Side dims.
  farAgent = 'gone';
  await act(async () => emitAskChange(ROOT));
  await until(() => side().dataset.sideOff === sideOffWords('not_connected', 'claude-code'), 'Side dimmed with the reason');
  // Nothing about that thread changes: this Inbox's deliveries frames read nothing.
  const still = reads();
  for (let i = 0; i < 3; i++) await act(async () => emitAskChange(null));
  await settle();
  expect(reads()).toBe(still);
  // It comes back.
  farAgent = 'connected';
  await act(async () => emitAskChange(ROOT));
  await until(() => side().dataset.sideOff === '', 'Side on again');
  expect(side().dataset.sideCan).toBe('yes');
  expect(reads()).toBe(still + 1);
});
