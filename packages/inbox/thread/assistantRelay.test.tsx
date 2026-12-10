/**
 * The person's assistant's words passed on to a thread's agent (`coordinator_note.kind: "assistant"`, server
 * inbox-assistant-relay.ts), as the thread pane draws them: by the assistant's name and "for you", never "You", with the
 * reply's delivery line under it (waiting, then Delivered). What this catches: the message drawn as the person's own,
 * or read past as an Inbox note so no line says whether the agent got it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-12-08T10:00:00.000Z' };
const ROOT_ID = 'msg_01KC0A1B2C3D4E5F6G7H8J9K0M';
const NOTE_ID = 'msg_01KC0A1B2C3D4E5F6G7H8J9K0N';
const CODEX = { host: 'codex', session: '019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b' };
const RELAY = { coordinator: 'cloud.0123456789ab', name: "Charlie's dot", host: 'cloud-dot', kind: 'assistant' as const };

function thread(note: Partial<InboxMessageWire> = {}): InboxThread {
  const asked: InboxMessageWire = {
    id: ROOT_ID,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: null,
    author: { kind: 'agent', ...CODEX, name: null },
    subject: 'Rate limit headers',
    subject_question: null,
    body: 'The client retries at once on a 429. Which header should it honour?',
    created_at: '2026-12-08T15:00:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
  const relayed: InboxMessageWire = {
    id: NOTE_ID,
    project_id: PROJECT.id,
    thread_id: ROOT_ID,
    reply_to: ROOT_ID,
    author: { kind: 'person' },
    subject: null,
    subject_question: null,
    body: 'Use Retry-After, and cap the wait at 30 seconds.',
    created_at: '2026-12-08T15:04:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    to: CODEX,
    coordinator_note: RELAY,
    ...note,
  };
  return { thread_id: ROOT_ID, project: PROJECT, subject: 'Rate limit headers', thread_name: null, resolved_at: null, messages: [asked, relayed] };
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
  globalThis.fetch = savedFetch;
});

async function render(t: InboxThread, withAck = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={t} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} {...(withAck ? { onAck: () => {} } : {})} />
      </div>,
    );
  });
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return host;
}

/** The passed-on message's own block in the thread. */
const relayBlock = (el: HTMLElement) => el.querySelector(`[data-message-article="${NOTE_ID}"]`);

test.skipIf(!hasDom)("it is named as the assistant's, for you, never as the person's own", async () => {
  const el = await render(thread());
  const block = relayBlock(el);
  expect(block).not.toBeNull();
  const head = block!.textContent ?? '';
  expect(head).toContain("Charlie's dot");
  expect(head).toContain('for you');
  expect(head).not.toMatch(/\bYou\b/);
});

test.skipIf(!hasDom)('its delivery line: waiting for Codex until taken, then Delivered to Codex', async () => {
  const waiting = await render(thread());
  const before = waiting.textContent ?? '';
  expect(before).not.toContain('Delivered to');
  expect(before).toMatch(/(Queued for|Saved for|Sending to|Waking) Codex/);
  act(() => root?.unmount());
  host?.remove();
  const done = await render(thread({ delivery: { state: 'delivered', host: 'codex', session: CODEX.session, at: '2026-12-08T15:04:05.000Z' } }));
  expect(done.textContent ?? '').toContain('Delivered to Codex');
});

/** The thread foot's 👍 Looks good, offered on the agent's latest message. */
const looksGood = (el: HTMLElement) => el.querySelector('.ib-pfoot [data-ack]');

test.skipIf(!hasDom)("the foot still offers Looks good after the assistant's note: it is not the person writing back", async () => {
  const relayed = await render(thread(), true);
  expect(looksGood(relayed)).not.toBeNull();
  act(() => root?.unmount());
  host?.remove();
  // The person's own reply last: their reply is the answer, so no Looks good (as before).
  const theirs = await render(thread({ coordinator_note: undefined }), true);
  expect(looksGood(theirs)).toBeNull();
});

test.skipIf(!hasDom)("a picture the assistant's note names by a path draws as its alt text, never a request for a file on this computer", async () => {
  const el = await render(thread({ body: 'See ![the rate limit chart](shot.png)' }));
  const block = relayBlock(el)!;
  expect(block.querySelector('img[src*="shot.png"]')).toBeNull();
  expect(block.textContent ?? '').toContain('the rate limit chart');
  act(() => root?.unmount());
  host?.remove();
  // The person's own reply naming it asks this computer for it, as always.
  const own = await render(thread({ coordinator_note: undefined, body: 'See ![the rate limit chart](shot.png)' }));
  expect(relayBlock(own)!.querySelector('img[src*="shot.png"]')).not.toBeNull();
});
