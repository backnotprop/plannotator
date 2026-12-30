/**
 * A plan's goal and key decisions on its card (plan/PlanDecisions.tsx, planDecisionsModel.ts, planSwitches.ts), in the
 * real ThreadPane over a mocked fetch. What this catches:
 * - a plan without a goal or decisions drawing anything new;
 * - the decisions open at rest, or a switch that never reaches the reply (`plan.decisions`) or the foot;
 * - the foot's buttons wrong for any mix of comments and switches (the matrix below);
 * - a switch lost on a reload (its draft not written, or not read back), or a stale draft switching a decision the plan
 *   no longer offers;
 * - a comment on a decision counted "on the plan", or the feedback the agent reads not naming the decision;
 * - the plan's own words before step 1 (a to-do list after the decisions) drawn nowhere;
 * - a decision's comment left without its highlight when the decision opens (they are folded when the page loads).
 *
 * DOM-gated (the pane): runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. The model tests run always.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { planDecisionCommentLine, planFootActions } from '@plannotator/ui/components/plan-card/planDecisionsModel';
import { planMarkNow, planSwitchKey, setPlanSwitchStore } from './planSwitches';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-12-10T20:00:00.000Z' };
const ROOT_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMA';
const PLAN_ID = 'msg_01M4XXVG0ZCPSD10B1KPG7DPMB';
const AT = '2026-12-10T20:41:00.000Z';

const STEPS = ['1. Add the upload_sessions table', '   One row per upload.', '2. Make the web uploader send chunks and resume'];
const BODY = [
  ':::plan',
  "Move harbor's uploads to resumable chunks.",
  'Goal: A 2 GB upload over a flaky link finishes without starting again.',
  'Not doing: the 5 GB size limit.',
  'Decision: Chunk size',
  '  - [x] Fixed 8 MB chunks — every retry resends the same byte range',
  '  - [ ] Adaptive size per upload — fewer requests on fast links',
  '  Why: Resume only works if chunk edges stay put between tries.',
  '  Cost: A fast office link sends more requests than it needs.',
  'Decision: Old upload endpoint',
  '  - [x] Keep /upload for two releases',
  '  - [ ] Remove /upload now',
  ...STEPS,
  ':::',
].join('\n');
const PLAIN = [':::plan', "Move harbor's uploads to resumable chunks.", ...STEPS, ':::'].join('\n');

const ROOT = { id: ROOT_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: null, author: { kind: 'person' }, subject: 'Resumable uploads: plan before I build', subject_question: null, body: 'Plan it first.', created_at: '2026-12-10T20:40:00.000Z', resolved_at: null, idempotency_key: 'c1', to: { host: 'claude-code', session: 'ses_cc' }, started_by_person: true } as InboxMessageWire;
const agent = (body: string) => ({ id: PLAN_ID, project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: ROOT_ID, author: { kind: 'agent', host: 'claude-code', session: 'ses_cc', name: 'Claude Code' }, subject: null, subject_question: null, body, created_at: AT, resolved_at: null, idempotency_key: 'p1', attachments: [] }) as InboxMessageWire;
const threadOf = (messages: InboxMessageWire[]): InboxThread => ({ thread_id: ROOT_ID, project: PROJECT, subject: ROOT.subject, thread_name: null, resolved_at: null, messages }) as InboxThread;
const onDecision = { id: 'ann_d1', project_id: PROJECT.id, thread_id: ROOT_ID, message_id: PLAN_ID, version: 'current', created_at: AT, updated_at: AT, removed_at: null, sent_reply_id: null, attachment_id: '', path: PLAN_ID, message: { kind: 'text' }, annotation: { id: 'ann_d1', type: 'COMMENT', blockId: 'block-0', startOffset: 0, endOffset: 17, originalText: 'Fixed 8 MB chunks', text: 'Why not 16?', createdA: 1 } };

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let annotations: unknown[] = [];
let posted: Record<string, unknown>[] = [];
let drafts = new Map<string, string>();
let restoreStore: (() => void) | null = null;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  drafts = new Map();
  restoreStore = setPlanSwitchStore({ read: async (_t, key) => drafts.get(key) ?? null, write: async (_t, key, value) => void (value === '' ? drafts.delete(key) : drafts.set(key, value)) });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST' && path.endsWith('/reply')) {
      posted.push(JSON.parse(String(init.body)));
      return Response.json({ message_id: PLAN_ID, questions: [], reply: null, replayed: false });
    }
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
  restoreStore?.();
  annotations = [];
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

async function render(body: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={threadOf([ROOT, agent(body)])} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />
      </div>,
    );
  });
  await settle();
}

const card = () => document.querySelector<HTMLElement>(`[data-plan-card="${PLAN_ID}"]`)!;
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const footParts = () => [...card().querySelector('[data-plan-foot]')!.children].map(text);
const click = async (selector: string) => {
  await act(async () => card().querySelector<HTMLElement>(selector)!.click());
  await settle();
};

test('the foot for every mix of comments and switches (quiet, then primary)', () => {
  const words = (c: number, n: number) => Object.values(planFootActions(c, n)).map((a) => (a.kind === 'send' ? `${a.label} [${a.outcome}]` : a.label));
  expect(words(0, 0)).toEqual(['Change something', 'Start [start]']);
  expect(words(0, 1)).toEqual(['Send back [send_back]', 'Start with 1 change [start]']);
  expect(words(0, 2)).toEqual(['Send back [send_back]', 'Start with 2 changes [start]']);
  expect(words(3, 0)).toEqual(['Start anyway [start_anyway]', 'Send back 3 comments [send_back]']);
  expect(words(1, 2)).toEqual(['Start with 2 changes [start_anyway]', 'Send back 1 comment [send_back]']);
});

test('the feedback names the decision a comment is on; words in a step stay the step\'s', () => {
  expect(planDecisionCommentLine({ originalText: 'Adaptive size per upload' }, BODY)).toBe('On key decision "Chunk size".');
  expect(planDecisionCommentLine({ originalText: 'One row per upload.' }, BODY)).toBeNull();
  expect(planDecisionCommentLine({ originalText: 'Adaptive size per upload' }, PLAIN)).toBeNull();
});

test.skipIf(!hasDom)('a plan without a goal or decisions draws nothing new', async () => {
  await render(PLAIN);
  expect(card().querySelector('[data-plan-goal], [data-plan-not-doing], [data-plan-decisions-toggle], [data-plan-decision], [data-plan-intro]')).toBeNull();
  expect(footParts()).toEqual(['Select words in a step to comment on it', 'Change something', 'Start']);
});

test.skipIf(!hasDom)('at rest: the goal line and "2 key decisions"; opened, a row each and Not doing last; a row opens to why, cost and the choice turned down', async () => {
  await render(BODY);
  expect(text(card().querySelector('[data-plan-goal]'))).toBe('Goal: A 2 GB upload over a flaky link finishes without starting again.');
  expect(text(card().querySelector('[data-plan-decisions-toggle]'))).toBe('2 key decisions');
  expect(card().querySelector('[data-plan-decision]')).toBeNull();
  await click('[data-plan-decisions-toggle]');
  const rows = [...card().querySelectorAll('[data-plan-decision], [data-plan-not-doing]')].map(text);
  expect(rows).toEqual(['Chunk size: Fixed 8 MB chunks', 'Old upload endpoint: Keep /upload for two releases', 'Not doing: the 5 GB size limit.']);
  await click('[data-plan-decision-toggle="1"]');
  expect([...card().querySelectorAll('[data-plan-decision-open] > p')].map(text)).toEqual([
    'Why: Resume only works if chunk edges stay put between tries.',
    'Cost: A fast office link sends more requests than it needs.',
    'Turned down: Adaptive size per upload (fewer requests on fast links) Use this instead',
  ]);
});

test.skipIf(!hasDom)("the plan's own to-do list after the decisions is drawn under the goal, before the decisions line, as written", async () => {
  const todo = ['', '- [ ] Ask Charlie Dunn which columns accounting needs', '- [ ] Check the 10k-row months'];
  await render(BODY.replace(`\n${STEPS[0]}`, `\n${todo.join('\n')}\n${STEPS[0]}`));
  const intro = card().querySelector('[data-plan-intro]');
  expect([...(intro?.querySelectorAll('[data-block-id]') ?? [])].map(text)).toEqual(['Ask Charlie Dunn which columns accounting needs', 'Check the 10k-row months']);
  expect(intro!.compareDocumentPosition(card().querySelector('[data-plan-goal]')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect(intro!.compareDocumentPosition(card().querySelector('[data-plan-decisions-toggle]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // The steps are unchanged.
  expect([...card().querySelectorAll('[data-plan-step] .ib-pc-title')].map(text)).toEqual(['Add the upload_sessions table', 'Make the web uploader send chunks and resume']);
});

test.skipIf(!hasDom)("in a plan with no decision, a paragraph before step 1 is drawn too", async () => {
  await render([':::plan', "Move harbor's uploads to resumable chunks.", 'Goal: no upload starts again.', '', 'I read the handler and the client first.', ...STEPS, ':::'].join('\n'));
  expect(text(card().querySelector('[data-plan-intro]'))).toBe('I read the handler and the client first.');
  expect(card().querySelector('[data-plan-decisions-toggle]')).toBeNull();
});

test.skipIf(!hasDom)('a comment on a decision, folded at load, gets its highlight back when the decision opens; folded again and opened, still', async () => {
  annotations = [onDecision];
  await render(BODY);
  const mark = () => card().querySelector('mark.annotation-highlight');
  // Folded at load: its words are not in the page, so nothing is drawn yet.
  expect(mark()).toBeNull();
  await click('[data-plan-decisions-toggle]');
  await until(() => mark()?.textContent === 'Fixed 8 MB chunks');
  await click('[data-plan-decisions-toggle]');
  expect(mark()).toBeNull();
  await click('[data-plan-decisions-toggle]');
  await until(() => mark()?.textContent === 'Fixed 8 MB chunks');
  expect(card().querySelectorAll('mark.annotation-highlight').length).toBe(1);
});

async function until(check: () => boolean) {
  for (let i = 0; i < 40 && !check(); i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
  expect(check()).toBe(true);
}

test.skipIf(!hasDom)('a switch: the row says changed, the foot offers Start with 1 change, and Start carries it; the draft is written', async () => {
  await render(BODY);
  await click('[data-plan-decisions-toggle]');
  await click('[data-plan-decision-toggle="1"]');
  await click('[data-plan-decision-use="Adaptive size per upload"]');
  expect(text(card().querySelector('[data-plan-decision="1"] .ib-pd-line'))).toBe('Chunk size: Adaptive size per upload · changed');
  expect(text(card().querySelector('[data-plan-decision-open] > p'))).toBe("Agent's pick: Fixed 8 MB chunks (every retry resends the same byte range) Switch back");
  expect(text(card().querySelector('[data-plan-decisions-toggle]'))).toBe('2 key decisions · 1 changed');
  expect(footParts()).toEqual(['Chunk size: Adaptive size per upload', 'Send back', 'Start with 1 change']);
  expect(drafts.get(planSwitchKey(PLAN_ID))).toBe('{"1":"Adaptive size per upload"}');
  await click('[data-plan-start]');
  expect(posted.at(-1)).toMatchObject({ plan: { outcome: 'start', message_id: PLAN_ID, decisions: [{ key: 1, title: 'Chunk size', from: 'Fixed 8 MB chunks', to: 'Adaptive size per upload' }] } });
});

test.skipIf(!hasDom)('Switch back undoes it: the foot offers Start again and the draft is emptied', async () => {
  await render(BODY);
  await click('[data-plan-decisions-toggle]');
  await click('[data-plan-decision-toggle="1"]');
  await click('[data-plan-decision-use="Adaptive size per upload"]');
  await click('[data-plan-decision-use="back"]');
  expect(footParts()).toEqual(['Select words in a step to comment on it', 'Change something', 'Start']);
  expect(drafts.has(planSwitchKey(PLAN_ID))).toBe(false);
});

test.skipIf(!hasDom)('a quick switch and switch back land in order: a slow first write never leaves the switch behind', async () => {
  const order: string[] = [];
  let first = true;
  restoreStore?.();
  restoreStore = setPlanSwitchStore({
    read: async (_t, key) => drafts.get(key) ?? null,
    write: async (_t, key, value) => {
      order.push(`start ${value || '(empty)'}`);
      // The first write is slow: unchained, the second would land first and this one would win.
      if (first) {
        first = false;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      if (value === '') drafts.delete(key);
      else drafts.set(key, value);
      order.push(`end ${value || '(empty)'}`);
    },
  });
  await render(BODY);
  await click('[data-plan-decisions-toggle]');
  await click('[data-plan-decision-toggle="1"]');
  await act(async () => card().querySelector<HTMLElement>('[data-plan-decision-use="Adaptive size per upload"]')!.click());
  await act(async () => card().querySelector<HTMLElement>('[data-plan-decision-use="back"]')!.click());
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));
  expect(order).toEqual(['start {"1":"Adaptive size per upload"}', 'end {"1":"Adaptive size per upload"}', 'start (empty)', 'end (empty)']);
  expect(drafts.has(planSwitchKey(PLAN_ID))).toBe(false);
});

test.skipIf(!hasDom)('each switch button names its choice; a press held for the recipient list takes the switches as they are at its Send', async () => {
  await render(BODY);
  await click('[data-plan-decisions-toggle]');
  await click('[data-plan-decision-toggle="1"]');
  // The accessible name starts with the words on the button, so voice control ("click Use this instead") finds it.
  const named = (el: Element) => [el.getAttribute('aria-label'), el.getAttribute('aria-label')!.startsWith(el.textContent!.trim())];
  expect(named(card().querySelector('[data-plan-decision-use="Adaptive size per upload"]')!)).toEqual(['Use this instead: Adaptive size per upload', true]);
  const held = planMarkNow({ message_id: PLAN_ID, outcome: 'start' });
  expect(held.decisions).toBeUndefined();
  await click('[data-plan-decision-use="Adaptive size per upload"]');
  expect(named(card().querySelector('[data-plan-decision-use="back"]')!)).toEqual(['Switch back: Fixed 8 MB chunks', true]);
  expect(planMarkNow(held).decisions).toEqual([{ key: 1, title: 'Chunk size', from: 'Fixed 8 MB chunks', to: 'Adaptive size per upload' }]);
  await click('[data-plan-decision-use="back"]');
  expect(planMarkNow({ ...held, decisions: [{ key: 1, title: 'Chunk size', from: 'Fixed 8 MB chunks', to: 'Adaptive size per upload' }] }).decisions).toBeUndefined();
});

test.skipIf(!hasDom)('a switch survives a reload: the draft is read back; one naming a choice the plan lacks is ignored', async () => {
  drafts.set(planSwitchKey(PLAN_ID), JSON.stringify({ 1: 'Adaptive size per upload', 2: 'Rewrite it in Rust' }));
  await render(BODY);
  expect(text(card().querySelector('[data-plan-decisions-toggle]'))).toBe('2 key decisions · 1 changed');
  expect(footParts()).toEqual(['Chunk size: Adaptive size per upload', 'Send back', 'Start with 1 change']);
});

test.skipIf(!hasDom)('once started, the card shows the switch the Start carried, with no buttons, and the draft is emptied', async () => {
  await render(BODY);
  await click('[data-plan-decisions-toggle]');
  await click('[data-plan-decision-toggle="1"]');
  await click('[data-plan-decision-use="Adaptive size per upload"]');
  const started = { id: 'msg_01M4XXVG0ZCPSD10B1KPG7DPMC', project_id: PROJECT.id, thread_id: ROOT_ID, reply_to: PLAN_ID, author: { kind: 'person' }, subject: null, subject_question: null, body: 'x', created_at: '2026-12-10T20:47:00.000Z', resolved_at: null, idempotency_key: 's1', plan_result: { message_id: PLAN_ID, outcome: 'start', version: 1, comments: 0, checklist: true, decisions: [{ key: 1, title: 'Chunk size', from: 'Fixed 8 MB chunks', to: 'Adaptive size per upload' }], at: '2026-12-10T20:47:00.000Z' } } as InboxMessageWire;
  act(() => root!.render(<div className="pn-inbox"><ThreadPane thread={threadOf([ROOT, agent(BODY), started])} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} /></div>));
  await settle();
  expect(text(card().querySelector('[data-plan-decision="1"] .ib-pd-line'))).toBe('Chunk size: Adaptive size per upload · changed');
  expect(card().querySelector('[data-plan-decision-use]')).toBeNull();
  expect(card().querySelector('[data-plan-foot]')).toBeNull();
  expect(drafts.has(planSwitchKey(PLAN_ID))).toBe(false);
});

test.skipIf(!hasDom)('a comment on a decision: counted on it, not "on the plan"; with a switch too, Start with 1 change carries both', async () => {
  annotations = [onDecision];
  await render(BODY);
  expect(card().querySelector('[data-plan-decisions-comments="1"]')).not.toBeNull();
  expect(footParts()).toEqual(['1 on chunk size', 'Start anyway', 'Send back 1 comment']);
  await click('[data-plan-decisions-toggle]');
  await click('[data-plan-decision-toggle="2"]');
  await click('[data-plan-decision-use="Remove /upload now"]');
  expect([...card().querySelectorAll('[data-plan-comments], [data-plan-changes]')].map(text)).toEqual(['1 on chunk size', 'Old upload endpoint: Remove /upload now']);
  expect(footParts().slice(1)).toEqual(['Start with 1 change', 'Send back 1 comment']);
  await click('[data-plan-start-anyway]');
  const sent = posted.at(-1)!;
  expect(sent).toMatchObject({ plan: { outcome: 'start_anyway', decisions: [{ key: 2, to: 'Remove /upload now' }] } });
  expect(String(sent.feedback)).toContain('On key decision "Chunk size".');
});
