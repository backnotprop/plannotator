/**
 * What a Threads row's peek shows (coordinatorPeekModel.ts). What this catches: a done or dropped step drawn as still to
 * do, the steps out of their order, more than two events or the wrong two, an event out of time order, a made-up event
 * (a PR merge with no time the Inbox saw, a reply that is not there), the peek repeating the row's own status line, an
 * event that says something untrue (a "Last message" when the person's reply is newest, a merge drawn with a time that
 * is only when the Inbox saw it, a closed PR drawn as open), a summary line or a cleared one brought back as an event,
 * and a row offered a peek with nothing in it but its start line.
 */
import { expect, test } from 'bun:test';
import type { InboxStepsWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorActivity } from '../../shared/inbox/coordinator-types';
import type { GridThreadIn } from '../../shared/inbox/grid';
import { peekEvents, peekSteps, peekWorthOpening } from './coordinatorPeekModel';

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

test('events: the two newest, oldest of the two first, from the coordinator, the person and the PR; never "Last message"', () => {
  const events = peekEvents(
    thread({ last_agent_at: at(10, 52), sent: { at: at(9, 40), checked_at: null }, pulls: [{ key: 'gh:o/r#412', label: '#412', state: 'draft', added_at: at(9, 33), read_at: null, checks: null, review: null }] }),
    { how: 'started', added_at: at(8) },
    [act('flagged', 'The run moved to Studio.', at(9, 54)), act('note', 'Another thread', at(11), 'msg_other')],
  );
  expect(events.map((e) => [e.who.kind, e.text, e.at])).toEqual([
    ['person', 'You replied', at(9, 40)],
    ['coordinator', 'The run moved to Studio.', at(9, 54)],
  ]);
  // The agent's newest message alone is not an event: it would read "Last message" even when the person's reply is newer.
  expect(peekEvents(thread({ last_agent_at: at(10, 52) }), { how: 'started', added_at: at(8) }, []).map((e) => e.text)).toEqual(['Started it']);
});

test('events: a summary line, and an activity line with the words of a summary line the person cleared, are not events', () => {
  const activity = [act('summary', 'Pagination is ready for review', at(9)), act('note', 'Ledger rounding  bug is STUCK on the fixture', at(10)), act('note', 'Told it to cover the last page', at(11))];
  const cleared = [{ text: 'ledger rounding bug is stuck on the fixture', at: at(12) }];
  expect(peekEvents(thread(), { how: 'started', added_at: at(8) }, activity, [], cleared).map((e) => e.text)).toEqual(['Started it', 'Told it to cover the last page']);
  // Nothing cleared: the note shows; the summary line still does not.
  expect(peekEvents(thread(), { how: 'started', added_at: at(8) }, activity).map((e) => e.text)).toEqual(['Ledger rounding  bug is STUCK on the fixture', 'Told it to cover the last page']);
});

test('events: a merge is drawn with no time; an added PR keeps its time and wears its state now (closed, unknown)', () => {
  const pulls = [
    { key: 'gh:o/r#398', label: '#398', state: 'merged', added_at: null, read_at: at(11, 58), checks: 'passing', review: null },
    { key: 'gh:o/r#401', label: '#401', state: 'closed', added_at: at(10), read_at: at(10, 30), checks: null, review: null },
    { key: 'gh:o/r#402', label: '#402', state: 'unknown', added_at: at(11), read_at: null, checks: null, review: null },
  ] as GridThreadIn['pulls'];
  const events = peekEvents(thread({ pulls }), { how: 'started', added_at: at(8) }, []).slice(-2);
  expect(events.map((e) => [e.text, e.who, e.timed])).toEqual([
    ['PR #402 added', { kind: 'pr', state: 'unknown' }, true],
    ['PR #398 merged', { kind: 'pr', state: 'merged' }, false],
  ]);
  const closed = peekEvents(thread({ pulls: [pulls[1]!] }), { how: 'started', added_at: at(8) }, []);
  expect(closed.map((e) => [e.text, e.who])).toEqual([
    ['Started it', { kind: 'coordinator' }],
    ['PR #401 added', { kind: 'pr', state: 'closed' }],
  ]);
});

test('worth opening: a step still to do, or an event other than the start line; the start line alone is not', () => {
  const started = peekEvents(thread(), { how: 'started', added_at: at(8) }, []);
  expect(peekWorthOpening(false, started)).toBe(false);
  expect(peekWorthOpening(true, started)).toBe(true);
  // Its start said by an activity line is still only its start.
  expect(peekWorthOpening(false, peekEvents(thread(), { how: 'adopted', added_at: at(8) }, [act('adopted', 'Took it on from Laptop', at(8))]))).toBe(false);
  expect(peekWorthOpening(false, peekEvents(thread({ sent: { at: at(9), checked_at: null } }), { how: 'started', added_at: at(8) }, []))).toBe(true);
});

test('events: every kind known, in time order; a merge only with the time the Inbox saw it; an adopted thread reads as taken on', () => {
  const merged = thread({ sent: { at: at(9, 40), checked_at: null }, pulls: [{ key: 'gh:o/r#398', label: '#398', state: 'merged', added_at: at(9), read_at: at(11, 58), checks: 'passing', review: null }] });
  expect(peekEvents(merged, { how: 'adopted', added_at: at(8) }, []).map((e) => [e.who, e.text])).toEqual([
    [{ kind: 'person' }, 'You replied'],
    [{ kind: 'pr', state: 'merged' }, 'PR #398 merged'],
  ]);
  expect(peekEvents(thread({ pulls: merged.pulls }), { how: 'adopted', added_at: at(8) }, []).map((e) => e.text)).toEqual(['PR #398 added', 'PR #398 merged']);
  expect(peekEvents(thread(), { how: 'adopted', added_at: at(8) }, []).map((e) => e.text)).toEqual(['Took it on']);
  // A thread it opened to an agent already running: it started the thread, it did not take one on.
  expect(peekEvents(thread(), { how: 'sent', added_at: at(8) }, []).map((e) => e.text)).toEqual(['Started it']);
  // Merged with no time seen: no merge event is made up.
  const noTime = thread({ pulls: [{ key: 'gh:o/r#5', label: '#5', state: 'merged', added_at: null, read_at: null, checks: null, review: null }] });
  expect(peekEvents(noTime, { how: 'started', added_at: at(8) }, []).map((e) => e.text)).toEqual(['Started it']);
  // An activity line that says it started replaces the entry's own.
  expect(peekEvents(thread(), { how: 'started', added_at: at(8) }, [act('started', 'Started it with Codex on Laptop', at(8))]).map((e) => e.text)).toEqual(['Started it with Codex on Laptop']);
});

test("events: never the row's own words again (its status line), and a time that does not read is left out", () => {
  const events = peekEvents(thread({ sent: { at: 'not a time', checked_at: null } }),{ how: 'started', added_at: at(8) }, [act('status', 'reproducing it', at(9)), act('status', 'writing the cursor tests', at(10))], ['writing the cursor tests', null]);
  expect(events.map((e) => e.text)).toEqual(['Started it', 'reproducing it']);
});
