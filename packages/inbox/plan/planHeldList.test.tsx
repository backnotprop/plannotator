/**
 * A plan card's press and the recipient list it opened, in the real ThreadPane over a mocked fetch. What this catches:
 * - an agent the Inbox launched that stopped counted as ended: Start opened the list (and preselected another agent)
 *   where an ordinary reply restarts it;
 * - words typed while the press's list was open dropped the Start: the person believed they started the plan;
 * - Start pressed again while its list was open only asked again, where a second Send goes on;
 * - a Start pressed before the plan's session was read went to an ended author with no choice;
 * - the box's Send reading "Send" while it is the press's next step, and the press lost when that Send's own
 *   pointerdown closed the list before its click;
 * - "Change something" or a cancelled pointer on Send kept the press (Send read "Start" and could carry it), and the
 *   box's Send read "Send" after words typed meanwhile and a pick, though that Send carried the Start.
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
/** While set, every sessions read waits for it (the pane's first reads still out). */
let sessionsGate: Promise<void> | null = null;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  sessions = { sessions: [] };
  sessionsGate = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      posted.push({ path, ...JSON.parse(String(init.body)) });
      return Response.json({ message_id: PLAN_ID, questions: [], reply: null, replayed: false });
    }
    if (init?.method === 'POST') return Response.json({});
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    if (path.includes('/sessions')) {
      if (sessionsGate) await sessionsGate;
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

async function render(messages: InboxMessageWire[], run?: unknown) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={{ thread_id: ROOT_ID, project: PROJECT, subject: ROOT.subject, thread_name: null, resolved_at: null, messages } as InboxThread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} run={run as never} />
      </div>,
    );
  });
  await settle();
}

const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const list = () => document.querySelector('[data-recipient-list]');
const sendButton = () => document.querySelector<HTMLButtonElement>('[data-reply-send]');
/** A pointer's press as a browser makes it: pointerdown (which closes an open list outside it), then the click. */
async function press(el: HTMLElement) {
  await act(async () => void el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  await act(async () => el.click());
  await settle();
}
const start = () => press(document.querySelector<HTMLButtonElement>(`[data-plan-card="${PLAN_ID}"] [data-plan-start]`)!);
async function type(words: string) {
  const box = document.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}
const pick = async (session: string) => {
  act(() => document.querySelector<HTMLButtonElement>(`[data-recipient-row="${session}"] .ib-rpick-name`)!.click());
  await settle();
};

test.skipIf(!hasDom)('an agent the Inbox launched that stopped is not ended: Start is one press and goes to it, as a reply does', async () => {
  const launched = { ...ROOT, launch: { id: 'lch_1', agent: 'claude-code', session: 'ses_cc', session_ref: 'r1', folder: '/work/harbor', scratch: false, started_at: AT } } as InboxMessageWire;
  const later = msg(LATER_ID, 'I can take the rollout.', { kind: 'agent', host: 'claude-code', session: 'ses_b', name: 'Claude Code' });
  sessions = { sessions: [live('ses_b')], ended: ['ses_cc'] };
  await render([launched, PLAN, later], { state: 'stopped' });
  await start();
  expect(list()).toBeNull();
  expect(posted).toHaveLength(1);
  expect(posted[0]!.path).toContain(`/messages/${PLAN_ID}/reply`);
  expect(posted[0]).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID } });
  expect((posted[0]!.to as { session?: string } | undefined)?.session).not.toBe('ses_b');
});

test.skipIf(!hasDom)('words typed while the press\'s list is open go with the Start, to the session picked', async () => {
  sessions = ENDED;
  await render([ROOT, PLAN]);
  await start();
  expect(list()).not.toBeNull();
  await type('Use staging first.');
  await pick('ses_other');
  // The Send that carries the Start says so, though the box changed while the list was open.
  expect(text(sendButton())).toBe('Start');
  await press(sendButton()!);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ words: 'Use staging first.', plan: { outcome: 'start', message_id: PLAN_ID }, to: { session: 'ses_other' } });
});

/** A pointer that goes down on `el` (closing the open list) and is then cancelled (a touch scroll): no click. */
async function cancelled(el: HTMLElement) {
  await act(async () => void el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  await act(async () => void el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })));
  await settle();
}

test.skipIf(!hasDom)("only the plan's own press is the press's next Send: Change something, or a Send that never clicks, drops it", async () => {
  sessions = ENDED;
  await render([ROOT, PLAN]);
  await start();
  expect(text(sendButton())).toBe('Start');
  await cancelled(document.querySelector<HTMLButtonElement>(`[data-plan-card="${PLAN_ID}"] [data-plan-change]`)!);
  expect(list()).toBeNull();
  expect(text(sendButton())).toBe('Send');
  await start();
  expect(text(sendButton())).toBe('Start');
  await cancelled(sendButton()!);
  expect(list()).toBeNull();
  expect(text(sendButton())).toBe('Send');
});

test.skipIf(!hasDom)('Start pressed again while its list is open goes on, as a second Send does', async () => {
  sessions = ENDED;
  await render([ROOT, PLAN]);
  await start();
  expect(posted).toHaveLength(0);
  expect(list()).not.toBeNull();
  await start();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID } });
});

test.skipIf(!hasDom)("a Start pressed before the plan's session was read waits for that read, then asks where it goes", async () => {
  sessions = ENDED;
  let release = () => {};
  sessionsGate = new Promise<void>((resolve) => (release = resolve));
  await render([ROOT, PLAN]);
  await start();
  expect(posted).toHaveLength(0);
  await act(async () => release());
  await settle();
  expect(posted).toHaveLength(0);
  expect(list()).not.toBeNull();
});

test.skipIf(!hasDom)("the list a Start opened: the box's Send reads Start, and pressing it carries the Start; closed, it reads Send again", async () => {
  sessions = ENDED;
  await render([ROOT, PLAN]);
  await start();
  expect(list()).not.toBeNull();
  expect(text(sendButton())).toBe('Start');
  await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await settle();
  expect(text(sendButton())).toBe('Send');
  await start();
  expect(text(sendButton())).toBe('Start');
  await press(sendButton()!);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID } });
});
