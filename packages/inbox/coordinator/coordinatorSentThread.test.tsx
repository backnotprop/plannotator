/**
 * A thread a coordinator opened to an agent already running (`send`: New message's Send with that session in To, its
 * root marked `coordinator_note.kind: "send"`, no launch), as the thread pane draws it (components/StartedBy.tsx
 * `SentBy`). What this catches: the top line saying "You started this thread" when the coordinator opened it, or the
 * coordinator's line showing on a thread the person started.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { setSessionLabels } = (hasDom ? await import('../sessionLabels') : {}) as typeof import('../sessionLabels');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-12-06T10:00:00.000Z' };
const ROOT_ID = 'msg_01KBZ8A1B2C3D4E5F6G7H8J9K0';
const CLOUD = { host: 'cloud-grok', session: 'cloud.3f9a1c2b7d4e' };
const SENT = { coordinator: 'coo_01KBZ7Q4M2X8N3P5R6S7T8V9W0', name: 'Release week', host: 'claude-code', kind: 'send' as const };

function thread(extra: Partial<InboxMessageWire> = {}, project: InboxProject = PROJECT): InboxThread {
  const root: InboxMessageWire = {
    id: ROOT_ID,
    project_id: project.id,
    thread_id: ROOT_ID,
    reply_to: null,
    author: { kind: 'person' },
    subject: 'Weekly changelog',
    subject_question: null,
    body: "Draft the changelog for this week's merged PRs. Done means the draft in this thread.",
    created_at: '2026-12-06T15:04:00.000Z',
    resolved_at: null,
    idempotency_key: 'c1',
    to: CLOUD,
    started_by_person: true,
    ...extra,
  };
  return { thread_id: ROOT_ID, project, subject: root.subject, thread_name: 'Weekly changelog', resolved_at: null, messages: [root] };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] });
    return Response.json({});
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  setSessionLabels({});
  globalThis.fetch = savedFetch;
});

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
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return host;
}

const top = (el: HTMLElement) => el.querySelector('[data-sent-by]')?.textContent ?? null;

test.skipIf(!hasDom)("a thread a coordinator opened to a running agent says so at its top, by the agent's name, never \"You started this thread\"", async () => {
  setSessionLabels({ [CLOUD.session]: 'Grok helper' });
  const el = await render(thread({ coordinator_note: SENT }));
  expect(top(el)).toBe('Release week opened this thread with Grok helper in ledger');
  expect(el.querySelector('[data-started-by]')).toBeNull();
});

test.skipIf(!hasDom)("with no session name, the agent's own name; with no project, no \"in\"", async () => {
  const el = await render(thread({ coordinator_note: SENT }, { ...PROJECT, name: '' }));
  expect(top(el)).toBe('Release week opened this thread with Grok Bot');
});

test.skipIf(!hasDom)("a cloud agent at its own place (its home, named after it): no \"in\"; a project the person chose for it keeps it", async () => {
  setSessionLabels({ [CLOUD.session]: 'Grok helper' });
  const own: InboxProject = { id: 'prj_g', key: 'grok-helper-123abc', name: 'Grok helper', root: `/home/charlie/.plannotator/inbox/cloud-agents/${CLOUD.session}/Grok helper`, created_at: '2026-12-06T10:00:00.000Z' };
  const el = await render(thread({ coordinator_note: SENT }, own));
  expect(top(el)).toBe('Release week opened this thread with Grok helper');
  act(() => root?.unmount());
  host?.remove();
  const chosen = await render(thread({ coordinator_note: SENT }, { ...own, root: '/work/grok-helper' }));
  expect(top(chosen)).toBe('Release week opened this thread with Grok helper in Grok helper');
});

test.skipIf(!hasDom)('a thread the person started keeps its own line, and no coordinator line', async () => {
  setSessionLabels({ [CLOUD.session]: 'Grok helper' });
  const el = await render(thread());
  expect(top(el)).toBeNull();
  expect(el.querySelector('[data-started-by]')?.textContent).toStartWith('You started this thread');
});
