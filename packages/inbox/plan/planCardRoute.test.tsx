/**
 * Where a plan card's answer goes when the plan is not the thread's newest agent message, and how the card and the
 * person's own reply read, in the real ThreadPane over a mocked fetch. What this catches:
 * - the same agent wrote after its plan: the Send's one reply to that session answers the later message, and the
 *   Send back or Start went without the plan's answer (the agent never told not to start, the card still waiting);
 * - another agent wrote after it: comments only on the full plan's file went to that other agent, and the plan's
 *   agent got nothing;
 * - the person's own bubble after Start reading the agent's lead line ("The person started your plan (message …");
 * - a title's **bold** drawn with its asterisks, steps past the 12th dropped with no word, and a long file name cut
 *   to its last few letters instead of its start and its extension.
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
const REPLY_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMD';
const AT = '2026-12-10T20:41:00.000Z';

const stepsBody = (n: number) => [':::plan', "Replace harbor's email-code sign-in with passkeys.", ...Array.from({ length: n }, (_, i) => `${i + 1}. ${i === 0 ? 'Add the **webauthn_credentials** table' : `Step ${i + 1}`}`), 'Full plan: passkeys-plan.md', ':::'].join('\n');
const file = (name: string) =>
  ({ id: `att_${name.replace(/\W/g, '')}`, message_id: PLAN_ID, path: `/work/harbor/${name}`, named_path: null, name, kind: name.endsWith('.md') ? 'markdown' : 'text', size: 1200, sent_at: AT, sent_mtime: AT, current: null, changed_since_sent: false, unavailable: null }) as never;
const FILES = [file('passkeys-plan.md'), file('credentials-migration.sql')];

const ROOT = { id: ROOT_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: null, author: { kind: 'person' }, subject: 'Passkeys for harbor?', subject_question: null, body: 'Can we move sign-in to passkeys?', created_at: '2026-12-10T20:40:00.000Z', resolved_at: null, idempotency_key: 'c1', to: { host: 'claude-code', session: 'ses_cc' }, started_by_person: true } as InboxMessageWire;
const CC = { kind: 'agent', host: 'claude-code', session: 'ses_cc', name: 'Claude Code' } as const;
const msg = (id: string, body: string, author: InboxMessageWire['author'] = CC, extra: Partial<InboxMessageWire> = {}) =>
  ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: ROOT_ID, author, subject: null, subject_question: null, body, created_at: AT, resolved_at: null, idempotency_key: id, ...extra }) as InboxMessageWire;
const plan = (steps = 3) => msg(PLAN_ID, stepsBody(steps), CC, { attachments: FILES });
const threadOf = (messages: InboxMessageWire[]): InboxThread => ({ thread_id: ROOT_ID, project: PROJECT, subject: ROOT.subject, thread_name: null, resolved_at: null, messages }) as InboxThread;

const record = (id: string, extra: Record<string, unknown>) => ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, message_id: PLAN_ID, version: 'current', created_at: AT, updated_at: AT, removed_at: null, sent_reply_id: null, ...extra });
const onFullPlan = (id: string) => record(id, { attachment_id: 'att_passkeysplanmd', path: '/work/harbor/passkeys-plan.md', annotation: { id, type: 'COMMENT', blockId: 'block-1', startOffset: 0, endOffset: 4, originalText: 'Goal', text: 'Say who owns it.', createdA: 1 } });
const onStep = record('ann_m1', { attachment_id: '', path: PLAN_ID, message: { kind: 'text' }, annotation: { id: 'ann_m1', type: 'COMMENT', blockId: 'block-0', startOffset: 0, endOffset: 6, originalText: 'Step 2', text: 'Split it.', createdA: 1 } });

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let annotations: unknown[] = [];
let posted: { path: string; body: Record<string, unknown> }[] = [];
/** What the sessions read answers: no session by default; the plan's agent ended with another live, for M2. */
let sessions: Record<string, unknown> = { sessions: [] };

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  sessions = { sessions: [] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ message_id: PLAN_ID, questions: [], reply: null, replayed: false });
    }
    if (init?.method === 'POST') return Response.json({});
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: FILES, annotations });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/charlie', project: PROJECT, ...sessions });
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
  annotations = [];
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
        <ThreadPane thread={threadOf(messages)} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
}

const card = () => document.querySelector<HTMLElement>(`[data-plan-card="${PLAN_ID}"]`)!;
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const press = async (attr: string) => {
  await act(async () => card().querySelector<HTMLButtonElement>(`[${attr}]`)!.click());
  await settle();
};

test.skipIf(!hasDom)('the same agent wrote after its plan: Send back rides the reply to that later message, naming the plan', async () => {
  annotations = [onStep];
  await render([ROOT, plan(), msg(LATER_ID, 'Also attached the mock of the sign-in page.')]);
  await press('data-plan-send-back');
  expect(posted).toHaveLength(1);
  expect(posted[0]!.path).toContain(`/messages/${LATER_ID}/reply`);
  expect(posted[0]!.body).toMatchObject({ plan: { outcome: 'send_back', message_id: PLAN_ID }, annotation_ids: ['ann_m1'] });
});

test.skipIf(!hasDom)('the same agent wrote after its plan: Start still sends the go-ahead to the plan\'s session', async () => {
  await render([ROOT, plan(), msg(LATER_ID, 'Also attached the mock of the sign-in page.')]);
  await press('data-plan-start');
  expect(posted).toHaveLength(1);
  expect(posted[0]!.body).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID } });
});

test.skipIf(!hasDom)("the plan's agent session ended: Start offers the choice of where it goes, as every Send does, and sends nothing yet", async () => {
  const other = { session: 'ses_other', host: 'claude-code', started_at: AT, last_seen_at: AT, busy: false, idle_since: AT, wrote_thread: false };
  sessions = { sessions: [other], asker: { session: 'ses_cc', live: false } };
  await render([ROOT, msg(PLAN_ID, stepsBody(3), CC, { attachments: FILES, wakes: true })]);
  await press('data-plan-start');
  expect(posted).toHaveLength(0);
  expect(document.querySelector('[data-recipient-list]')).not.toBeNull();
  // A live session picked, the Send that follows carries the Start there.
  act(() => document.querySelector<HTMLButtonElement>('[data-recipient-row="ses_other"] .ib-rpick-name')!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Send')!.click());
  await settle();
  expect(posted).toHaveLength(1);
  expect(posted[0]!.body).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID }, to: { session: 'ses_other' } });
});

test.skipIf(!hasDom)('another agent wrote after the plan: comments only on the full plan go to the plan\'s agent with the answer, none to the other', async () => {
  annotations = [onFullPlan('ann_f1'), onFullPlan('ann_f2')];
  await render([ROOT, plan(), msg(LATER_ID, 'I can take the rollout.', { kind: 'agent', host: 'codex', session: 'ses_b', name: 'Codex' })]);
  expect(text(card().querySelector('[data-plan-send-back]'))).toBe('Send back 2 comments');
  await press('data-plan-send-back');
  expect(posted.map((p) => p.path.includes(`/messages/${PLAN_ID}/reply`))).toEqual([true]);
  expect(posted[0]!.body).toMatchObject({ plan: { outcome: 'send_back', message_id: PLAN_ID }, annotation_ids: ['ann_f1', 'ann_f2'] });
});

test.skipIf(!hasDom)("the person's own reply after Start reads what they did, never the agent's lead line", async () => {
  const lead = `The person started your plan (message ${PLAN_ID}, version 1): go ahead. Its 3 steps are now this thread's checklist: update them as you work.`;
  // As the store writes it: the lead first, and the words the person typed kept apart (`own_words`, drawn as theirs).
  const started = { message_id: PLAN_ID, outcome: 'start', version: 1, comments: 0, checklist: true, at: AT } as const;
  const reply = msg(REPLY_ID, `${lead}\n\nStart with the table.`, { kind: 'person' }, { reply_to: PLAN_ID, plan_result: started, own_words: 'Start with the table.' });
  await render([ROOT, plan(), reply]);
  const bubble = text(document.querySelector(`[data-message-article="${REPLY_ID}"] .ib-body`));
  expect(bubble.startsWith('Started the plan')).toBe(true);
  expect(bubble.endsWith('Start with the table.')).toBe(true);
  expect(bubble).not.toContain('your plan (message');
  act(() => root?.unmount());
  host?.remove();
  // Start with nothing typed: the bubble still says what the person did.
  await render([ROOT, plan(), msg(REPLY_ID, lead, { kind: 'person' }, { reply_to: PLAN_ID, plan_result: started, own_words: '' })]);
  expect(text(document.querySelector(`[data-message-article="${REPLY_ID}"] .ib-body`))).toBe('Started the plan');
});

test.skipIf(!hasDom)('a bold title draws bold without its marks; past 12 steps a note says so and the rest stay as text; names keep their start and extension', async () => {
  await render([ROOT, plan(14)]);
  const first = card().querySelector('[data-plan-step="1"] .ib-pc-title')!;
  expect(text(first)).toBe('Add the webauthn_credentials table');
  expect(text(first.querySelector('strong'))).toBe('webauthn_credentials');
  expect(card().querySelectorAll('[data-plan-step]')).toHaveLength(12);
  expect(text(card().querySelector('[data-plan-over]'))).toBe('Only the first 12 are steps; the rest follow as written.');
  expect(text(card().querySelector('[data-plan-after]'))).toContain('Step 14');
  const sql = card().querySelector('[data-plan-file="credentials-migration.sql"]')!;
  expect([text(sql.querySelector('.ib-fname-h')), text(sql.querySelector('.ib-fname-t'))]).toEqual(['credentials-migration', '.sql']);
});
