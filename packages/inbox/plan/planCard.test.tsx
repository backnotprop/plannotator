/**
 * The plan card (plan/PlanCard.tsx) in the real ThreadPane, over a mocked fetch. What this catches:
 * - the card's four feet drawn in the wrong state: Start with comments waiting, Send back with none, buttons after
 *   the plan was sent back or started, the wrong count or places in "2 on the full plan · 1 on step 3";
 * - Start or Send back not reaching the reply route with the plan's answer (and Send back without its comments);
 * - focus lost after Start (the buttons go) or not in the reply box after Change something;
 * - the files drawn twice (the card and the message's own row), the full plan not first, a tile that opens nothing;
 * - a replaced version not folding to its one line, or the new one not saying its version.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-10T20:00:00.000Z' };
const ROOT_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMA';
const PLAN_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
const V2_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMD';
const AT = '2026-12-10T20:41:00.000Z';
/** The clock, pinned a few minutes after the fixtures: "Started" shows only the time on the same day, a date after. */
const NOW = new Date('2026-12-10T20:55:00.000Z');

const BODY = [
  ':::plan',
  "Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.",
  '1. Check the import window',
  '   The ledger import ended by 03:40 on 29 of the last 30 nights.',
  '2. Move the cron entry in deploy/backup.cron to 04:00',
  '3. Push the retention sweep to 05:30',
  '   So it never overlaps the backup.',
  '4. Restore last night\'s backup in staging',
  '5. Update the on-call runbook and the status page note',
  'Full plan: backup-move-plan.md',
  ':::',
].join('\n');

const NAMES = ['import-times.png', 'rollback-runbook.html', 'backup-move-plan.md', 'restore-drill.log', 'cron-diff.patch', 'status-page-note.md'];
const kindOf = (name: string) => (name.endsWith('.png') ? 'image' : name.endsWith('.html') ? 'html' : name.endsWith('.md') ? 'markdown' : 'text');
const file = (name: string, message = PLAN_ID) =>
  ({ id: `att_${name.replace(/\W/g, '')}`, message_id: message, path: `/work/harbor/${name}`, named_path: null, name, kind: kindOf(name), size: 1200, sent_at: AT, sent_mtime: AT, current: null, changed_since_sent: false, unavailable: null }) as never;

const ROOT = { id: ROOT_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: null, author: { kind: 'person' }, subject: "Can you move harbor's nightly backup to 04:00?", subject_question: null, body: 'It keeps colliding with the ledger import.', created_at: '2026-12-10T20:40:00.000Z', resolved_at: null, idempotency_key: 'c1', to: { host: 'claude-code', session: 'ses_cc' }, started_by_person: true } as InboxMessageWire;
const agent = (id: string, files: number, extra: Partial<InboxMessageWire> = {}) =>
  ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: ROOT_ID, author: { kind: 'agent', host: 'claude-code', session: 'ses_cc', name: 'Claude Code' }, subject: null, subject_question: null, body: BODY, created_at: AT, resolved_at: null, idempotency_key: id, attachments: NAMES.slice(0, files).map((n) => file(n, id)), ...extra }) as InboxMessageWire;
const person = (id: string, result: InboxMessageWire['plan_result']) =>
  ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: PLAN_ID, author: { kind: 'person' }, subject: null, subject_question: null, body: 'x', created_at: '2026-12-10T20:47:00.000Z', resolved_at: null, idempotency_key: id, plan_result: result }) as InboxMessageWire;
const threadOf = (messages: InboxMessageWire[]): InboxThread => ({ thread_id: ROOT_ID, project: PROJECT, subject: ROOT.subject, thread_name: null, resolved_at: null, messages }) as InboxThread;

const record = (id: string, extra: Record<string, unknown>) => ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, message_id: PLAN_ID, version: 'current', created_at: AT, updated_at: AT, removed_at: null, sent_reply_id: null, ...extra });
/** Two comments on the full plan and one on step 3's words. */
const COMMENTS = [
  record('ann_f1', { attachment_id: 'att_backupmoveplanmd', path: '/work/harbor/backup-move-plan.md', annotation: { id: 'ann_f1', type: 'COMMENT', blockId: 'block-1', startOffset: 0, endOffset: 5, originalText: '04:00', text: 'Month-end runs late.', createdA: 1 } }),
  record('ann_f2', { attachment_id: 'att_backupmoveplanmd', path: '/work/harbor/backup-move-plan.md', annotation: { id: 'ann_f2', type: 'COMMENT', blockId: 'block-2', startOffset: 0, endOffset: 4, originalText: 'Goal', text: 'Say who owns it.', createdA: 1 } }),
  record('ann_m1', { attachment_id: '', path: PLAN_ID, message: { kind: 'text' }, annotation: { id: 'ann_m1', type: 'COMMENT', blockId: 'block-0', startOffset: 0, endOffset: 25, originalText: 'never overlaps the backup', text: 'Check Sundays too.', createdA: 1 } }),
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let files: unknown[] = [];
let annotations: unknown[] = [];
let posted: { path: string; body: Record<string, unknown> }[] = [];
let opened: unknown[] = [];

beforeEach(() => {
  if (!hasDom) return;
  setSystemTime(NOW);
  savedFetch = globalThis.fetch;
  posted = [];
  opened = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ message_id: PLAN_ID, questions: [], reply: null, replayed: false });
    }
    if (init?.method === 'POST') return Response.json({});
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: files, annotations });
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
  setSystemTime();
  files = [];
  annotations = [];
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

const pane = (thread: InboxThread) => (
  <div className="pn-inbox">
    <ThreadPane thread={thread} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={(f) => opened.push(f)} onOpenGuide={() => {}} />
  </div>
);

async function render(messages: InboxMessageWire[], filesShown = 0) {
  files = messages.flatMap((m) => (m.author.kind === 'agent' ? (m.attachments ?? []) : [])).slice(0, filesShown || undefined);
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(pane(threadOf(messages)));
  });
  await settle();
}

const card = (id = PLAN_ID) => document.querySelector<HTMLElement>(`[data-plan-card="${id}"]`);
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
/** Each child's words: what reads apart on screen. */
const parts = (el: Element | null | undefined) => [...(el?.children ?? [])].map(text);
const button = (attr: string) => card()!.querySelector<HTMLButtonElement>(`[${attr}]`);

test.skipIf(!hasDom)('a: the band, the summary, the steps and the foot that offers Start; the block is not shown as text', async () => {
  await render([ROOT, agent(PLAN_ID, 3)]);
  const c = card()!;
  expect(text(c.querySelector('.ib-sp-title'))).toBe('Plan');
  expect(text(c.querySelector('[data-plan-status]'))).toBe('Waiting for you to start');
  expect(text(c.querySelector('[data-plan-count]'))).toBe('5 steps');
  expect(text(c.querySelector('[data-plan-summary]'))).toBe("Move harbor's nightly backup from 01:30 to 04:00, after the ledger import ends.");
  expect([...c.querySelectorAll('[data-plan-step] .ib-pc-title')].map(text)).toHaveLength(5);
  expect(text(c.querySelector('[data-plan-step="3"]'))).toContain('So it never overlaps the backup.');
  expect(parts(c.querySelector('[data-plan-foot]'))).toEqual(['Select words in a step to comment on it', 'Change something', 'Start']);
  expect(document.body.textContent).not.toContain(':::plan');
});

test.skipIf(!hasDom)('Start sends the go-ahead on the plan message; after it the band says Started and focus stays in the card', async () => {
  await render([ROOT, agent(PLAN_ID, 0)]);
  await act(async () => button('data-plan-start')!.click());
  await settle();
  expect(posted).toHaveLength(1);
  expect(posted[0]!.path).toContain(`/messages/${PLAN_ID}/reply`);
  expect(posted[0]!.body).toMatchObject({ words: '', plan: { outcome: 'start' } });
  act(() => root!.render(pane(threadOf([ROOT, agent(PLAN_ID, 0), person('msg_01M4XXVG0ZCPSD10B1KPG7DPMC', { message_id: PLAN_ID, outcome: 'start', version: 1, comments: 0, checklist: true, at: '2026-12-10T20:52:00.000Z' })]))));
  await settle();
  expect(text(card()!.querySelector('[data-plan-status]'))).toMatch(/^Started \d{1,2}:52/);
  expect(card()!.querySelector('[data-plan-foot]')).toBeNull();
  expectFocusOn(card()!.querySelector('[data-plan-card-focus]'), 'the card after Start');
});

test.skipIf(!hasDom)('Change something opens the reply box with focus in it', async () => {
  await render([ROOT, agent(PLAN_ID, 0)]);
  await act(async () => button('data-plan-change')!.click());
  await settle();
  expectFocusOn(document.querySelector('textarea'), 'the reply box');
});

test.skipIf(!hasDom)('b: comments waiting say where they are; Send back carries them with the plan answer, Start anyway is quiet', async () => {
  annotations = COMMENTS;
  await render([ROOT, agent(PLAN_ID, 3)]);
  const c = card()!;
  expect(text(c.querySelector('[data-plan-comments]'))).toBe('2 on the full plan · 1 on step 3');
  expect(text(button('data-plan-start-anyway'))).toBe('Start anyway');
  expect(text(button('data-plan-send-back'))).toBe('Send back 3 comments');
  expect(button('data-plan-change')).toBeNull();
  expect(text(c.querySelector('[data-plan-full]'))).toBe('backup-move-plan.mdFull plan · 2 comments');
  await act(async () => button('data-plan-send-back')!.click());
  await settle();
  const sent = posted.find((p) => p.path.includes(PLAN_ID));
  expect(sent?.body).toMatchObject({ plan: { outcome: 'send_back' } });
  expect((sent?.body.annotation_ids as string[] | undefined)?.length).toBe(3);
});

test.skipIf(!hasDom)('c and c2: sent back waits for a new version; version 2 says so and version 1 folds to one line', async () => {
  const back = person('msg_01M4XXVG0ZCPSD10B1KPG7DPMC', { message_id: PLAN_ID, outcome: 'send_back', version: 1, comments: 3, at: '2026-12-10T20:47:00.000Z' });
  await render([ROOT, agent(PLAN_ID, 0), back]);
  expect(text(card()!.querySelector('[data-plan-status]'))).toBe('Sent back with 3 comments');
  expect(text(card()!.querySelector('[data-plan-foot]'))).toBe('Waiting for a new version');
  expect(card()!.querySelectorAll('button')).toHaveLength(0);
  act(() => root!.render(pane(threadOf([ROOT, agent(PLAN_ID, 0), back, agent(V2_ID, 0)]))));
  await settle();
  expect(card()).toBeNull();
  const fold = document.querySelector<HTMLButtonElement>('[data-plan-fold]')!;
  expect(parts(fold).filter(Boolean)).toEqual(['Plan', 'version 1 · sent back with 3 comments']);
  expect(text(card(V2_ID)!.querySelector('[data-plan-status]'))).toBe('Version 2 · Waiting for you to start');
  await act(async () => fold.click());
  expect(card()).not.toBeNull();
});

test.skipIf(!hasDom)('tiles: one, three or six files, the full plan first, shown once (not in the message row), and a tile opens its file', async () => {
  for (const count of [1, 3, 6]) {
    await render([ROOT, agent(PLAN_ID, count)]);
    const tiles = [...card()!.querySelectorAll<HTMLButtonElement>('[data-plan-file]')];
    expect(tiles).toHaveLength(count);
    if (count >= 3) expect(tiles[0]!.getAttribute('data-plan-file')).toBe('backup-move-plan.md');
    expect(document.querySelectorAll(`[data-message-article="${PLAN_ID}"] [data-attachment-name]`)).toHaveLength(0);
    await act(async () => tiles.at(-1)!.click());
    expect(opened.length).toBeGreaterThan(0);
    act(() => root?.unmount());
    host?.remove();
    opened = [];
  }
});
