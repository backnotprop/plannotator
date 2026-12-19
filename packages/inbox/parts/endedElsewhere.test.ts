/**
 * A coordinator's card that closed because its agent took the question back says who closed it and, when the record
 * carries it, why. The two fields come from a newer Inbox: a record without them still reads as closed by the agent,
 * and one that ended another way never claims the agent closed it.
 */
import { expect, test } from 'bun:test';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { whenTime } from '../format';
import { closedByAgent, endedElsewhere, endedWithoutAnswer } from './endedElsewhere';

const AT = '2026-12-19T14:06:00.000Z';
const closed = (settled: Record<string, unknown> | null, more: Partial<InboxQuestion> = {}) =>
  ({ key: 'q1', state: 'closed', revision: 0, sent_revision: 0, sent_reply_id: null, set_aside_at: null, answer: null, stand_in: { settled }, ...more }) as unknown as InboxQuestion;

test('who closed it and why are read only from a take-back, and only when they are words', () => {
  expect(closedByAgent(closed({ state: 'replaced', at: AT }))).toEqual({ by: null, reason: null });
  expect(closedByAgent(closed({ state: 'replaced', at: AT, closed_by: ' Claude Code ', reason: ' set by the ledger. ' }))).toEqual({ by: 'Claude Code', reason: 'set by the ledger.' });
  expect(closedByAgent(closed({ state: 'replaced', at: AT, closed_by: 7, reason: '  ' }))).toEqual({ by: null, reason: null });
  expect(closedByAgent(closed({ state: 'closed', at: AT, closed_by: 'Claude Code', reason: 'x' }))).toBeNull();
  expect(closedByAgent(closed(null))).toBeNull();
});

test('the closed line in each form', () => {
  const t = whenTime(AT);
  expect(endedElsewhere(closed({ state: 'replaced', at: AT }), false)).toBe(`Closed by the agent · ${t}`);
  expect(endedElsewhere(closed({ state: 'replaced', at: AT, closed_by: 'Claude Code' }), false)).toBe(`Closed by Claude Code · ${t}`);
  expect(endedElsewhere(closed({ state: 'replaced', at: AT, closed_by: 'Claude Code', reason: 'asked in the coordinator chat instead.' }), false)).toBe(`Closed by Claude Code: asked in the coordinator chat instead · ${t}`);
  // A reason the server cut short: no comma or space left hanging before its "…".
  expect(endedElsewhere(closed({ state: 'replaced', at: AT, closed_by: 'Claude Code', reason: 'nothing here needs deciding any more, …' }), false)).toBe(`Closed by Claude Code: nothing here needs deciding any more… · ${t}`);
  // Its thread was archived, or the question is gone: no agent closed it.
  expect(endedElsewhere(closed({ state: 'closed', at: AT }), false)).toBe(`The agent no longer asks this · ${t}`);
});

test('a pick saved on the card and never sent is named after the closed line', () => {
  const pick = { v: 1, key: 'q1', kind: 'single', selected: ['South quay'] } as unknown as InboxQuestion['answer'];
  expect(endedWithoutAnswer(closed({ state: 'replaced', at: AT, closed_by: 'Claude Code', reason: 'no longer needed' }, { answer: pick }), false)).toBe(`Closed by Claude Code: no longer needed · ${whenTime(AT)}. Your answer was not sent.`);
});
