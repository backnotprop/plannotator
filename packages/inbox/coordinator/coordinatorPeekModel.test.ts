import { expect, test } from 'bun:test';
import type { InboxStepsWire } from '@plannotator/core/inbox-types';
import { peekSteps } from './coordinatorPeekModel';

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 3, h, m)).toISOString();

const list = (steps: [InboxStepsWire['steps'][number]['status'], string, string?][], presence: InboxStepsWire['presence'] = 'working'): InboxStepsWire => ({
  id: 'stp_1', project_id: 'prj_harbor', thread_id: 'msg_t', agent: { kind: 'agent', host: 'codex', session: 'ses_1', name: null }, updated_at: at(9), presence,
  steps: steps.map(([status, step, note]) => ({ status, step, note: note ?? null, at: at(9) })),
});

test('steps: only the ones still to do, doing then waiting then todo, from the newest list; none when all are done', () => {
  const got = peekSteps([list([['done', 'Read the client'], ['todo', 'Wire it into the client'], ['dropped', 'Old idea'], ['waiting', 'Decide what a 429 does'], ['doing', 'Cover the edge pages', '7 of 12 written']]), list([['todo', 'An older session']])]);
  expect(got.steps.map((s) => [s.status, s.step, s.note])).toEqual([
    ['doing', 'Cover the edge pages', '7 of 12 written'],
    ['waiting', 'Decide what a 429 does', null],
    ['todo', 'Wire it into the client', null],
  ]);
  expect(got.presence).toBe('working');
  expect(peekSteps([list([['done', 'a'], ['done', 'b']])]).steps).toEqual([]);
  // A cleared list is gone: the next one is the newest.
  expect(peekSteps([list([]), list([['todo', 'Next']])]).steps.map((s) => s.step)).toEqual(['Next']);
});
