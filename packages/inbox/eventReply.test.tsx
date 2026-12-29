/**
 * Replying to a super thread's event. No session wrote it, so without an agent nobody gets the reply. The failures
 * these catch: no way to start one, one started unpicked, and the line claiming the feed will read the reply.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { resetReplyDraftPageForTests } = (hasDom ? await import('./replyDraft') : {}) as typeof import('./replyDraft');
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-10-11T10:00:00.000Z' };
const M1 = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const WORDS = 'Go with backoff, but cap the total wait at 10 minutes.';
const FEED_EVENT = {
  id: M1,
  project_id: PROJECT.id,
  thread_id: M1,
  reply_to: null,
  author: { kind: 'agent', host: 'github', session: null, name: 'GitHub' },
  subject: 'Review request',
  body: 'mira asked you to review this pull request.',
  created_at: '2026-10-11T10:41:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  questions: [],
  super_event: { super_id: 'sch_1', source: 'github', key: 'gh:acme/ledger#42', grouping: 'per_item' },
} as unknown as InboxMessageWire;
const FEED_CAN_START = {
  agents: [{ agent: 'claude-code', name: 'Claude Code', choices: { models: ['opus'], efforts: ['high'], effort_word: 'Effort', last: { model: 'opus' } } }],
  projects: [{ id: PROJECT.id, name: 'ledger', root: PROJECT.root, exists: true }],
  repos: { 'github.com/acme/ledger': [PROJECT.id] },
};
const REPLY: InboxMessageWire = { id: 'msg_01M4H8QK2V7D9C1X5RZ3N0AB4T', project_id: PROJECT.id, thread_id: M1, reply_to: M1, author: { kind: 'person' }, subject: null, body: WORDS, created_at: '2026-10-11T10:52:00.000Z', resolved_at: null, idempotency_key: 'k', questions: [] };

const threadOf = (...messages: InboxMessageWire[]): InboxThread => ({ thread_id: M1, project: PROJECT, subject: 'Review request', thread_name: null, resolved_at: null, messages });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
/** What the thread's machine can start (`GET /api/inbox/sessions`); null: starting agents is off. */
let launchBlock: Record<string, unknown> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  resetReplyDraftPageForTests();
  localStorage.clear();
  savedFetch = globalThis.fetch;
  posted = [];
  launchBlock = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json(path.endsWith('/reply') ? { reply: {}, questions: [], replayed: false } : { questions: [] });
    }
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [], ...(launchBlock && path.startsWith('/api/inbox/sessions') ? { launch: launchBlock } : {}) });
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

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(thread: InboxThread, sent: { at: string; checked_at: string | null; read_by?: string } | null = null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane
          thread={thread}
          sent={sent}
          phone={false}
          onQuestions={() => {}}
          onChanged={async () => {}}
          onClose={() => {}}
          file={null}
          onOpenFile={() => {}}
          onOpenGuide={() => {}}
        />
      </div>,
    );
  });
  await settle();
  await settle();
  return host;
}

function button(el: HTMLElement, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}" in ${[...el.querySelectorAll('button')].map((b) => b.textContent?.trim()).join(' | ')}`);
  return found as HTMLButtonElement;
}

async function writeReply(el: HTMLElement, words = WORDS) {
  act(() => button(el, 'Reply').click());
  await settle();
  const text = el.querySelector('textarea:not([data-question-other])') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(text, words);
    text.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return text;
}

const replies = () => posted.filter((p) => p.path.endsWith('/reply'));
const pill = (el: HTMLElement) => el.querySelector('[data-recipient]') as HTMLButtonElement | null;
const pillList = (el: HTMLElement) => el.querySelector('[data-recipient-list]');
const pickOnly = (el: HTMLElement, session: string) => act(() => (el.querySelector(`[data-recipient-row="${session}"] .ib-rpick-name`) as HTMLButtonElement).click());
const startRow = (el: HTMLElement) => el.querySelector('[data-recipient-start]');

test.skipIf(!hasDom)("a super thread's event: the start row is offered, unpicked; Send without it starts nothing; picked, the reply starts it, and picked again it is taken off", async () => {
  launchBlock = FEED_CAN_START;
  let el = await render(threadOf(FEED_EVENT));
  await writeReply(el);
  expect(pill(el)?.getAttribute('aria-label')).toBe('To no agent. Change who gets this reply');
  act(() => pill(el)!.click());
  expect(startRow(el)?.querySelector('.ib-rpick-name')?.getAttribute('aria-label')).toBe('New Claude Code session in ledger');
  expect(startRow(el)?.hasAttribute('data-on')).toBe(false);
  pickOnly(el, 'new:claude-code');
  await settle();
  expect(pill(el)?.getAttribute('aria-label')).toBe('To New Claude Code session. Change who gets this reply');
  if (!pillList(el)) act(() => pill(el)!.click());
  pickOnly(el, 'new:claude-code');
  await settle();
  expect(pill(el)?.getAttribute('aria-label')).toBe('To no agent. Change who gets this reply');
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.body.to).toBeUndefined();

  act(() => root?.unmount());
  host?.remove();
  posted = [];
  resetReplyDraftPageForTests();
  localStorage.clear();
  el = await render(threadOf(FEED_EVENT));
  await writeReply(el);
  act(() => pill(el)!.click());
  pickOnly(el, 'new:claude-code');
  await settle();
  act(() => button(el, 'Send').click());
  await settle();
  expect(replies()).toHaveLength(1);
  expect(replies()[0]!.path).toEndWith(`/messages/${M1}/reply`);
  expect(replies()[0]!.body.to).toEqual({ launch: { agent: 'claude-code', project_id: PROJECT.id, model: 'opus' } });
});

test.skipIf(!hasDom)("a super thread's event with starting agents off: no recipient to pick, and the sent line does not say the feed will read it", async () => {
  const el = await render(threadOf(FEED_EVENT, REPLY), { at: '2026-10-11T10:52:00.000Z', checked_at: null });
  expect(el.querySelector('[data-delivery]')?.textContent).toStartWith('Saved in this thread. No agent gets it.');
  await writeReply(el);
  expect(pill(el)).toBeNull();
});
