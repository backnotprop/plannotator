/**
 * The Agents section's groups, names, threads and hover facts (agents/model.ts), from the list's `agents`, its rows
 * and the linked machines.
 *
 * What this catches: an agent filed under the wrong machine (or a linked machine's caption lost when it has no agent,
 * which takes its filter away), an ended agent listed again ("N ended today" was dropped), an agent opening another
 * machine's thread with the same session, a row named by its session id instead of words, and a hover card that
 * invents a fact the window does not have. The list's agent filter (a click on an agent): a thread of the agent's
 * left out (only its newest kept), another agent's or another machine's thread let in, a continued conversation
 * split, or a branch that is a row of its own swallowed.
 */
import { expect, test } from 'bun:test';
import type { InboxAgent, InboxAgentsGroup, InboxListRow } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { machinesModel } from '../machines';
import { agentCardFacts, agentListFilter, agentRowName, agentsGroups, agentThread, filterAgentRows, sortAgentEntries } from './model';
import { holdAgentOrder } from './heldOrder';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorListIds } from '../coordinator/coordinatorStore';
import { liveAgents, olderAgentMachines } from '../data/olderLinkedAgents';
import { sidebarAgents, workerSessions } from './sidebarAgents';

const SELF = 'ibx_01K0000000000000000000000S';
const MAC = 'ibx_01K0000000000000000000000M';
const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: id === SELF, state: 'online', since: '2026-11-09T08:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0, ...over }) as MachineView;

const agent = (id: string, over: Partial<InboxAgent> = {}): InboxAgent => ({
  id,
  session: id,
  host: 'claude-code',
  project: { id: 'prj_bill', name: 'billing-svc' },
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-11-09T09:14:00.000Z',
  last_seen_at: '2026-11-09T09:46:00.000Z',
  ...over,
});
const group = (agents: InboxAgent[], machine?: string): InboxAgentsGroup => ({ ...(machine ? { machine } : {}), agents, total: agents.length, ended_today: 0 });
const row = (id: string, session: string, over: Partial<InboxListRow> = {}): InboxListRow =>
  ({
    thread_id: id,
    subject: `Subject ${id}`,
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session, name: null },
    last_at: '2026-11-09T09:00:00.000Z',
    waiting_on_person: false,
    ...over,
  }) as InboxListRow;

test('no machine linked: one flat group of this Inbox\'s agents, an ended one left out', () => {
  const groups = agentsGroups([group([agent('ses_a'), agent('ses_b', { state: 'ended', live: false })])], machinesModel(null), []);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.machine).toBeNull();
  expect(groups[0]!.agents.map((e) => e.agent.id)).toEqual(['ses_a']);
});

test('linked: one group per machine in the machines\' order, each with its own agents; a machine with none keeps its caption', () => {
  const machines = machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook'), view('ibx_01K0000000000000000000000N', 'Mini')]);
  const groups = agentsGroups([group([agent('ses_s')], SELF), group([agent('ses_m'), agent('ses_w', { state: 'waiting', waiting: 2, live: false })], MAC)], machines, []);
  expect(groups.map((g) => g.machine?.name)).toEqual(['Studio', 'MacBook', 'Mini']);
  expect(groups.map((g) => g.agents.map((e) => e.agent.id))).toEqual([['ses_s'], ['ses_m', 'ses_w'], []]);
  // A waiting agent whose session ended still waits on the person: listed.
  expect(groups[1]!.agents[1]!.agent.state).toBe('waiting');
});

test('when agent status is on, waiting marks sort first, then working marks, while other agents keep their order', () => {
  const entries = [
    { agent: agent('idle-1'), machine: null, name: 'Idle 1', thread: null },
    { agent: agent('working-1', { status_mark: { state: 'working' } }), machine: null, name: 'Working 1', thread: null },
    { agent: agent('waiting-1', { status_mark: { state: 'blocked', where: 'inbox' } }), machine: null, name: 'Waiting 1', thread: null },
    { agent: agent('idle-2'), machine: null, name: 'Idle 2', thread: null },
    { agent: agent('waiting-2', { status_mark: { state: 'blocked', kind: 'question', where: 'terminal' } }), machine: null, name: 'Waiting 2', thread: null },
  ];
  expect(sortAgentEntries(entries, true).map((entry) => entry.agent.id)).toEqual(['waiting-1', 'waiting-2', 'working-1', 'idle-1', 'idle-2']);
  expect(sortAgentEntries(entries, false).map((entry) => entry.agent.id)).toEqual(['idle-1', 'working-1', 'waiting-1', 'idle-2', 'waiting-2']);
});

test('a held list keeps its drawn order: a new agent joins at the end, a gone one leaves, each row carries its new state', () => {
  const entry = (id: string, over: Partial<InboxAgent> = {}) => ({ agent: agent(id, over), machine: null, name: id, thread: null });
  const drawn = [{ machine: null, agents: [entry('a'), entry('b'), entry('c')] }];
  const next = [{ machine: null, agents: [entry('c', { status_mark: { state: 'blocked', where: 'inbox' } }), entry('d'), entry('a')] }];
  const held = holdAgentOrder(drawn, next);
  expect(held[0]!.agents.map((e) => e.agent.id)).toEqual(['a', 'c', 'd']);
  expect(held[0]!.agents[1]!.agent.status_mark?.state).toBe('blocked');
  expect(holdAgentOrder(null, next)[0]!.agents.map((e) => e.agent.id)).toEqual(['c', 'd', 'a']);
});

test("an agent opens its launch's thread, else its own thread on its machine, one waiting on the person first", () => {
  const rows = [
    row('t_old', 'ses_a', { last_at: '2026-11-09T08:00:00.000Z', waiting_on_person: true }),
    row('t_new', 'ses_a', { last_at: '2026-11-09T09:30:00.000Z' }),
    // The same session id on another machine is another agent.
    row('t_mac', 'ses_a', { machine: MAC, last_at: '2026-11-09T10:00:00.000Z', waiting_on_person: true }),
  ];
  expect(agentThread(agent('ses_a'), SELF, SELF, rows)!.id).toBe('t_old');
  expect(agentThread(agent('ses_a'), MAC, SELF, rows)!.id).toBe('t_mac');
  expect(agentThread(agent('ses_z'), SELF, SELF, rows)).toBeNull();
  const launched = agent('lch_1', { session: 'launch:lch_1', launch: { id: 'lch_1', thread_id: 't_launch' } });
  expect(agentThread(launched, SELF, SELF, [row('t_launch', 'nobody', { subject: 'Invoice retries' })])).toEqual({ id: 't_launch', subject: 'Invoice retries' });
  // A thread the person addressed to the session counts as its own.
  expect(agentThread(agent('ses_to'), null, null, [row('t_to', 'x', { author: { kind: 'person' }, addressee: { host: 'pi', session: 'ses_to' } } as Partial<InboxListRow>)])!.id).toBe('t_to');
});

test("an agent's name, one rung at a time: its own name, its host's title, the thread it got first, its project, its host; never its session", () => {
  const first = { id: 't_first', name: 'Invoice retries' };
  expect(agentRowName(agent('ses_a', { label: 'Fix login redirect', title: 'Login redirect loop', first_thread: first }))).toBe('Fix login redirect');
  expect(agentRowName(agent('ses_a', { title: 'Login redirect loop', first_thread: first }))).toBe('Login redirect loop');
  expect(agentRowName(agent('ses_a', { first_thread: first }))).toBe('Invoice retries');
  expect(agentRowName(agent('ses_a'))).toBe('billing-svc');
  expect(agentRowName(agent('ses_a', { project: null, host: 'pi' }))).toBe('Pi');
  expect(agentRowName(agent('ses_a', { project: null, host: null }))).toBe('An agent');
});

test("inside a thread an agent is named by its own name, else its agent's name: never the thread it got first, nor its project", () => {
  const first = { id: 't_first', name: 'Retry policy for the nightly ledger sync' };
  expect(agentRowName(agent('ses_a', { label: 'Fix login redirect', title: 'Login redirect loop', first_thread: first }), 'thread')).toBe('Fix login redirect');
  expect(agentRowName(agent('ses_a', { title: 'Login redirect loop', first_thread: first }), 'thread')).toBe('Login redirect loop');
  expect(agentRowName(agent('ses_a', { host: 'pi', first_thread: first }), 'thread')).toBe('Pi');
  expect(agentRowName(agent('ses_a', { host: 'pi', first_thread: first }), 'list')).toBe('Retry policy for the nightly ledger sync');
  expect(agentRowName(agent('ses_a', { host: null }), 'thread')).toBe('An agent');
});

test("an unnamed agent's row keeps its first thread's name while another thread waits on the person or gets newer activity", () => {
  const rows = [
    row('t_first', 'ses_a', { subject: 'Invoice retries', last_at: '2026-11-09T08:00:00.000Z' }),
    row('t_waits', 'ses_a', { subject: 'Semantic diffs', last_at: '2026-11-09T09:00:00.000Z', waiting_on_person: true }),
    row('t_newest', 'ses_a', { subject: 'Release notes', last_at: '2026-11-09T10:00:00.000Z' }),
  ];
  const listed = [group([agent('ses_a', { state: 'waiting', waiting: 1, first_thread: { id: 't_first', name: 'Invoice retries' } })])];
  const entry = agentsGroups(listed, machinesModel(null), rows)[0]!.agents[0]!;
  expect(entry.name).toBe('Invoice retries');
  // The row still opens the thread that waits.
  expect(entry.thread?.id).toBe('t_waits');
});

test("the hover card says a session's Inbox is off", () => {
  const now = new Date('2026-11-09T12:00:00.000Z');
  const facts = (extra: Record<string, unknown>) => agentCardFacts({ agent: agent('ses_f', { started_at: null, last_seen_at: null, ...extra }), machine: null, name: 'Claude Code', thread: null }, null, now);
  expect(facts({ state: 'idle', inbox_off: true }).state).toBe('Idle · Inbox off');
});

test('the hover card says where and when from what the window has, and leaves out what it does not', () => {
  const now = new Date('2026-11-09T12:00:00.000Z');
  const launched = agent('lch_1', { launch: { id: 'lch_1', thread_id: 't1' }, state: 'waiting', waiting: 1 });
  const facts = agentCardFacts({ agent: launched, machine: MAC, name: 'Invoice retries', thread: { id: 't1', subject: 'Invoice retries' } }, view(MAC, 'MacBook'), now);
  expect(facts.title).toBe('Invoice retries');
  expect([facts.kind, facts.where]).toEqual(['Claude Code', 'billing-svc · MacBook']);
  expect(facts.state).toBe('Waiting on you');
  expect(facts.rows.map(([k]) => k)).toEqual(['Started', 'Last heard']);
  expect(facts.rows[0]![1]).toStartWith('From the Inbox, ');
  // Never heard start nor seen, no project, no machine: only what is known.
  const bare = agentCardFacts({ agent: agent('ses_b', { started_at: null, last_seen_at: null, project: null, state: 'working' }), machine: null, name: 'Claude Code', thread: { id: 't2', subject: 'Docs pass' } }, null, now);
  expect([bare.kind, bare.where, bare.runs]).toEqual([null, null, null]);
  expect(bare.state).toBe('Working');
  expect(bare.rows).toEqual([['Thread', 'Docs pass']]);
  const sized = agentCardFacts({ agent: agent('ses_e', { model: 'claude-opus-5-5', effort: 'high', context: 63 }), machine: null, name: 'Claude Code', thread: null }, null, now);
  expect([sized.kind, sized.rows.at(-1)]).toEqual(['Opus 5.5 · high', ['Context', '63% used']]);
  expect(agentCardFacts({ agent: agent('ses_e', { model: 'claude-sonnet-4-5-20250929' }), machine: null, name: 'x', thread: null }, null, now).kind).toBe('Claude Code · Sonnet 4.5');
  expect(agentCardFacts({ agent: agent('ses_e', { model: 'us.anthropic.claude-opus-4-1-v1:0', effort: 'max' }), machine: null, name: 'x', thread: null }, null, now).kind).toBe('Claude Code · us.anthropic.claude-opus-4-1-v1:0 · max');
  expect(agentCardFacts({ agent: agent('ses_e', { model: 'claude-opus-5-5', effort: 'high', live: false, state: 'ended' }), machine: null, name: 'x', thread: null }, null, now).kind).toBe('Claude Code');
  const full = agentCardFacts({ agent: agent('ses_c', { context: 63 }), machine: null, name: 'Claude Code', thread: null }, null, now);
  expect(full.rows.at(-1)).toEqual(['Context', '63% used']);
  const gone = agentCardFacts({ agent: agent('ses_d', { context: 63, live: false, state: 'ended' }), machine: null, name: 'Claude Code', thread: null }, null, now);
  expect(gone.rows.some(([k]) => k === 'Context')).toBe(false);
  // An asleep machine says so, in place of the agent's state.
  expect(agentCardFacts({ agent: agent('ses_c'), machine: MAC, name: 'x', thread: null }, view(MAC, 'MacBook', { state: 'offline' }), now).state).toStartWith('MacBook asleep since ');
  // A T3 Code thread, once T3 said what it runs: the agent and model inside, in words.
  const t3 = agent('lch_t3', { host: 't3', launch: { id: 'lch_t3', thread_id: 't3', inner: { provider: 'claudeAgent', model: 'opus', agent: 'Claude Code' } } });
  expect(agentCardFacts({ agent: t3, machine: MAC, name: 'Checkout page', thread: null }, view(MAC, 'MacBook'), now)).toMatchObject({ kind: 'T3 Code · Claude Code · opus', where: 'billing-svc · MacBook', runs: null });
  // Before it connects, its row's host is still the person's agent: never "Claude Code (Claude Code · opus)".
  const early = agent('lch_t3b', { host: 'claude-code', launch: { id: 'lch_t3b', thread_id: 't3b', t3: true, inner: { provider: 'claudeAgent', model: 'opus', agent: 'Claude Code' } } });
  expect(agentCardFacts({ agent: early, machine: MAC, name: 'Checkout page', thread: null }, view(MAC, 'MacBook'), now)).toMatchObject({ kind: 'T3 Code · Claude Code · opus', where: 'billing-svc · MacBook', runs: null });
  // One the person started in T3, as T3 says it now; a Codex T3 runs reads the same way.
  expect(agentCardFacts({ agent: agent('t3-own', { host: 't3', in_t3: { agent: 'claude-code', name: 'Claude Code' }, model: 'claude-opus-5-5', effort: 'high' }), machine: MAC, name: 'x', thread: null }, view(MAC, 'MacBook'), now)).toMatchObject({ kind: 'T3 Code · Claude Code · Opus 5.5 · high', runs: null });
  expect(agentCardFacts({ agent: agent('cx', { host: 'codex', in_t3: { agent: 'codex', name: 'Codex' }, runs_in: { in: 'terminal' } }), machine: null, name: 'x', thread: null }, null, now)).toMatchObject({ kind: 'T3 Code · Codex', runs: null });
  // An Orca chat the Inbox started on the person's model: Orca is where it runs, never "Claude Code (Claude Code · opus)".
  const orca = agent('lch_orca', { host: 'claude-code', launch: { id: 'lch_orca', thread_id: 'orca', orca: true, inner: { provider: 'claude', model: 'opus', agent: 'Claude Code' } } });
  expect(agentCardFacts({ agent: orca, machine: MAC, name: 'Checkout page', thread: null }, view(MAC, 'MacBook'), now)).toMatchObject({ kind: 'Orca · Claude Code · opus', where: 'billing-svc · MacBook', runs: null });
});

test('a sidebar cookie from before Agents keeps its choice: Machines closed is Agents closed', async () => {
  const { parseClosedSections } = await import('../sidebarSections');
  expect([...parseClosedSections('pinned,machines')].sort()).toEqual(['agents', 'pinned']);
  expect([...parseClosedSections('agents,projects')].sort()).toEqual(['agents', 'projects']);
});

// One conversation under two session ids (`InboxAgent.continues`): one row, opening the conversation's thread.
test('an agent finds its thread under the session id its conversation had before', () => {
  const rows = [row('msg_old', 'ses_old', { subject: 'better-pierre' })];
  const [flat] = agentsGroups([group([agent('ses_new', { continues: ['ses_old'] })])], machinesModel(null), rows);
  expect(flat!.agents.map((e) => [e.agent.id, e.thread?.id])).toEqual([['ses_new', 'msg_old']]);
});

test('an old session id that still polls is not a second row when both open the same thread', () => {
  const rows = [row('msg_t', 'ses_old', { subject: 'better-pierre', participants: [{ session: 'ses_old' }, { session: 'ses_new' }] as InboxListRow['participants'] })];
  const agents = [agent('ses_old'), agent('ses_new', { continues: ['ses_old'] })];
  const [flat] = agentsGroups([group(agents)], machinesModel(null), rows);
  expect(flat!.agents.map((e) => [e.agent.id, e.thread?.id])).toEqual([['ses_new', 'msg_t']]);
  // The same for a launched one: its launch's row gives way to the session that continues it.
  const launched = [agent('lch_1', { session: 'ses_old', launch: { id: 'lch_1', thread_id: 'msg_t' } }), agent('ses_new', { continues: ['ses_old'] })];
  expect(agentsGroups([group(launched)], machinesModel(null), rows)[0]!.agents.map((e) => e.agent.id)).toEqual(['ses_new']);
});

test('two rows stay two: a branch that works in its own thread, and two agents that share a thread', () => {
  const branch = [row('msg_a', 'ses_old'), row('msg_b', 'ses_new')];
  const forked = agentsGroups([group([agent('ses_old'), agent('ses_new', { continues: ['ses_old'] })])], machinesModel(null), branch);
  // The branch keeps to its own thread: the old session's is not its own while that session is listed.
  expect(forked[0]!.agents.map((e) => [e.agent.id, e.thread?.id])).toEqual([['ses_old', 'msg_a'], ['ses_new', 'msg_b']]);
  const shared = [row('msg_t', 'ses_one', { participants: [{ session: 'ses_one' }, { session: 'ses_two' }] as InboxListRow['participants'] })];
  const two = agentsGroups([group([agent('ses_one'), agent('ses_two')])], machinesModel(null), shared);
  expect(two[0]!.agents.map((e) => [e.agent.id, e.thread?.id])).toEqual([['ses_one', 'msg_t'], ['ses_two', 'msg_t']]);
});

const ids = (sections: ReturnType<typeof filterAgentRows>) => sections.flatMap((section) => section.threads.map((r) => r.thread_id));
const listOf = (rows: InboxListRow[]) => [{ id: 'waiting', threads: rows.slice(0, 1) }, { id: 'quiet', threads: rows.slice(1) }] as unknown as Parameters<typeof filterAgentRows>[0];

test("an agent's filter lists every thread of its, not only the one its row would open, on its machine only", () => {
  const machines = machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook')]);
  const rows = [
    row('t_wrote', 'ses_a', { waiting_on_person: true }),
    row('t_newest', 'ses_a', { last_at: '2026-11-09T11:00:00.000Z' }),
    // Addressed to it by the person, and one it took part in.
    row('t_to', 'x', { author: { kind: 'person' }, addressee: { host: 'claude-code', session: 'ses_a' } } as Partial<InboxListRow>),
    row('t_with', 'ses_b', { participants: [{ session: 'ses_b' }, { session: 'ses_a' }] as InboxListRow['participants'] }),
    row('t_b', 'ses_b'),
    // The same session id on another machine is another agent.
    row('t_mac', 'ses_a', { machine: MAC }),
  ];
  const filter = agentListFilter('ses_a', [group([agent('ses_a', { first_thread: { id: 't_wrote', name: 'Subject t_wrote' } }), agent('ses_b')], SELF), group([], MAC)], machines, rows);
  expect(filter.machine).toBe(SELF);
  expect(ids(filterAgentRows(listOf(rows), filter, SELF))).toEqual(['t_wrote', 't_newest', 't_to', 't_with']);
  // Its name is its row's name.
  expect(filter.name).toBe('Subject t_wrote');
  // The sections stay, an emptied one included, as a machine's filter leaves them.
  const none = filterAgentRows(listOf([row('t_b', 'ses_b')]), filter, SELF);
  expect(none.map((section) => [section.id, section.threads.length])).toEqual([['waiting', 0], ['quiet', 0]]);
  // No filter: the list as it is, untouched.
  const all = listOf(rows);
  expect(filterAgentRows(all, null, SELF) === all).toBe(true);
});

test("an agent's filter follows its row: a continued conversation is one agent, a branch that is its own row keeps its threads", () => {
  const flat = machinesModel(null);
  // The new session continues the old, which still polls, and both are in one thread: one row, so one filter.
  const one = [row('t_shared', 'ses_old', { participants: [{ session: 'ses_old' }, { session: 'ses_new' }] as InboxListRow['participants'] }), row('t_before', 'ses_old'), row('t_after', 'ses_new')];
  const merged = agentListFilter('ses_new', [group([agent('ses_old'), agent('ses_new', { continues: ['ses_old'] })])], flat, one);
  expect(ids(filterAgentRows(listOf(one), merged, null))).toEqual(['t_shared', 't_before', 't_after']);
  // The old session gone (no longer polls): its threads are still the conversation's.
  const gone = agentListFilter('ses_new', [group([agent('ses_new', { continues: ['ses_old'] })])], flat, one);
  expect(ids(filterAgentRows(listOf(one), gone, null))).toEqual(['t_shared', 't_before', 't_after']);
  // A branch in its own thread is a row of its own: each filter keeps to its own.
  const branch = [row('msg_a', 'ses_old'), row('msg_b', 'ses_new')];
  const groups = [group([agent('ses_old'), agent('ses_new', { continues: ['ses_old'] })])];
  expect(ids(filterAgentRows(listOf(branch), agentListFilter('ses_new', groups, flat, branch), null))).toEqual(['msg_b']);
  expect(ids(filterAgentRows(listOf(branch), agentListFilter('ses_old', groups, flat, branch), null))).toEqual(['msg_a']);
});

test("a launched agent's filter has its launch's thread before it writes; an agent the list no longer names is matched by its session", () => {
  const flat = machinesModel(null);
  const rows = [row('t_launch', 'nobody', { subject: 'Invoice retries' }), row('t_other', 'ses_x')];
  const launched = agentListFilter('lch_1', [group([agent('lch_1', { session: 'launch:lch_1', launch: { id: 'lch_1', thread_id: 't_launch' }, first_thread: { id: 't_launch', name: 'Invoice retries' } })])], flat, rows);
  expect([launched.name, ids(filterAgentRows(listOf(rows), launched, null))]).toEqual(['Invoice retries', ['t_launch']]);
  // A link from before: the agent ended and is not listed.
  const ended = agentListFilter('ses_x', [group([])], flat, rows);
  expect(ids(filterAgentRows(listOf(rows), ended, null))).toEqual(['t_other']);
});

// The owner's truth rules (2026-11-18), with "Agent status" off as with it on (the card reads no setting): a resting
// agent of a host that reports turns still says "Idle" in words (no idle mark is ever drawn), and one whose host
// reports nothing says so, never "Idle".
test('the hover card: "Idle" in words for a host that reports turns; "Doesn\'t say when it\'s working" for one that does not', () => {
  const now = new Date('2026-11-18T12:00:00.000Z');
  const resting = agentCardFacts({ agent: agent('ses_cc', { state: 'idle' }), machine: null, name: 'Claude Code', thread: null }, null, now);
  const quiet = agentCardFacts({ agent: agent('ses_codex', { state: 'idle', host: 'codex', turns_unknown: true }), machine: null, name: 'Codex', thread: null }, null, now);
  expect([resting.state, quiet.state]).toEqual(['Idle', "Doesn't say when it's working"]);
});

test('only coordinator work leaves Agents, including launches, addressed agents and participants, on either computer', () => {
  const live = [
    { thread_id: 'chat', chat_agent: { session: 'owner' }, managed: [{ thread_id: 'local' }, { thread_id: 'released', released_at: 'today' }] },
    { thread_id: 'other-chat', machine: MAC, switched: { at: 'today', message_id: 'change' }, managed: [{ thread_id: 'far', done_at: 'today' }] },
  ] as InboxCoordinator[];
  const rows = [
    row('local', 'worker', { participants: [{ session: 'helper', host: 'pi' }, { session: 'shared', host: 'pi' }] }),
    row('released', 'shared'),
    row('personal', 'my-agent', { machine: MAC }),
    row('far', 'old-id', { machine: MAC, addressee: { session: 'far-worker', host: 'pi' }, participants: [{ session: 'my-agent', host: 'pi' }] }),
    row('hand-off', 'someone', { addressee: { session: 'remote', machine: MAC, host: 'pi' } }),
  ];
  const launched = (session: string, thread_id: string) => agent(session, { launch: { id: session, thread_id } });
  const groups = [
    group([agent('owner'), agent('worker'), agent('helper'), agent('shared'), launched('starting', 'local'), agent('loose')]),
    group([agent('owner'), agent('worker'), agent('far-worker'), agent('resumed', { continues: ['old-id'] }), launched('my-agent', 'far'), launched('remote', 'far'), launched('former', 'other-chat')], MAC),
  ];
  for (const order of [rows, [...rows].reverse()]) {
    const index = workerSessions(order, coordinatorListIds(live), SELF);
    const shown = sidebarAgents(groups, live, index, SELF)!;
    expect(shown.map((g) => g.agents.map((a) => a.id))).toEqual([['shared', 'loose'], ['owner', 'worker', 'my-agent', 'remote', 'former']]);
  }
  // The original groups still name the hidden agent for a filter opened before adoption.
  const filter = agentListFilter('resumed', groups, machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook')]), rows);
  expect(filter.sessions).toContain('old-id');
  expect(sidebarAgents(groups, [], workerSessions(rows, new Set(), SELF), SELF)).toBe(groups);
});

test('a still-listed earlier session keeps its own work, and an ordinary launch keeps its agent', () => {
  const live = [{ thread_id: 'chat', managed: [{ thread_id: 'task' }] }] as InboxCoordinator[];
  const groups = [group([agent('old'), agent('branch', { continues: ['old'] }), agent('mine', { launch: { id: 'a', thread_id: 'ordinary' } })])];
  const rows = [row('task', 'old', { addressee: { session: 'mine', host: 'pi' } })];
  const index = workerSessions(rows, coordinatorListIds(live), null);
  expect(sidebarAgents(groups, live, index, null)![0]!.agents.map((a) => a.id)).toEqual(['branch', 'mine']);
});

test('a thousand workers leave only the shared agent without rescanning threads for each agent', () => {
  const agents = Array.from({ length: 1000 }, (_, i) => agent(`worker-${i}`));
  const managed = agents.map((a) => ({ thread_id: `task-${a.id}` }));
  const live = [{ thread_id: 'chat', managed }] as InboxCoordinator[];
  let reads = 0;
  const rows = agents.map((a, i) => ({
    ...row(managed[i]!.thread_id, a.session),
    get thread_id() { reads++; return managed[i]!.thread_id; },
  }));
  rows.push(row('personal', agents[0]!.session));
  const index = workerSessions(rows, coordinatorListIds(live), null);
  const shown = sidebarAgents([group(agents)], live, index, null);
  expect(shown![0]!.agents.map((a) => a.id)).toEqual(['worker-0']);
  // Bound the work, independent of clock speed. A scan per agent reads ~1,000,000 ids.
  expect(reads).toBeLessThan(5 * rows.length);
});

test('an older linked list filled with workers recovers ordinary live sessions once, on the right machine only', () => {
  const live = [{ thread_id: 'chat', machine: MAC, managed: Array.from({ length: 41 }, (_, i) => ({ thread_id: `t${i}` })) }] as InboxCoordinator[];
  const rows = live[0]!.managed.map(({ thread_id }, i) => row(thread_id, `w${i}`, { machine: MAC }));
  const index = workerSessions(rows, coordinatorListIds(live), SELF);
  const workers = rows.map((_, i) => agent(`w${i}`, { state: 'waiting', waiting: 1 }));
  const old = { ...group(workers.slice(0, 40), MAC), past_cap: [workers[40]!], total: 42 };
  const visible = sidebarAgents([old], live, index, SELF);
  expect(olderAgentMachines([old], visible, SELF)).toEqual([MAC]);
  expect(olderAgentMachines([old], visible, MAC)).toEqual([]);
  expect(olderAgentMachines([{ ...old, total: 41 }], visible, SELF)).toEqual([]);
  const sessions = liveAgents([{ project: { id: 'project', name: 'Personal', root: '/folder' }, sessions: ['w0', 'w40', 'mine'].map((session) => ({
    session, host: 'pi', busy: true, started_at: '2026-11-09T09:00:00Z', last_seen_at: '2026-11-09T09:10:00Z', last_thread: null, idle_since: null,
  })) }]);
  const shown = sidebarAgents([old], live, index, SELF, new Map([[MAC, sessions]]))!;
  expect(shown[0]!.agents.map((a) => [a.session, a.state])).toEqual([['mine', 'working']]);
  const launch = agent('launch-id', { session: 'w40', launch: { id: 'launch-id', thread_id: 't40' } });
  const filter = agentListFilter('launch-id', [{ ...old, past_cap: [launch] }], machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook')]), rows);
  expect(filter).toMatchObject({ machine: MAC, sessions: ['w40'], launches: ['t40'] });
});
