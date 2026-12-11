/**
 * The plan card's long-plan and later states in the real ThreadPane (plan/PlanCard.tsx, plan/PlanWaiting.tsx), over a
 * mocked fetch. What this catches:
 * - a long plan drawn fully open, a chevron on a one-line step, a toggle that loses focus, Expand all that misses one;
 * - a folded step that holds a comment showing nothing of it;
 * - phase captions numbered or missing, "Needs you" drawn as plain words;
 * - version 1, once opened, with no way to fold it back (or focus lost on the way);
 * - no "Plan waiting on you" chip in the foot, or one that does not land on the card;
 * - progress marks after Start on the wrong steps, or the band not saying which step is next.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxPlanChecklistLine, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { INBOX_STEP_TEXT_MAX, type InboxMessageWire, type InboxProject, type InboxThread } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { PlanCard } = (hasDom ? await import('./PlanCard') : {}) as typeof import('./PlanCard');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-10T20:00:00.000Z' };
const ROOT_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMA';
const PLAN_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
const V2_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMD';
const AT = '2026-12-10T20:41:00.000Z';
/** The clock, pinned a few minutes after the fixtures: "Started" shows only the time on the same day, a date after. */
const NOW = new Date('2026-12-10T20:55:00.000Z');

const BIG = [
  ':::plan',
  "Replace harbor's email-code sign-in with passkeys.",
  '### Groundwork',
  '1. Add the `webauthn_credentials` table',
  '   One table beside `users`.',
  '   ```sql',
  '   create table webauthn_credentials (id bytea primary key);',
  '   ```',
  '2. Put the verifier inside the API',
  '   A module in `auth/passkey/`.',
  '3. Check which browsers can use a passkey',
  '   Every browser harbor supports can.',
  '   Older Firefox needs a security key.',
  '### Build',
  '4. Build the enrol and sign-in routes',
  '   Touches 14 files.',
  '5. Offer a passkey after an email-code sign-in',
  '   One prompt per device; skipping it never asks again for 30 days.',
  '   Skip means no prompt for 30 days.',
  '6. Put “Sign in with a passkey” first',
  '   “Email me a code” stays right under it.',
  '### Roll out',
  '7. Test on real devices in staging',
  '   Needs you: a staging iPhone and a Pixel.',
  '8. Roll out behind `passkeys_enabled`',
  '   Two days at each stage.',
  '   **Rollback:** set the flag to 0%.',
  '9. Watch the fallback rate for two weeks',
  ':::',
].join('\n');

const ROOT = { id: ROOT_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: null, author: { kind: 'person' }, subject: 'Can sign-in move to passkeys?', subject_question: null, body: 'Code emails keep arriving late.', created_at: '2026-12-10T20:40:00.000Z', resolved_at: null, idempotency_key: 'c1', to: { host: 'claude-code', session: 'ses_cc' }, started_by_person: true } as InboxMessageWire;
const AUTHOR = { kind: 'agent', host: 'claude-code', session: 'ses_cc', name: 'Claude Code' } as const;
const agent = (id: string, body = BIG) => ({ id, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: ROOT_ID, author: AUTHOR, subject: null, subject_question: null, body, created_at: AT, resolved_at: null, idempotency_key: id }) as InboxMessageWire;
const back = { id: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC', project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: PLAN_ID, author: { kind: 'person' }, subject: null, subject_question: null, body: 'x', created_at: '2026-12-10T20:47:00.000Z', resolved_at: null, idempotency_key: 'b', plan_result: { message_id: PLAN_ID, outcome: 'send_back', version: 1, comments: 3, at: '2026-12-10T20:47:00.000Z' } } as InboxMessageWire;
const threadOf = (messages: InboxMessageWire[]): InboxThread => ({ thread_id: ROOT_ID, project: PROJECT, subject: ROOT.subject, thread_name: null, resolved_at: null, messages }) as InboxThread;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let annotations: unknown[] = [];

beforeEach(() => {
  if (!hasDom) return;
  setSystemTime(NOW);
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') return Response.json({});
    if (path.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations });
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
  annotations = [];
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

async function draw(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<div className="pn-inbox">{node}</div>);
  });
  await settle();
}
const pane = (messages: InboxMessageWire[]) => <ThreadPane thread={threadOf(messages)} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />;

const card = (id = PLAN_ID) => document.querySelector<HTMLElement>(`[data-plan-card="${id}"]`);
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const toggles = () => [...card()!.querySelectorAll<HTMLButtonElement>('[data-plan-step-toggle]')];

test.skipIf(!hasDom)('a long plan arrives folded: chevrons on steps with more, none on one-line steps; a toggle opens its step and keeps focus', async () => {
  await draw(pane([ROOT, agent(PLAN_ID)]));
  expect(toggles().map((t) => t.getAttribute('data-plan-step-toggle'))).toEqual(['1', '3', '5', '8']);
  expect(text(card()!.querySelector('[data-plan-step="1"]'))).not.toContain('create table');
  const first = toggles()[0]!;
  first.focus();
  await act(async () => first.click());
  expect(first.getAttribute('aria-expanded')).toBe('true');
  expect(text(card()!.querySelector('[data-plan-step="1"]'))).toContain('create table');
  expectFocusOn(first, "step 1's toggle after it opened");
  const all = card()!.querySelector<HTMLButtonElement>('[data-plan-expand-all]')!;
  expect(text(all)).toBe('Expand all');
  await act(async () => all.click());
  expect(toggles().every((t) => t.getAttribute('aria-expanded') === 'true')).toBe(true);
  expect(text(card()!.querySelector('[data-plan-expand-all]'))).toBe('Collapse all');
});

test.skipIf(!hasDom)('captions sit above their steps unnumbered; Needs you draws as the waiting mark and amber words', async () => {
  await draw(pane([ROOT, agent(PLAN_ID)]));
  expect([...card()!.querySelectorAll('[data-plan-caption]')].map(text)).toEqual(['Groundwork', 'Build', 'Roll out']);
  expect(card()!.querySelectorAll('[data-plan-step]')).toHaveLength(9);
  const needs = card()!.querySelector('[data-plan-step="7"] [data-plan-needs-you]')!;
  expect(needs.querySelector('[data-step-mark="waiting"]')).not.toBeNull();
  expect(text(needs)).toBe('Needs you a staging iPhone and a Pixel.');
});

test.skipIf(!hasDom)('a folded step holding a comment shows a comment mark by its chevron', async () => {
  annotations = [{ id: 'ann_1', project_id: PROJECT.id, thread_id: ROOT_ID, message_id: PLAN_ID, attachment_id: '', path: PLAN_ID, version: 'current', created_at: AT, updated_at: AT, removed_at: null, sent_reply_id: null, message: { kind: 'text' }, annotation: { id: 'ann_1', type: 'COMMENT', blockId: 'b', startOffset: 0, endOffset: 5, originalText: 'Rollback', text: 'Who flips it?' } }];
  await draw(pane([ROOT, agent(PLAN_ID)]));
  const eight = card()!.querySelector('[data-plan-step-toggle="8"]')!;
  expect(eight.querySelector('[data-plan-step-comments="1"]')).not.toBeNull();
  expect(eight.getAttribute('aria-label')).toBe('Step 8, 1 comment');
});

test.skipIf(!hasDom)('c2: version 1 folds to its line, opens, and folds back; focus follows each press', async () => {
  await draw(pane([ROOT, agent(PLAN_ID), back, agent(V2_ID)]));
  const line = () => document.querySelector<HTMLButtonElement>('[data-plan-fold]');
  await act(async () => line()!.click());
  await settle();
  const foldBack = card()!.querySelector<HTMLButtonElement>('[data-plan-fold-back]')!;
  expect(foldBack.getAttribute('aria-expanded')).toBe('true');
  expect(card()!.querySelector('[data-plan-foot]')).toBeNull();
  expectFocusOn(foldBack, 'the fold-back chevron of version 1');
  await act(async () => foldBack.click());
  await settle();
  expect(card()).toBeNull();
  expectFocusOn(line(), "version 1's folded line");
  expect(text(card(V2_ID)!.querySelector('[data-plan-status]'))).toBe('Version 2 · Waiting for you to start');
});

test.skipIf(!hasDom)('the foot says "Plan waiting on you" while the plan waits, and a press lands focus on the card', async () => {
  await draw(pane([ROOT, agent(PLAN_ID)]));
  const chip = document.querySelector<HTMLButtonElement>('[data-plan-waiting]')!;
  expect(text(chip.querySelector('.ib-pc-chip-long'))).toBe('Plan waiting on you');
  expect(text(chip.querySelector('[aria-hidden="true"].ib-pc-chip-short'))).toBe('Plan');
  await act(async () => chip.click());
  await settle();
  expectFocusOn(card()!.querySelector('[data-plan-card-focus]'), 'the plan card after the foot chip');
  act(() => root!.render(<div className="pn-inbox">{pane([ROOT, agent(PLAN_ID), back])}</div>));
  await settle();
  expect(document.querySelector('[data-plan-waiting]')).toBeNull();
});

test.skipIf(!hasDom)("Only questions lists the waiting plan with Open, which lands on the plan's message; none once it was answered", async () => {
  const { PlanWaitingRow } = await import('./PlanWaiting');
  const jumps: string[] = [];
  await draw(<PlanWaitingRow messages={[ROOT, agent(PLAN_ID)]} onJump={(id) => jumps.push(id)} />);
  const row = document.querySelector('[data-qo-plan]')!;
  expect(text(row.querySelector('.ib-pc-qo-w'))).toBe("Plan waiting on you Replace harbor's email-code sign-in with passkeys.");
  expect(text(row.querySelector('button'))).toBe('Open');
  await act(async () => row.querySelector('button')!.click());
  expect(jumps).toEqual([PLAN_ID]);
  act(() => root!.render(<PlanWaitingRow messages={[ROOT, agent(PLAN_ID), back]} onJump={() => {}} />));
  expect(document.querySelector('[data-qo-plan]')).toBeNull();
});

test.skipIf(!hasDom)('after Start: each step carries its checklist mark, done steps dim, the band names the next step; a changed checklist shows none', async () => {
  const plan = parseInboxPlanBlock(BIG)!;
  const steps = (statuses: string[], titles = plan.steps.map((s) => inboxPlanChecklistLine(s.title, INBOX_STEP_TEXT_MAX))) => [{ agent: AUTHOR, steps: titles.map((step, i) => ({ step, status: statuses[i] ?? 'todo', note: null, at: AT })) }];
  const state = { message_id: PLAN_ID, version: 1, state: 'started' as const, result: { message_id: PLAN_ID, outcome: 'start' as const, version: 1, comments: 0, checklist: true, at: '2026-12-10T20:52:00.000Z' }, replied: true };
  const share = (lists: unknown) => ({ messages: [], files: [], records: [], steps: lists, openId: null, open: () => {}, start: async () => {}, sendWith: async () => {}, change: () => {} }) as never;
  await draw(<PlanCard message={agent(PLAN_ID)} plan={plan} state={state} share={share(steps(['done', 'done', 'done', 'doing']))} live />);
  expect(text(card()!.querySelector('[data-plan-status]'))).toMatch(/^Started \d{1,2}:52.* · step 4 of 9$/);
  expect(card()!.querySelectorAll('[data-plan-step-status="done"]')).toHaveLength(3);
  expect(card()!.querySelector('[data-plan-step="4"] [data-steps-pie]')).not.toBeNull();
  act(() => root!.render(<div className="pn-inbox"><PlanCard message={agent(PLAN_ID)} plan={plan} state={state} share={share(steps(['done'], ['Something else']))} live /></div>));
  expect(card()!.querySelector('[data-plan-step-status]')).toBeNull();
  expect(text(card()!.querySelector('[data-plan-status]'))).toMatch(/^Started \d{1,2}:52\s?[AP]?M?$/);
});
