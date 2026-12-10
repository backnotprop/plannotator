/**
 * A plan card's press belongs to one Send, in the real ThreadPane over a mocked fetch. What this catches:
 * - Start opened the recipient list (the plan's session ended), the person closed it, and a later unrelated Send
 *   carried `plan: start`: the plan started and its checklist written with words never meant as a Start;
 * - the same after a Start that failed, or a press made while another Send was on its way;
 * - a second Start after the list was closed not opening the list again;
 * - the plan's session ended and another live agent wrote after it: Start went to the ended session with no choice.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-10T20:00:00.000Z' };
const ROOT_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMA';
const PLAN_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
const LATER_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC';
const AT = '2026-12-10T20:41:00.000Z';
const BODY = [':::plan', "Replace harbor's email-code sign-in with passkeys.", '1. Add the table', '2. Build the routes', '3. Roll out', ':::'].join('\n');
const CC = { kind: 'agent', host: 'claude-code', session: 'ses_cc', name: 'Claude Code' } as const;
const ROOT = { id: ROOT_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: null, author: { kind: 'person' }, subject: 'Passkeys for harbor?', subject_question: null, body: 'Can we move sign-in to passkeys?', created_at: '2026-12-10T20:40:00.000Z', resolved_at: null, idempotency_key: 'c1', to: { host: 'claude-code', session: 'ses_cc' }, started_by_person: true } as InboxMessageWire;
const msg = (id: string, body: string, author: InboxMessageWire['author'] = CC) =>
  ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: ROOT_ID, author, subject: null, subject_question: null, body, created_at: AT, resolved_at: null, idempotency_key: id, wakes: true }) as InboxMessageWire;
const PLAN = msg(PLAN_ID, BODY);
const live = (session: string) => ({ session, host: 'claude-code', started_at: AT, last_seen_at: AT, busy: false, idle_since: AT, wrote_thread: false });
/** The plan's session `ses_cc` ended; `ses_other` is live. */
const ENDED = { sessions: [live('ses_other')], ended: ['ses_cc'] };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: Record<string, unknown>[] = [];
let sessions: Record<string, unknown> = { sessions: [] };
/** How the next reply post answers: at once, refused by the server, or when the test lets it. */
let nextReply: 'ok' | 'fail' | Promise<void> = 'ok';

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  sessions = { sessions: [] };
  nextReply = 'ok';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      posted.push({ path, ...JSON.parse(String(init.body)) });
      const how = nextReply;
      nextReply = 'ok';
      if (how === 'fail') return Response.json({ error: 'The Inbox could not save it.' }, { status: 500 });
      if (how !== 'ok') await how;
      return Response.json({ message_id: PLAN_ID, questions: [], reply: null, replayed: false });
    }
    if (init?.method === 'POST') return Response.json({});
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      // As the server answers: `asker` is the session asked about, live unless it is `sessions.ended`.
      const asked = new URL(path, 'http://127.0.0.1').searchParams.get('asker');
      const ended = (sessions.ended ?? []) as string[];
      return Response.json({ serverSession: 's', home: '/home/charlie', project: PROJECT, sessions: sessions.sessions, ...(asked ? { asker: { session: asked, live: !ended.includes(asked) } } : {}) });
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

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

async function render(messages: InboxMessageWire[]) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={{ thread_id: ROOT_ID, project: PROJECT, subject: ROOT.subject, thread_name: null, resolved_at: null, messages } as InboxThread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
}

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const status = () => text(document.querySelector(`[data-plan-card="${PLAN_ID}"] [data-plan-status]`));
const list = () => document.querySelector('[data-recipient-list]');
const start = async () => {
  await act(async () => document.querySelector<HTMLButtonElement>(`[data-plan-card="${PLAN_ID}"] [data-plan-start]`)!.click());
  await settle();
};
const send = async () => {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-reply-send]')!.click());
  await settle();
};
/** Opens the reply box when it is closed, and types into it. */
async function type(words: string) {
  if (!document.querySelector('textarea')) {
    await act(async () => document.querySelector<HTMLButtonElement>('[data-reply-button]')!.click());
    await settle();
  }
  const box = document.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

test.skipIf(!hasDom)('Start opens the list, the person closes it: a later Send of other words carries no Start, and Start again asks again', async () => {
  sessions = ENDED;
  await render([ROOT, PLAN]);
  await start();
  expect(posted).toHaveLength(0);
  expect(list()).not.toBeNull();
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  expect(list()).toBeNull();
  await type('How long would the rollout take?');
  await send();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ words: 'How long would the rollout take?' });
  expect(posted[0]!.plan).toBeUndefined();
  expect(status()).toBe('Waiting for you to start');
  // The press again: the list opens again, and a live session picked, the Send that follows carries the Start there.
  await start();
  expect(posted).toHaveLength(1);
  expect(list()).not.toBeNull();
  act(() => document.querySelector<HTMLButtonElement>('[data-recipient-row="ses_other"] .ib-rpick-name')!.click());
  await send();
  expect(posted).toHaveLength(2);
  expect(posted[1]).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID }, to: { session: 'ses_other' } });
});

test.skipIf(!hasDom)('words already in the box, Start opens the list, Escape closes it: a Send of those same words carries no Start', async () => {
  sessions = ENDED;
  await render([ROOT, PLAN]);
  await type('Use staging first.');
  await start();
  expect(list()).not.toBeNull();
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  expect(list()).toBeNull();
  await send();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ words: 'Use staging first.' });
  expect(posted[0]!.plan).toBeUndefined();
});

test.skipIf(!hasDom)('a Start the server refused is not sent again by a later reply', async () => {
  await render([ROOT, PLAN]);
  nextReply = 'fail';
  await start();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID } });
  await type('Which table first?');
  await send();
  expect(posted).toHaveLength(2);
  expect(posted[1]).toMatchObject({ words: 'Which table first?' });
  expect(posted[1]!.plan).toBeUndefined();
});

test.skipIf(!hasDom)('Start pressed while another Send is on its way does nothing, and is not kept for the next Send', async () => {
  await render([ROOT, PLAN]);
  let release = () => {};
  nextReply = new Promise<void>((resolve) => (release = resolve));
  await type('First, a question about the table.');
  await send();
  expect(posted).toHaveLength(1);
  await start();
  expect(posted).toHaveLength(1);
  await act(async () => release());
  await settle();
  await type('And one about the routes.');
  await send();
  expect(posted).toHaveLength(2);
  expect(posted[1]).toMatchObject({ words: 'And one about the routes.' });
  expect(posted[1]!.plan).toBeUndefined();
});

test.skipIf(!hasDom)("the plan's session ended and another live agent wrote after it: Start asks where it goes, and goes to the one picked", async () => {
  const later = msg(LATER_ID, 'I can take the rollout.', { kind: 'agent', host: 'claude-code', session: 'ses_b', name: 'Claude Code' });
  sessions = { sessions: [live('ses_b')], ended: ['ses_cc'] };
  await render([ROOT, PLAN, later]);
  await start();
  expect(posted).toHaveLength(0);
  expect(list()).not.toBeNull();
  expect(list()!.querySelector('[data-recipient-row="ses_cc"]')).not.toBeNull();
  act(() => document.querySelector<HTMLButtonElement>('[data-recipient-row="ses_b"] .ib-rpick-name')!.click());
  await send();
  expect(posted).toHaveLength(1);
  expect(posted[0]!.path).toContain(`/messages/${PLAN_ID}/reply`);
  expect(posted[0]).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID }, to: { session: 'ses_b' } });
});
