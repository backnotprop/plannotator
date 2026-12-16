/**
 * The line under a reply to an agy CLI conversation that has not handed over
 * (reason `link`), wherever the thread draws a delivery line: the reply's own
 * line, and under a reply that tags agents the owner's line and a tagged agy
 * session's line. The failure this catches: a line that ends in "ask the agent
 * to run:" with no command after it and nothing to copy. The thread pane alone
 * with a stand-in sessions route (`link_command` on the connection); no server.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_ANTIGRAVITY_LINK_COMMAND, type InboxMessageWire, type InboxProject, type InboxTag, type InboxThread } from '@plannotator/core/inbox-types';
import { INBOX_LINK_COMMAND_COPY } from '@plannotator/core/inbox-delivery-line';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'ledger-abcdef', name: 'ledger', root: '/work/ledger', created_at: '2026-11-29T10:00:00.000Z' };
const ASKED = 'msg_01M4XXVG0ZCPSD10B1KPG7A6AA';
const REPLY = 'msg_01M4XXVG0ZCPSD10B1KPG7A6AB';
const AGY = '2cb0b3d5-163d-4a94-a19b-5b564a906739';
const AGY_TAGGED = '3dc1e4c6-274e-4b05-b20c-6c675b017840';
const LINK = { busy: null, idle_since: null, send_now: false, link_command: INBOX_ANTIGRAVITY_LINK_COMMAND };
const RUN = `To wake it, ask the agent to run: ${INBOX_ANTIGRAVITY_LINK_COMMAND}`;

function thread(tags?: InboxTag[]): InboxThread {
  const asked: InboxMessageWire = {
    id: ASKED,
    project_id: PROJECT.id,
    thread_id: ASKED,
    reply_to: null,
    author: { kind: 'agent', host: 'antigravity', name: 'Antigravity', session: AGY },
    subject: 'Ship the worker',
    subject_question: null,
    body: 'Ship the worker today?',
    created_at: '2026-11-29T17:00:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    wakes: true,
  };
  const answer: InboxMessageWire = {
    id: REPLY,
    project_id: PROJECT.id,
    thread_id: ASKED,
    reply_to: ASKED,
    author: { kind: 'person' },
    subject: null,
    body: tags ? 'Yes, ship it. @Antigravity check the docs.' : 'Yes, ship it.',
    created_at: '2026-11-29T17:05:00.000Z',
    resolved_at: null,
    idempotency_key: 'k1',
    ...(tags ? { tags } : {}),
  };
  return { thread_id: ASKED, project: PROJECT, subject: asked.subject, thread_name: null, resolved_at: null, messages: [asked, answer] };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
/** What the sessions route says of each session (the asker and the tagged ones); absent: no connection. */
let connections: Record<string, typeof LINK> = {};

beforeEach(() => {
  if (!hasDom) return;
  connections = {};
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      const params = new URL(path, 'http://inbox.test').searchParams;
      const asked = params.get('asker');
      const recipients = (params.get('recipients') ?? '').split(',').filter(Boolean);
      return Response.json({
        serverSession: 's',
        home: '/home/me',
        project: PROJECT,
        sessions: [],
        ...(asked && connections[asked] ? { asker: { session: asked, live: true, connection: connections[asked] } } : {}),
        ...(recipients.length ? { recipients: Object.fromEntries(recipients.map((session) => [session, connections[session] ?? null])) } : {}),
      });
    }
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

async function render(value: InboxThread) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
  });
  act(() => {
    root!.render(
      <div className="pn-inbox">
        <ThreadPane thread={value} sent={{ at: '2026-11-29T17:05:00.000Z', checked_at: null }} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return host;
}

/** The line's words end with the command, drawn as code, and its Copy is right there. */
function expectLinkLine(line: Element | null, name = 'Antigravity') {
  expect(line).not.toBeNull();
  expect(line!.getAttribute('data-delivery')).toBe('saved');
  const text = line!.querySelector('.ib-dl-text')!;
  expect(text.textContent!.replace(/\s+/g, ' ')).toContain(`Saved for ${name}. ${RUN}`);
  expect(text.querySelector('code')?.textContent).toBe(INBOX_ANTIGRAVITY_LINK_COMMAND);
  expect(line!.querySelector(`button[aria-label="${INBOX_LINK_COMMAND_COPY.label}"]`)).not.toBeNull();
}

/**
 * Take back is drawn with the command and its Copy, one unit after the words: it wraps with them, never onto a row
 * of its own (the real render: Take back alone under the line, and Copy alone under the owner's line).
 */
function expectTakeBackWithCopy(line: Element | null) {
  const copy = line!.querySelector(`button[aria-label="${INBOX_LINK_COMMAND_COPY.label}"]`)!;
  const takeBack = line!.querySelector('[data-take-back]');
  expect(takeBack).not.toBeNull();
  const unit = copy.closest('.ib-dl-tail');
  expect(unit).not.toBeNull();
  expect(unit!.contains(takeBack)).toBe(true);
  expect(unit!.querySelector('code')?.textContent).toBe(INBOX_ANTIGRAVITY_LINK_COMMAND);
}

test.skipIf(!hasDom)('the reply\'s line: saved, what links it, the command and its Copy, Take back with them', async () => {
  connections[AGY] = LINK;
  const el = await render(thread());
  expectLinkLine(el.querySelector('.ib-delivered'));
  expectTakeBackWithCopy(el.querySelector('.ib-delivered'));
});

test.skipIf(!hasDom)('a reply that tags agents: the owner\'s line and a tagged agy session\'s line each end with the command and its Copy', async () => {
  connections[AGY] = LINK;
  connections[AGY_TAGGED] = LINK;
  // As the picker tags an agy session that has not handed over: it does not wake (`wakes` false).
  const el = await render(thread([{ host: 'antigravity', session: AGY_TAGGED, label: 'Antigravity', wakes: false }]));
  expect(el.querySelectorAll('[data-tag-lines] > li')).toHaveLength(2);
  expectLinkLine(el.querySelector('[data-tag-line][data-owner]'));
  expectTakeBackWithCopy(el.querySelector('[data-tag-line][data-owner]'));
  // Two Antigravity sessions in the thread: the tagged one is the thread's second, as its "· tagged" head says.
  expectLinkLine(el.querySelector(`[data-tag-line="${AGY_TAGGED}"]`), 'Antigravity 2');
  expect(el.querySelector('[data-tagged-names]')!.textContent).toBe(' · tagged Antigravity 2');
});

test.skipIf(!hasDom)('linked (no command on the connection): no command and nothing to copy', async () => {
  const el = await render(thread());
  const line = el.querySelector('.ib-delivered')!;
  expect(line.textContent).not.toContain(INBOX_ANTIGRAVITY_LINK_COMMAND);
  expect(line.querySelector(`button[aria-label="${INBOX_LINK_COMMAND_COPY.label}"]`)).toBeNull();
});
