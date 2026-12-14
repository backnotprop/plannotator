/**
 * The ghost thread of a thread with two or more agents that is no swarm, in the real ThreadPane (swarm/useThreadSwarm.tsx
 * over ghostApi.ts), with Swarm off: it is behind no switch. What this catches:
 * - the Ghost button missing on such a thread (its read's `ghost`), not first in the bar after the title, or drawn on
 *   a thread with one agent (no `ghost`);
 * - pressing it not opening the ghost pane, focus not moving into the pane, the pane reading Swarm's route instead of
 *   the thread's own (`threads/:id/ghost`), or opening it with new words not marking them seen;
 * - the pane's Send not posting the person's words to the agents there, or its "to" list leaving out an agent;
 * - a swarm's pieces (the summary row) drawn for it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessage, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { InboxThreadGhost } from '@plannotator/core/inbox-swarm-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-09T10:00:00.000Z' };
const ROOT_ID = 'msg_01M5GHOSTANY0000000000ROOT';
const GHOST_ID = 'msg_01M5GHOSTANY000000000GHOST';

const GHOST: InboxThreadGhost = {
  ghost_id: GHOST_ID,
  ghost_unread: 1,
  members: [
    { session: 'ses_claude', host: 'claude-code', name: 'Claude Code' },
    { session: 'ses_codex', host: 'codex', name: 'Codex' },
  ],
};

function thread(ghost: InboxThreadGhost | undefined): InboxThread {
  const root: InboxMessageWire = {
    id: ROOT_ID,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_claude', name: 'Claude Code' },
    subject: 'Berth pricing',
    subject_question: null,
    body: 'Per-berth pricing is in.',
    created_at: '2026-12-09T15:04:00.000Z',
    resolved_at: null,
    idempotency_key: 'c1',
  };
  return { thread_id: ROOT_ID, project: PROJECT, subject: root.subject, thread_name: null, resolved_at: null, messages: [root], ...(ghost ? { ghost } : {}) } as InboxThread;
}

const said = (id: string, author: InboxMessage['author'], body: string, tags: InboxMessage['tags']): InboxMessage =>
  ({ id, project_id: PROJECT.id, thread_id: GHOST_ID, reply_to: GHOST_ID, author, subject: null, subject_question: null, body, created_at: '2026-12-09T15:10:00.000Z', resolved_at: null, idempotency_key: id, tags }) as InboxMessage;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: Record<string, unknown>[] = [];
let reads: string[] = [];
let messages: InboxMessage[] = [];

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posts = [];
  reads = [];
  messages = [said('msg_g1', { kind: 'agent', host: 'codex', session: 'ses_codex', name: 'Codex' }, 'The 429 body needs a retry hint.', [{ host: 'claude-code', session: 'ses_claude', name: 'Claude Code', wakes: true }])];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes('/swarm')) reads.push(path);
    if (path.includes(`/threads/${ROOT_ID}/ghost`)) {
      reads.push(path);
      if (init?.method === 'POST') {
        const { serverSession: _s, ...body } = JSON.parse(String(init.body)) as Record<string, unknown>;
        posts.push(body);
        const say = body.say as { text: string } | undefined;
        if (say) messages = [...messages, said(`msg_g${messages.length + 1}`, { kind: 'person' }, say.text, [])];
        return Response.json({ ghost: { ...GHOST, ghost_unread: 0 }, messages });
      }
      return Response.json({ ghost: GHOST, messages });
    }
    if (init?.method === 'POST') return Response.json({});
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/charlie', project: PROJECT, sessions: [] });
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
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render(t: InboxThread) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={t} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
}

const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const press = async (el: Element | null) => {
  if (!el) throw new Error('nothing to press');
  act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
  await settle();
};

test.skipIf(!hasDom)('one agent: no Ghost button; two agents: the button first in the bar, with its count, and no swarm pieces', async () => {
  await render(thread(undefined));
  expect(q('[data-ghost-button]')).toBeNull();
  act(() => root?.unmount());
  host?.remove();

  await render(thread(GHOST));
  const button = q<HTMLButtonElement>('[data-ghost-button]')!;
  expect(button.getAttribute('aria-label')).toBe('Agent coordination · 1 new');
  const title = q('.ib-phead h2')!;
  const after = [...document.querySelectorAll('.ib-phead .ib-iconbtn')].filter((b) => title.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(after[0]).toBe(button);
  expect(q('[data-swarm-summary]')).toBeNull();
});

test.skipIf(!hasDom)('pressed, the pane opens beside the thread with focus in it, reads the thread\'s own route and marks the words seen', async () => {
  await render(thread(GHOST));
  await press(q('[data-ghost-button]'));
  const pane = q('[data-ghost-pane]');
  expect(pane).not.toBeNull();
  expectFocusOn(pane, 'the ghost pane');
  expect(posts).toEqual([{ seen: true }]);
  expect(reads.some((r) => r.includes('/swarm'))).toBe(false);
  const line = pane!.querySelector('[data-ghost-message="msg_g1"] .ib-ghost-line');
  expect(`${line?.querySelector('.ib-ghost-from')?.textContent} ${line?.querySelector('.ib-ghost-msgto')?.textContent}`).toBe('Codex to Claude Code');
  expect(q<HTMLButtonElement>('[data-ghost-button]')!.getAttribute('aria-pressed')).toBe('true');
});

test.skipIf(!hasDom)("the pane's Send posts the person's words to the agents; its list offers every agent of the thread", async () => {
  await render(thread({ ...GHOST, ghost_unread: 0 }));
  await press(q('[data-ghost-button]'));
  const pane = q('[data-ghost-pane]')!;
  await press(pane.querySelector('[data-ghost-to]'));
  expect([...pane.querySelectorAll('[data-ghost-to-row]')].map((r) => r.textContent)).toEqual(['everyone', 'Claude Code', 'Codex']);
  await press(pane.querySelector('[data-ghost-to-row="Codex"] .ib-rpick-name'));
  const input = pane.querySelector<HTMLTextAreaElement>('[data-ghost-input]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Add Retry-After too.');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press(pane.querySelector('[data-ghost-send]'));
  expect(posts.at(-1)).toEqual({ say: { text: 'Add Retry-After too.', to: 'Codex' } });
  expect([...pane.querySelectorAll('[data-ghost-message]')].at(-1)?.querySelector('.ib-ghost-from')?.textContent).toBe('You');
});
