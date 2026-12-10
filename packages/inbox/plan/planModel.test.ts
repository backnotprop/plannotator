/**
 * The plan card's pure rules (plan/planModel.ts). What this catches:
 * - the folding rule folding a small plan (needless clicks) or leaving a long one open; a chevron on a one-line step;
 * - the band's progress after Start pointing at the wrong step, or marks drawn on a checklist the agent changed;
 * - a `Needs you:` line not drawn apart, or one inside a code fence taken out of the code;
 * - the foot's places: "2 on the full plan · 1 on step 3 · 1 on architecture.svg" in that order, a file by its name.
 */
import { expect, test } from 'bun:test';
import { inboxPlanChecklistLine, parseInboxPlanBlock } from '@plannotator/core/inbox-actions';
import { INBOX_STEP_TEXT_MAX, type InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { planCarrierOf, planCommentPlaces, planCommentWords, planDetailParts, planFoldOf, planProgressOf, planProgressWords } from './planModel';

const plan = (lines: string[]) => parseInboxPlanBlock([':::plan', 'The plan.', ...lines, ':::'].join('\n'))!;
const SMALL = plan(['1. Check the import window', '   The import ended by 03:40.', '   ```mermaid', '   flowchart LR', '     A --> B', '   ```', '2. Move the cron entry', '   One line.', '3. Push the sweep', '4. Restore in staging', '5. Update the runbook']);
const NINE = plan(Array.from({ length: 9 }, (_, i) => [`${i + 1}. Step ${i + 1}`, '   First line.', ...(i % 2 === 0 ? ['   Second line.'] : [])]).flat());

test('a small plan (5 steps, one diagram) is drawn fully open; more than 6 steps folds, chevrons only on steps with more than one line', () => {
  expect(planFoldOf(SMALL).folds).toBe(false);
  const nine = planFoldOf(NINE);
  expect(nine.folds).toBe(true);
  expect(nine.steps.map((s) => s.foldable)).toEqual([true, false, true, false, true, false, true, false, true]);
  expect(nine.steps[0]!.firstLine).toBe('First line.');
});

test('few steps but heavy details fold; a step that opens on a fence or a picture is foldable with no first line', () => {
  const heavy = plan(['1. A', '   ```mermaid', '   x', '   ```', '2. B', '   ![shot](a.png)', '3. C', '   ```html', '   <p>x</p>', '   ```', '   Then words.']);
  const fold = planFoldOf(heavy);
  expect(fold.folds).toBe(true);
  expect(fold.steps.map((s) => [s.foldable, s.firstLine])).toEqual([[true, null], [true, null], [true, null]]);
});

const AUTHOR = { host: 'claude-code', session: 'ses_cc' };
const list = (titles: string[], statuses: string[]) => ({ agent: AUTHOR, steps: titles.map((step, i) => ({ step, status: statuses[i] as never })) });
const titles = NINE.steps.map((s) => s.title);

test('after Start: each step reads its checklist status by order; the band says the first step not done, or done', () => {
  const progress = planProgressOf(NINE, AUTHOR, [list(titles, ['done', 'done', 'dropped', 'doing', 'todo', 'todo', 'waiting', 'todo', 'todo'])]);
  expect(progress?.slice(0, 4)).toEqual(['done', 'done', 'dropped', 'doing']);
  expect(planProgressWords(progress)).toBe(' · step 4 of 9');
  expect(planProgressWords(titles.map(() => 'done' as const))).toBe(' · done');
});

test('a title with `code` is written to the checklist as plain words, and the card still matches it', () => {
  const coded = plan(['1. Add the `webauthn_credentials` table', '2. Roll out behind `passkeys_enabled`: 5%']);
  // The line Start writes (shared plan-reply.ts planChecklistSteps maps each title through this).
  const lines = coded.steps.map((s) => inboxPlanChecklistLine(s.title, INBOX_STEP_TEXT_MAX));
  expect(lines).toEqual(['Add the webauthn_credentials table', 'Roll out behind passkeys_enabled: 5%']);
  expect(planProgressOf(coded, AUTHOR, [list(lines, ['done', 'doing'])])).toEqual(['done', 'doing']);
});

test('no marks once the checklist is no longer the plan one to one, or it belongs to another session', () => {
  expect(planProgressOf(NINE, AUTHOR, [list(titles.slice(0, 8), titles.map(() => 'todo'))])).toBeNull();
  expect(planProgressOf(NINE, AUTHOR, [list(['Something else', ...titles.slice(1)], titles.map(() => 'todo'))])).toBeNull();
  expect(planProgressOf(NINE, AUTHOR, [{ ...list(titles, titles.map(() => 'todo')), agent: { host: 'codex', session: 'ses_cc' } }])).toBeNull();
  expect(planProgressWords(null)).toBe('');
});

test("a Start sent to another session (the author ended): the progress reads that session's checklist, not the author's", () => {
  const planMsg = { id: 'msg_plan', author: { kind: 'agent', ...AUTHOR } };
  const start = (to?: { host: string; session: string }) => ({ author: { kind: 'person' }, plan_result: { message_id: 'msg_plan', outcome: 'start' }, ...(to ? { to } : {}) });
  const picked = { host: 'codex', session: 'ses_b' };
  expect(planCarrierOf(planMsg, [start(picked)])).toEqual(picked);
  expect(planProgressOf(NINE, planCarrierOf(planMsg, [start(picked)]), [{ ...list(titles, titles.map(() => 'done')), agent: picked }])).toEqual(titles.map(() => 'done'));
  expect(planCarrierOf(planMsg, [start()])).toMatchObject(AUTHOR);
  expect(planCarrierOf(planMsg, [start(AUTHOR)])).toMatchObject(AUTHOR);
});

test('Needs you lines draw apart from the markdown around them; inside a fence they stay code', () => {
  expect(planDetailParts('Before.\nNeeds you: a Pixel.\nAfter.')).toEqual([
    { kind: 'markdown', text: 'Before.' },
    { kind: 'needs', text: 'a Pixel.' },
    { kind: 'markdown', text: 'After.' },
  ]);
  expect(planDetailParts('```\nNeeds you: code\n```')).toEqual([{ kind: 'markdown', text: '```\nNeeds you: code\n```' }]);
});

const record = (id: string, extra: Partial<InboxAnnotationRecord> & Record<string, unknown>) => ({ id, message_id: 'msg_plan', attachment_id: '', removed_at: null, sent_reply_id: null, annotation: {}, ...extra }) as unknown as InboxAnnotationRecord;

test('the foot says where comments wait: the full plan, then steps, then other files by name; sent or removed ones do not count', () => {
  const p = plan(['1. One', '2. Two', '3. Push the sweep', '   So it never overlaps the backup.']);
  const places = planCommentPlaces({
    messageId: 'msg_plan',
    plan: p,
    fileIds: ['att_full', 'att_svg'],
    records: [
      record('a1', { attachment_id: 'att_full' }),
      record('a2', { attachment_id: 'att_full' }),
      record('a3', { message: { kind: 'text' } as never, annotation: { originalText: 'never overlaps' } as never }),
      record('a4', { attachment_id: 'att_svg' }),
      record('a5', { attachment_id: 'att_svg', sent_reply_id: 'msg_reply' }),
      record('a6', { attachment_id: 'att_full', removed_at: '2026-12-10T20:00:00.000Z' }),
    ],
  });
  expect(places.total).toBe(4);
  expect(planCommentWords(places, 'att_full', (id) => (id === 'att_svg' ? 'architecture.svg' : '?'))).toBe('2 on the full plan · 1 on step 3 · 1 on architecture.svg');
});
