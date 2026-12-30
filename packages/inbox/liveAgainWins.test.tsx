/**
 * A window that believes an agent is gone while the server says it is live: the fresh answer wins, with no reload,
 * and the person can always write and send. The report: a long-open window showed a working agent as gone (its
 * agents list said ended) and the person could not reply until they reloaded.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { resetReplyDraftPageForTests } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
const { setInboxAgents } = (hasDom ? await import('./agentsList') : {}) as typeof import('./agentsList');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-15T10:00:00.000Z' };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const WORDS = 'Ship the retry change after the nightly run.';

const live = (session: string, host: string) => ({ session, host, started_at: '2026-12-15T10:31:00.000Z', last_seen_at: '2026-12-15T10:50:00.000Z', busy: true, idle_since: null, wrote_thread: session === 'ses_asker' });

const asking: InboxMessageWire = {
  id: M1, project_id: PROJECT.id, thread_id: M1, reply_to: null, author: { kind: 'agent', host: 'claude-code', session: 'ses_asker', name: null },
  subject: 'Retry policy', body: 'Which retry policy should the nightly sync use?', created_at: '2026-12-15T10:41:00.000Z', resolved_at: null, idempotency_key: null, wakes: true,
};
const thread: InboxThread = { thread_id: M1, project: PROJECT, subject: 'Retry policy', thread_name: null, resolved_at: null, messages: [asking] };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let sessions: { sessions: ReturnType<typeof live>[]; asker: { session: string; live: boolean } } = { sessions: [], asker: { session: 'ses_asker', live: true } };
let replyAnswer: () => Response = () => Response.json({ reply: {}, questions: [], replayed: false });
let visibility: DocumentVisibilityState = 'visible';
let savedVisibility: PropertyDescriptor | undefined;

beforeEach(() => {
  if (!hasDom) return;
  resetReplyDraftPageForTests();
  localStorage.clear();
  posted = [];
  replyAnswer = () => Response.json({ reply: {}, questions: [], replayed: false });
  visibility = 'visible';
  savedVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      return path.endsWith('/reply') ? replyAnswer() : Response.json({ questions: [] });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, ...sessions });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  act(() => setInboxAgents(null));
  globalThis.fetch = savedFetch;
  if (savedVisibility) Object.defineProperty(document, 'visibilityState', savedVisibility);
  else delete (document as unknown as Record<string, unknown>).visibilityState;
});

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

async function render(coordinatorChat = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane coordinatorChat={coordinatorChat} thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
  await settle();
  return host;
}

function button(el: HTMLElement, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found as HTMLButtonElement;
}

async function write(el: HTMLElement) {
  // A coordinator's chat keeps its box open: no Reply to press.
  if (!el.querySelector('.ib-rbox textarea')) act(() => button(el, 'Reply').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, WORDS);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** The tab hidden, then shown: the pane's polls read again at once (data/shownPoll.ts). */
async function hideAndShow() {
  visibility = 'hidden';
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  visibility = 'visible';
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  await settle();
  await settle();
}

const replies = () => posted.filter((p) => p.path.endsWith('/reply'));
const pillRow = (el: HTMLElement, session: string) => el.querySelector(`[data-recipient-row="${session}"]`)?.querySelector('.ib-rpick-q')?.textContent ?? null;

test.skipIf(!hasDom)('the report: the agents list still says the agent ended, /sessions says it is live: no "ended", and Send sends the reply to it at once', async () => {
  // The window's agents list, read while the session was away and never read again.
  act(() =>
    setInboxAgents([
      { agents: [{ id: 'ses_asker', session: 'ses_asker', host: 'claude-code', project: { id: PROJECT.id, name: PROJECT.name }, state: 'ended', waiting: 0, live: false, started_at: null, last_seen_at: null }], total: 1, ended_today: 1 },
    ]),
  );
  // The thread's own read, first while the session was away, then once it is back.
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render();
  expect(el.querySelector('[data-session-ended]')).not.toBeNull();
  sessions = { sessions: [live('ses_asker', 'claude-code'), live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: true } };
  await hideAndShow();
  expect(el.querySelector('[data-session-ended]')).toBeNull();
  expect(el.querySelector('[data-asker-ended]')).toBeNull();
  await write(el);
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(el.querySelector('[data-recipient-list]')).toBeNull();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body).toMatchObject({ words: WORDS });
  expect(replies()[0]!.body.to).toBeUndefined();
});

test.skipIf(!hasDom)('a session refused as gone that the next /sessions read lists again: its row is live again with no reload, and a reply to it goes', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code'), live('ses_pi', 'pi')], asker: { session: 'ses_asker', live: false } };
  replyAnswer = () => {
    // It expired between two looks: the server's list drops it, and the reply aimed at it is refused.
    sessions = { ...sessions, sessions: sessions.sessions.filter((s) => s.session !== 'ses_other') };
    return Response.json({ error: 'That session is not live any more.', code: 'session_not_live' }, { status: 409 });
  };
  const el = await render();
  await write(el);
  act(() => button(el, 'Send').click());
  await settle();
  act(() => (el.querySelector('[data-recipient-row="ses_other"] .ib-rpick-name') as HTMLButtonElement).click());
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies()).toHaveLength(1);
  expect(pillRow(el, 'ses_other')).toBe('ended');
  // It polls again: the server lists it live.
  replyAnswer = () => Response.json({ reply: {}, questions: [], replayed: false });
  sessions = { ...sessions, sessions: [live('ses_other', 'claude-code'), live('ses_pi', 'pi')] };
  await hideAndShow();
  expect(pillRow(el, 'ses_other')).toBeNull();
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(replies()).toHaveLength(2);
  expect(replies()[1]!.body.to).toEqual({ host: 'claude-code', session: 'ses_other' });
});

for (const coordinatorChat of [false, true]) test.skipIf(!hasDom)(`Send while the held read says the asker ended but it is back${coordinatorChat ? ' (a coordinator\'s always-open box)' : ''}: the Send reads again and the reply goes at once, with no list and no second press`, async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render(coordinatorChat);
  expect(el.querySelector('[data-session-ended]')).not.toBeNull();
  await write(el);
  // It came back after the window's last read; the next poll has not run yet.
  sessions = { sessions: [live('ses_asker', 'claude-code'), live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: true } };
  act(() => (el.querySelector<HTMLButtonElement>('.ib-rbox [data-reply-send]') ?? button(el, 'Send')).click());
  await settle();
  await settle();
  await settle();
  expect(el.querySelector('[data-recipient-list]')).toBeNull();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body).toMatchObject({ words: WORDS });
  expect(replies()[0]!.body.to).toBeUndefined();
  // What the pane shows caught up too.
  expect(el.querySelector('[data-session-ended]')).toBeNull();
});

test.skipIf(!hasDom)('Send while the asker really ended: the read again says so, and the list opens as before with nothing sent', async () => {
  sessions = { sessions: [live('ses_other', 'claude-code')], asker: { session: 'ses_asker', live: false } };
  const el = await render();
  await write(el);
  act(() => button(el, 'Send').click());
  await settle();
  await settle();
  expect(el.querySelector('[data-recipient-list]')).not.toBeNull();
  expect(replies()).toEqual([]);
});
