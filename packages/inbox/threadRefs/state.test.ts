/**
 * The state a thread's chip or card names (threadRefs/state.ts). What regresses if this fails: a chip says nothing
 * for one open question, calls a thread Working while it waits on the person, or calls every thread of a working agent
 * Working when the agent is at work in another one.
 */
import { expect, test } from 'bun:test';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { agentWorksHere, threadRefState } from './state';

const NOW = Date.parse('2026-12-05T10:00:00.000Z');

function row(id: string, over: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: id,
    project: { id: 'prj_1', name: 'harbor' },
    subject: 'A subject',
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null },
    last_at: '2026-12-05T09:00:00.000Z',
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    section: 'new',
    unseen: 0,
    unread: false,
    read_at: null,
    ...over,
  } as InboxListRow;
}

const asks = (open: number, actions = 0) => ({ open, picked: 0, stopped: false, holds_up: [], prompt: 'Which?', actions });

test('what waits on the person is said in full, one question too', () => {
  expect(threadRefState(row('a', { section: 'waiting', questions: asks(1) }), NOW)).toEqual({ kind: 'wait', short: '1', words: '1 question waiting on you' });
  expect(threadRefState(row('a', { section: 'waiting', questions: asks(3, 1) }), NOW).words).toBe('2 questions, 1 action item waiting on you');
});

test('working wins over news, never over a question; quiet is done, the archive archived', () => {
  const steps = { done: 1, total: 3, doing: 'Read the gauge', at: '2026-12-05T09:49:00.000Z' };
  expect(threadRefState(row('a', { unseen: 1, steps_progress: steps }), NOW)).toMatchObject({ kind: 'working', words: 'Working · 11m' });
  expect(threadRefState(row('a', { unseen: 1 }), NOW, true).kind).toBe('working');
  expect(threadRefState(row('a', { unseen: 1 }), NOW).kind).toBe('new');
  expect(threadRefState(row('a', { section: 'waiting', questions: asks(1) }), NOW, true).kind).toBe('wait');
  expect(threadRefState(row('a', { section: 'quiet', read_at: '2026-12-05T09:00:00.000Z' }), NOW, true).kind).toBe('done');
  expect(threadRefState(row('a', { section: 'quiet', resolved_at: '2026-12-05T08:00:00.000Z' }), NOW).kind).toBe('archived');
});

test('a working agent works on the thread it moved in last, not on every thread it wrote', () => {
  const older = row('old', { last_agent_at: '2026-12-05T08:00:00.000Z' });
  const newer = row('new', { last_agent_at: '2026-12-05T09:30:00.000Z' });
  const session = (r: InboxListRow) => (r.author.kind === 'agent' ? (r.author.session ?? null) : null);
  const agents = [{ session: 'ses_a', state: 'working' }];
  expect(agentWorksHere(newer, [older, newer], agents, session)).toBe(true);
  expect(agentWorksHere(older, [older, newer], agents, session)).toBe(false);
  expect(agentWorksHere(newer, [older, newer], [{ session: 'ses_a', state: 'idle' }], session)).toBe(false);
});

test('an agent at rest that still waits on background work it started: the chip says Waiting, in full what and how long; Working wins while it works, what waits on the person wins over both', () => {
  const waiting_on = { what: 'Run the boat tests', since: '2026-12-05T09:52:00.000Z', more: 1 };
  expect(threadRefState(row('a', { section: 'sent', waiting_on }), NOW)).toEqual({ kind: 'background', short: 'Waiting', words: 'Waiting on Run the boat tests and 1 more · 8 min' });
  expect(threadRefState(row('a', { section: 'sent', waiting_on: { ...waiting_on, since: '2026-12-05T09:59:30.000Z', more: 0 } }), NOW).words).toBe('Waiting on Run the boat tests');
  expect(threadRefState(row('a', { run: 'working', waiting_on }), NOW).short).toBe('Working');
  expect(threadRefState(row('a', { section: 'waiting', questions: asks(1), waiting_on }), NOW).kind).toBe('wait');
});
