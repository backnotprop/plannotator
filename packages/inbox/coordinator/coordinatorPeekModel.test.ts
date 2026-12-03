/**
 * What a Threads row's peek shows (coordinatorPeekModel.ts). What this catches: a done or dropped step drawn as still to
 * do, the steps out of their order, more than two events or the wrong two, an event out of time order, a made-up event
 * (a PR merge with no time the Inbox saw, a reply that is not there), and the peek repeating the row's own status line.
 */
import { expect, test } from 'bun:test';
import type { InboxStepsWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorActivity } from '../../shared/inbox/coordinator-types';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { peekEvents, peekSteps } from './coordinatorPeekModel';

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

const thread = (over: Partial<GridThreadIn> = {}): Pick<GridThreadIn, 'id' | 'agent' | 'last_agent_at' | 'sent' | 'pulls'> => ({
  id: 'msg_t', agent: { key: 'a', name: 'Codex', host: 'codex' }, last_agent_at: null, sent: null, pulls: [], ...over,
});
const act = (kind: InboxCoordinatorActivity['kind'], text: string, when: string, thread_id: string | null = 'msg_t'): InboxCoordinatorActivity => ({ kind, thread_id, text, at: when });

test('events: the two newest, oldest of the two first, from the coordinator, the person, the agent and the PR', () => {
  const events = peekEvents(
    thread({ last_agent_at: at(10, 52), sent: { at: at(9, 40), checked_at: null }, pulls: [{ key: 'gh:o/r#412', label: '#412', state: 'draft', added_at: at(9, 33), read_at: null, checks: null, review: null }] }),
    { how: 'started', added_at: at(8) },
    [act('flagged', 'The run moved to Studio.', at(9, 54)), act('note', 'Another thread', at(11), 'msg_other')],
  );
  expect(events.map((e) => [e.who.kind, e.text, e.at])).toEqual([
    ['coordinator', 'The run moved to Studio.', at(9, 54)],
    ['agent', 'Last message', at(10, 52)],
  ]);
});

test('events: every kind known, in time order; a merge only with the time the Inbox saw it; an adopted thread reads as taken on', () => {
  const merged = thread({ sent: { at: at(9, 40), checked_at: null }, pulls: [{ key: 'gh:o/r#398', label: '#398', state: 'merged', added_at: at(9), read_at: at(11, 58), checks: 'passing', review: null }] });
  expect(peekEvents(merged, { how: 'adopted', added_at: at(8) }, []).map((e) => [e.who, e.text])).toEqual([
    [{ kind: 'person' }, 'You replied'],
    [{ kind: 'pr', state: 'merged' }, 'PR #398 merged'],
  ]);
  expect(peekEvents(thread({ pulls: merged.pulls }), { how: 'adopted', added_at: at(8) }, []).map((e) => e.text)).toEqual(['PR #398 added', 'PR #398 merged']);
  expect(peekEvents(thread(), { how: 'adopted', added_at: at(8) }, []).map((e) => e.text)).toEqual(['Took it on']);
  // Merged with no time seen: no merge event is made up.
  const noTime = thread({ pulls: [{ key: 'gh:o/r#5', label: '#5', state: 'merged', added_at: null, read_at: null, checks: null, review: null }] });
  expect(peekEvents(noTime, { how: 'started', added_at: at(8) }, []).map((e) => e.text)).toEqual(['Started it']);
  // An activity line that says it started replaces the entry's own.
  expect(peekEvents(thread(), { how: 'started', added_at: at(8) }, [act('started', 'Started it with Codex on Laptop', at(8))]).map((e) => e.text)).toEqual(['Started it with Codex on Laptop']);
});

test("events: never the row's own words again (its status line), and a time that does not read is left out", () => {
  const events = peekEvents(thread({ last_agent_at: 'not a time' }), { how: 'started', added_at: at(8) }, [act('status', 'reproducing it', at(9)), act('status', 'writing the cursor tests', at(10))], ['writing the cursor tests', null]);
  expect(events.map((e) => e.text)).toEqual(['Started it', 'reproducing it']);
});
