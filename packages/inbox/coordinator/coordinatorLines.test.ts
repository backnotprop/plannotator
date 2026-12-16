/** A done thread in the coordinator's list, from the rows the Inbox list has: under Working only while its agent works on it. */
import { expect, test } from 'bun:test';
import type { InboxAgentsGroup, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { machinesModel } from '../machines';
import { machinePlaces } from './machinePlaces';
import { coordinatorLinesOf, panelGroups } from './useCoordinatorLines';

const NOW = Date.parse('2026-12-14T10:30:00.000Z');
const at = (minute: number) => new Date(Date.parse('2026-12-14T10:00:00.000Z') + minute * 60_000).toISOString();
const row = (id: string, over: Record<string, unknown>) =>
  ({
    thread_id: id, thread_name: id, subject: id, project: { id: 'prj_1', name: 'api' }, section: 'quiet', unread: false, created_at: at(0), last_at: at(5), last_agent_at: at(5),
    author: { kind: 'agent', host: 'codex', session: 'ses_1', name: 'Codex' }, participants: [{ host: 'codex', session: 'ses_1', name: 'Codex' }], addressee: { host: 'codex', session: 'ses_1' },
    questions: { open: 0, prompt: null }, sent: null, run: null, resolved_at: null, waiting_since: null, ...over,
  }) as unknown as InboxListRow;
const coordinator = {
  id: 'coo_1', thread_id: 'msg_chat', name: null, created_at: at(0),
  managed: [{ thread_id: 'msg_a', how: 'started', from_message_id: null, added_at: at(0), done_at: at(6) }],
} as InboxCoordinator;
const groupOfA = (...rows: InboxListRow[]) =>
  coordinatorLinesOf(coordinator, { sections: [{ id: 'quiet', threads: rows }] as unknown as InboxListSection[], groups: null, machines: machinesModel(undefined), labels: {} }, NOW)[0]!.place.group;

test('the person writes to it again and its agent works: Working; the agent stops: Done', () => {
  const again = { last_at: at(20), sent: { at: at(20), checked_at: at(20) } };
  expect(groupOfA(row('msg_a', { ...again, run: 'working' }))).toBe('working');
  expect(groupOfA(row('msg_a', again))).toBe('done');
});

test('its agent is used again for another thread: it stays Done, though its session is busy', () => {
  const other = row('msg_b', { created_at: at(15), last_at: at(15), last_agent_at: null, sent: { at: at(15), checked_at: at(15) }, run: 'working' });
  expect(groupOfA(row('msg_a', { run: 'working' }), other)).toBe('done');
  // Then the person writes to the done one, which had the older activity.
  expect(groupOfA(row('msg_a', { run: 'working', last_at: at(20), sent: { at: at(20), checked_at: at(20) } }), other)).toBe('working');
  // Written, not taken yet: the agent is still on the other one.
  expect(groupOfA(row('msg_a', { run: 'working', last_at: at(20), sent: { at: at(20), checked_at: null } }), other)).toBe('done');
});

test('its agent is being started again for it: Working at once', () => {
  expect(groupOfA(row('msg_a', { run: 'starting', last_at: at(20), sent: { at: at(20), checked_at: null } }))).toBe('working');
});

test('snooze keeps a worker, merged, finished and archived rows share one newest-first group and a question overrides Quiet', () => {
  const c: InboxCoordinator = { ...coordinator, managed: ['first', 'wait', 'merged', 'archived', 'snoozed', 'needs'].map((id) => ({
    thread_id: id, how: 'adopted', added_at: at(0), from_message_id: null,
    ...(id === 'first' ? { done_at: at(14) } : {}),
    ...(id === 'needs' || id === 'wait' ? { quiet_at: at(10) } : {}),
  })) };
  const sections = [{ id: 'quiet', threads: [row('first', {}), row('wait', {}),
    row('merged', { pulls: { headline: { key: 'gh:o/r#3', state: 'merged' }, items: [{ key: 'gh:o/r#3', state: 'merged', added_at: at(1), read_at: at(21) }] } })] }] as InboxListSection[];
  const lines = coordinatorLinesOf(c, {
    sections, groups: null, machines: machinesModel(undefined), labels: {},
    snoozed: [row('snoozed', {}), row('needs', { questions: { open: 1, prompt: 'Ready?' } })],
    coordinator_rows: [row('archived', { resolved_at: at(18) }), row('first', { resolved_at: at(24) }), row('unrelated', {})],
  }, NOW);
  expect(panelGroups(lines).map(({ group, lines }) => [group, ...lines.map((l) => l.id)])).toEqual([
    ['needs_you', 'needs'], ['working', 'snoozed'], ['quiet', 'wait'], ['done', 'merged', 'archived', 'first'],
  ]);
  expect(lines.find((l) => l.id === 'archived')!.place.mark).toBe('archived');
});

test('a draft answer keeps even a finished worker in Needs you until it is sent', () => {
  expect(groupOfA(row('msg_a', { answered_not_sent: true, questions: { picked: 1, open: 0 } }))).toBe('needs_you');
  expect(groupOfA(row('msg_a', { answered_not_sent: false }))).toBe('done');
});

test('a worker whose agent moved to boat is on boat, also on its way back, not before the move lands; a cloud agent is in the cloud', () => {
  const cloud = (state: string, host = 'codex') => {
    const agent = { id: 'ses_1', session: 'ses_1', host, project: null, state: 'working', waiting: 0, live: true, started_at: null, last_seen_at: null, moved: { to: 'boat', state, thread_id: 'msg_a', home: 'Laptop', branch: null, uncommitted: null, error: null } };
    const groups = [{ machine: null, agents: [agent] }] as unknown as InboxAgentsGroup[];
    return coordinatorLinesOf(coordinator, { sections: [{ id: 'quiet', threads: [row('msg_a', {})] }] as unknown as InboxListSection[], groups, machines: machinesModel(undefined), labels: {} }, NOW)[0]!.thread.agent?.cloud ?? null;
  };
  expect(['moving', 'there', 'back', 'failed'].map((state) => cloud(state))).toEqual([null, 'boat', 'boat', null]);
  expect(cloud('failed', 'cloud-claude')).toBe('cloud');
});

test("a worker's app and what it runs in reach its line, also on a linked computer; in the cloud it has none, and an unlisted Oh My Pi session is still Oh My Pi", () => {
  const pi = { host: 'pi', session: 'ses_1', name: 'Oh My Pi' };
  const agentOf = (over: Record<string, unknown> | null, far = false) => {
    const agents = over ? [{ id: 'ses_1', session: 'ses_1', host: 'pi', project: null, state: 'working', waiting: 0, live: true, started_at: null, last_seen_at: null, ...over }] : [];
    const machines = machinesModel(far ? ([{ id: 'ibx_here', name: 'Studio', self: true }, { id: 'ibx_far', name: 'Laptop', self: false, state: 'online' }] as never) : undefined);
    const line = row('msg_a', { author: { kind: 'agent', ...pi }, participants: [pi], addressee: { host: 'pi', session: 'ses_1' }, ...(far ? { machine: 'ibx_far' } : {}) });
    return coordinatorLinesOf(coordinator, { sections: [{ id: 'quiet', threads: [line] }] as unknown as InboxListSection[], groups: [{ machine: far ? 'ibx_far' : null, agents }] as unknown as InboxAgentsGroup[], machines, labels: {} }, NOW)[0]!.thread.agent;
  };
  const place = { kind: 'rex', line: 'Rex · Release / checks' };
  for (const far of [false, true]) expect(agentOf({ runtime: 'oh-my-pi', place }, far)).toMatchObject({ host: 'pi', app: 'oh-my-pi', runsIn: 'Rex · Release / checks' });
  for (const far of [false, true]) expect(agentOf({ runs_in: { in: 'terminal', app: 'ghostty' } }, far)?.runsIn).toBe('a terminal (Ghostty)');
  for (const far of [false, true]) expect(agentOf({ runs_in: { in: 'conductor' } }, far)).toMatchObject({ runsIn: 'Conductor', inConductor: true });
  expect(agentOf({ runs_in: { in: 'conductor' }, moved: { to: 'boat', state: 'there', thread_id: 'msg_a' } })?.inConductor).toBeUndefined();
  expect(agentOf({ place, runs_in: { in: 'herdr' }, moved: { to: 'boat', state: 'there', thread_id: 'msg_a' } })?.runsIn).toBeUndefined();
  expect(agentOf({})?.app).toBeUndefined();
  expect(agentOf(null)?.app).toBe('oh-my-pi');
});

test("an agent that works here from another computer is named by its own computer, and by none in that computer's window", () => {
  const written = { kind: 'agent', host: 'codex', session: 'ses_1', name: 'Codex', machine: 'ibx_laptop', machine_name: 'Laptop' };
  const thread = row('msg_a', { author: written, addressee: null, machine: 'ibx_studio' });
  const seenFrom = (self: 'ibx_studio' | 'ibx_laptop', of = thread) => {
    const machines = machinesModel([{ id: 'ibx_studio', name: 'Studio', self: self === 'ibx_studio' }, { id: 'ibx_laptop', name: 'Laptop', self: self === 'ibx_laptop' }].map((m) => ({ ...m, state: 'online' })) as never);
    return coordinatorLinesOf(coordinator, { sections: [{ id: 'quiet', threads: [of] }] as unknown as InboxListSection[], groups: null, machines, labels: {} }, NOW)[0]!.machine;
  };
  expect([seenFrom('ibx_studio'), seenFrom('ibx_laptop')]).toEqual(['Laptop', null]);
  const own = row('msg_a', { machine: 'ibx_studio' });
  expect([seenFrom('ibx_studio', own), seenFrom('ibx_laptop', own)]).toEqual([null, 'Studio']);
});

test("an agent that works here from another computer is read from that computer's list: what it does and what it runs in", () => {
  const thread = row('msg_a', { author: { kind: 'agent', host: 'codex', session: 'ses_1', name: 'Codex', machine: 'ibx_laptop', machine_name: 'Laptop' }, addressee: null, machine: 'ibx_studio' });
  const agent = { id: 'ses_1', session: 'ses_1', host: 'codex', project: null, state: 'working', waiting: 0, live: true, started_at: null, last_seen_at: null, runs_in: { in: 'herdr' } };
  const groups = [{ machine: 'ibx_studio', agents: [] }, { machine: 'ibx_laptop', agents: [agent] }] as unknown as InboxAgentsGroup[];
  const machines = machinesModel([{ id: 'ibx_studio', name: 'Studio', self: true }, { id: 'ibx_laptop', name: 'Laptop', self: false, state: 'online' }] as never);
  const line = coordinatorLinesOf(coordinator, { sections: [{ id: 'quiet', threads: [thread] }] as unknown as InboxListSection[], groups, machines, labels: {} }, NOW)[0]!;
  expect([line.machine, line.thread.agentState, line.thread.agent?.runsIn]).toEqual(['Laptop', 'working', 'Herdr']);
});

test('running places count distinct agents across threads, with one boat for a thousand workers', () => {
  const machines = machinesModel([{ id: 'studio', name: 'Studio', self: true }, { id: 'mini', name: 'Mac mini', self: false, state: 'online' }] as never);
  const sessions = ['local', 'linked', 'ended', 'finished', 'gone', 'unknown', 'offline', ...Array.from({ length: 1000 }, (_, i) => 'boat-' + i)];
  const agents = sessions.filter((id) => id !== 'unknown').map((id) => ({
    id, session: id, host: 'codex', live: id !== 'offline',
    state: id === 'ended' ? 'ended' : id === 'local' || id === 'offline' ? 'waiting' : id === 'linked' || id === 'finished' ? 'idle' : 'working',
    ...(id.startsWith('boat-') ? { moved: { to: 'boat', state: 'there' } } : {}),
  }));
  const rows = [...sessions, 'second'].map((id) => row(id, {
    machine: id === 'linked' ? 'mini' : 'studio',
    addressee: { host: 'codex', session: id === 'second' ? 'local' : id },
    answered_not_sent: id === 'local' || id === 'second',
    session_ended: id === 'gone',
  }));
  const managed = rows.map(({ thread_id }) => ({ ...coordinator.managed[0]!, thread_id, done_at: thread_id === 'finished' ? at(6) : undefined }));
  const lines = coordinatorLinesOf({ managed, says_now: undefined }, {
    sections: [{ id: 'quiet', threads: rows }] as InboxListSection[], machines, labels: {},
    groups: [{ machine: 'studio', agents: agents.filter((a) => a.id !== 'linked') }, { machine: 'mini', agents: agents.filter((a) => a.id === 'linked') }] as unknown as InboxAgentsGroup[],
  }, NOW);
  expect(machinePlaces(lines.filter((l) => l.id.startsWith('boat-')))).toHaveLength(1);
  const places = machinePlaces(lines);
  expect(places.map((p) => [p.name, p.agents.size, p.needs.size])).toEqual([
    ['This computer', 1, 1], ['Mac mini', 1, 0], ['boat', 1000, 0],
  ]);
  expect([...places[0]!.threads]).toEqual(['local', 'second']);
});

test('a linked computer can go offline without taking its cloud workers offline', () => {
  const machines = machinesModel([{ id: 'studio', self: true }, { id: 'mini', name: 'Mac mini', state: 'offline' }] as never);
  const agents = ['desk', 'cloud'].map((session) => ({
    id: session, session, host: 'codex', live: true, state: 'working',
    ...(session === 'cloud' ? { moved: { to: 'boat', state: 'there' } } : {}),
  }));
  const threads = agents.map(({ session }) => row(session, { machine: 'mini', addressee: { host: 'codex', session } }));
  const managed = threads.map(({ thread_id }) => ({ ...coordinator.managed[0]!, thread_id }));
  const lines = coordinatorLinesOf({ managed, says_now: undefined }, {
    sections: [{ id: 'quiet', threads }] as InboxListSection[], machines, labels: {},
    groups: [{ machine: 'mini', agents }] as unknown as InboxAgentsGroup[],
  }, NOW);
  expect(machinePlaces(lines).map((p) => [p.name, p.offline])).toEqual([['Mac mini', true], ['boat', false]]);
});

test('an agent on a computer whose name is not known counts under Another computer, never this one', () => {
  const machines = machinesModel([{ id: 'studio', name: 'Studio', self: true }, { id: 'mini', name: 'Mac mini', self: false, state: 'online' }] as never);
  const agent = { id: 'ses_1', session: 'ses_1', host: 'codex', project: null, state: 'working', waiting: 0, live: true, started_at: null, last_seen_at: null };
  const away = row('msg_a', { author: { kind: 'agent', host: 'codex', session: 'ses_1', name: 'Codex', machine: 'gone' }, addressee: null, machine: 'studio' });
  const lines = coordinatorLinesOf(coordinator, { sections: [{ id: 'quiet', threads: [away] }] as unknown as InboxListSection[], groups: [{ machine: 'studio', agents: [agent] }] as unknown as InboxAgentsGroup[], machines, labels: {} }, NOW);
  expect(machinePlaces(lines).map((p) => p.name)).toEqual(['Another computer']);
});

test('merged PRs leave work that needs the person in Needs you and unfinished work outside Done', () => {
  const items = [1, 2].map(n => ({ key: `gh:o/r#${n}`, state: 'merged', added_at: at(1), read_at: at(12) }));
  const c: InboxCoordinator = { ...coordinator, says_now: true, managed: [{ ...coordinator.managed[0]!, done_at: undefined }] };
  const groups = [{ agents: [], total: 0, ended_today: 0 }];
  const group = (done: number, over = {}) => {
    const worker = row('msg_a', { pulls: { count: 2, headline: items[1], items }, steps_progress: { done, total: 8, doing: null, at: at(20) }, ...over });
    const lines = coordinatorLinesOf(c, { sections: [{ id: 'quiet', threads: [worker] }] as InboxListSection[], groups, machines: machinesModel(undefined), labels: {} }, NOW);
    return panelGroups(lines)[0]!.group;
  };
  expect(group(4, { questions: { open: 3, actions: 3 }, steps_waiting: true })).toBe('needs_you');
  expect(group(8, { questions: { open: 3, actions: 3 } })).toBe('needs_you');
  expect(group(8, { questions: { open: 1, prompt: 'Which region?' } })).toBe('needs_you');
  expect(group(4, { steps_waiting: true })).toBe('needs_you');
  expect(group(6)).toBe('working');
  // Its session ended with a step open: it waits.
  expect(group(6, { session_ended: true })).toBe('working');
  expect(group(8)).toBe('done');
});

test('Stuck holds the threads its Inbox says are stuck and no others, on a linked computer too', () => {
  const held = ['local', 'linked', 'ended', 'quiet', 'asks'];
  const c: InboxCoordinator = {
    ...coordinator, stopped_threads: ['ended'], failed_threads: ['local', 'quiet'], stuck_threads: { local: 'Failed', linked: null, quiet: 'Failed', asks: 'Failed' },
    managed: held.map((id) => ({ ...coordinator.managed[0]!, thread_id: id, done_at: undefined, ...(id === 'quiet' ? { quiet_at: at(9) } : {}) })),
  };
  const machines = machinesModel([{ id: 'studio', name: 'Studio', self: true }, { id: 'mini', name: 'Mac mini', self: false, state: 'online' }] as never);
  const rows = held.map((id) => row(id, { machine: id === 'linked' ? 'mini' : 'studio', session_ended: id === 'ended', ...(id === 'asks' ? { questions: { open: 1, prompt: 'Which?' } } : {}) }));
  const groups = (of: InboxCoordinator) => panelGroups(coordinatorLinesOf(of, { sections: [{ id: 'quiet', threads: rows }] as unknown as InboxListSection[], groups: null, machines, labels: {} }, NOW)).map(({ group, lines }) => [group, ...lines.map((l) => l.id).sort()]);
  expect(groups(c)).toEqual([['needs_you', 'asks'], ['stuck', 'linked', 'local'], ['working', 'ended'], ['quiet', 'quiet']]);
  // Started again, in the list before the record is read again.
  expect(coordinatorLinesOf(c, { sections: [{ id: 'quiet', threads: [row('local', { run: 'working' })] }] as unknown as InboxListSection[], groups: null, machines, labels: {} }, NOW)[0]!.place).toMatchObject({ group: 'working', mark: 'working' });
  // A linked computer's Inbox from before `stuck_threads`: only what failed.
  expect(groups({ ...c, stuck_threads: undefined })).toEqual([['needs_you', 'asks'], ['stuck', 'local'], ['working', 'ended', 'linked'], ['quiet', 'quiet']]);
});

test('a worker whose session is missing or ended after its last word is idle, never stuck by that alone', () => {
  const current = { ...coordinator, managed: [{ ...coordinator.managed[0]!, done_at: null }] };
  const place = (session_ended: boolean, agents: InboxAgentsGroup['agents'] = []) => {
    const sections = [{ id: 'quiet', threads: [row('msg_a', { session_ended })] }] as InboxListSection[];
    const groups = [{ agents, total: agents.length, ended_today: agents.length }];
    return coordinatorLinesOf(current, { sections, groups, machines: machinesModel(undefined), labels: {} }, NOW)[0]!.place;
  };
  expect(place(false)).toMatchObject({ group: 'working', mark: 'idle' });
  expect(place(true)).toMatchObject({ group: 'working', mark: 'idle' });
  const ended = { id: 'ses_1', session: 'ses_1', host: 'codex', project: null, state: 'ended', waiting: 0, live: false, started_at: null, last_seen_at: null } as const;
  expect(place(false, [ended])).toMatchObject({ group: 'working', mark: 'idle' });
});
