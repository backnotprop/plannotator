/**
 * The who panel's rules (whoItems.ts; approval "new-message-launcher-v3", agent menu round 5). The failures this
 * catches: running sessions grouped or capped again ("N more running"), listed in a project order instead of newest
 * first, another computer's sessions in the chosen computer's list, an agent that can't start there offered as a row to
 * pick (or said in words of our own), this computer's not-ready agents shown as grey rows, and a filter that hides
 * every start row.
 */
import { expect, test } from 'bun:test';
import type { InboxComposeSession } from '@plannotator/core/inbox-types';
import { composeGroups, type MachineLaunchProject } from './model';
import { HERE, toStartKey, type ToMachine } from './toMachines';
import { whoItems, whoOn, whoTwins } from './whoItems';

const LAPTOP = 'ibx_01ARZ3NDEKTSV4RRFFQ69G5FAW';
const CLAUDE = { agent: 'claude-code' as const, name: 'Claude Code' };
const CODEX = { agent: 'codex' as const, name: 'Codex' };
const OPENCODE = { agent: 'opencode' as const, name: 'OpenCode' };

let n = 0;
function session(host: string, label: string, at: string): InboxComposeSession {
  n += 1;
  return { host, session: `ses_${n}`, started_at: at, label, busy: false } as unknown as InboxComposeSession;
}
const project = (id: string, name: string, root: string) => ({ id, name, root, exists: true });
const groupsOf = (...entries: { id: string; name: string; root: string; sessions: InboxComposeSession[] }[]) =>
  composeGroups(entries.map((e) => ({ project: { id: e.id, name: e.name, root: e.root }, sessions: e.sessions })) as never, null);

const studio = (over: Partial<ToMachine> = {}): ToMachine => ({
  key: HERE,
  machine: null,
  name: 'Studio',
  self: true,
  asleep: false,
  since: null,
  home: '/Users/ada',
  groups: groupsOf(
    { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor', sessions: [session('claude-code', 'deploy-notes', '2026-12-01T09:00:00.000Z'), session('codex', '', '2026-12-01T07:00:00.000Z')] },
    { id: 'prj_fern', name: 'fern-api', root: '/Users/ada/fern-api', sessions: [session('claude-code', 'Rate limits', '2026-12-01T08:00:00.000Z')] },
  ),
  launch: { agents: [CLAUDE, CODEX, OPENCODE], projects: [project('prj_harbor', 'harbor', '/Users/ada/harbor')] },
  notice: null,
  ...over,
});
const laptop = (over: Partial<ToMachine> = {}): ToMachine => ({
  key: LAPTOP,
  machine: LAPTOP,
  name: 'Laptop',
  self: false,
  asleep: false,
  since: null,
  home: '/Users/ada',
  groups: groupsOf({ id: 'prj_ledger', name: 'ledger', root: '/Users/ada/ledger', sessions: [session('opencode', '', '2026-12-01T08:30:00.000Z')] }),
  launch: { agents: [CLAUDE, OPENCODE], projects: [{ ...project('prj_harbor_l', 'harbor', '/Users/ada/harbor'), machine: LAPTOP, machine_name: 'Laptop' } as MachineLaunchProject] },
  notice: null,
  notReady: [
    { agent: 'codex', name: 'Codex', code: 'signed_out' },
    { agent: 'pi', name: 'Pi', code: 'missing' },
  ],
  ...over,
});
const labels = (items: ReturnType<typeof whoItems>) => items.sessions.map((s) => `${s.row.target.host}:${s.row.target.label}`);

test('running sessions: one flat list across projects, newest first, no cap; the chosen computer only', () => {
  const many = Array.from({ length: 9 }, (_, i) => session('claude-code', `s${i}`, `2026-12-01T0${i}:00:00.000Z`));
  const items = whoItems({ machines: [studio({ groups: groupsOf({ id: 'p', name: 'p', root: '/p', sessions: many }) }), laptop()], chosen: HERE, query: '', current: null });
  expect(items.sessions).toHaveLength(9);
  expect(labels(items)[0]).toBe('claude-code:s8');
  const two = whoItems({ machines: [studio(), laptop()], chosen: HERE, query: '', current: null });
  expect(labels(two)).toEqual(['claude-code:deploy-notes', 'claude-code:Rate limits', 'codex:']);
  expect(two.none).toBe(false);
});

test("the session last sent to leads while it runs (To's rule), the rest newest first; typing keeps it first when it matches", () => {
  const m = studio();
  const codex = m.groups.flatMap((g) => g.sessions).find((s) => s.host === 'codex')!.session;
  expect(labels(whoItems({ machines: [m], chosen: HERE, query: '', current: null, last: codex }))).toEqual(['codex:', 'claude-code:deploy-notes', 'claude-code:Rate limits']);
  expect(labels(whoItems({ machines: [m], chosen: HERE, query: 'harbor', current: null, last: codex }))).toEqual(['codex:', 'claude-code:deploy-notes']);
  // Ended (not in the list): nothing moves.
  expect(labels(whoItems({ machines: [m], chosen: HERE, query: '', current: null, last: 'ses_gone' }))).toEqual(['claude-code:deploy-notes', 'claude-code:Rate limits', 'codex:']);
});

test('new sessions: one row per agent that starts there, in its default project; the caption names that project', () => {
  const items = whoItems({ machines: [studio(), laptop()], chosen: HERE, query: '', current: null });
  expect(items.project).toBe('harbor');
  expect(items.starts.map((s) => (s.type === 'start' ? s.start.agent : `x:${s.agent}`))).toEqual(['claude-code', 'codex', 'opencode']);
  expect(items.starts[0]!.key).toBe(toStartKey(null, 'claude-code', 'prj_harbor'));
});

test("another computer: its agents that can't start are said in core's words and never picked; this computer's are never shown", () => {
  const there = whoItems({ machines: [studio(), laptop()], chosen: LAPTOP, query: '', current: null });
  expect(labels(there)).toEqual(['opencode:']);
  const notReady = there.starts.filter((s) => s.type === 'notReady');
  expect(notReady.map((s) => s.type === 'notReady' && s.line)).toEqual(["Codex isn't signed in on Laptop", "Pi isn't installed on Laptop"]);
  expect(there.starts.filter((s) => s.type === 'start').map((s) => s.type === 'start' && s.start.agent)).toEqual(['claude-code', 'opencode']);
  const here = whoItems({ machines: [studio({ notReady: [{ agent: 'pi', name: 'Pi', code: 'missing' }] }), laptop()], chosen: HERE, query: '', current: null });
  expect(here.starts.some((s) => s.type === 'notReady')).toBe(false);
});

test('words: sessions across every computer that match; start rows keep the agents named, or all when none is', () => {
  const items = whoItems({ machines: [studio(), laptop()], chosen: HERE, query: 'opencode', current: null });
  expect(labels(items)).toEqual(['opencode:']);
  // Every computer that starts it, as To's filter searched every computer.
  expect(items.starts.map((s) => s.type === 'start' && `${s.machine.name} ${s.start.agent}`)).toEqual(['Studio opencode', 'Laptop opencode']);
  const ledger = whoItems({ machines: [studio(), laptop()], chosen: HERE, query: 'ledger', current: null });
  expect(ledger.starts).toHaveLength(3);
  expect(ledger.none).toBe(false);
});

test("words naming a project there, and no agent, offer new sessions in that project (To's filter always did)", () => {
  const two = studio({ launch: { agents: [CLAUDE, CODEX], projects: [project('prj_harbor', 'harbor', '/Users/ada/harbor'), project('prj_bill', 'billing-svc', '/Users/ada/code/billing-svc')] } });
  const billing = whoItems({ machines: [two], chosen: HERE, query: 'billing', current: null });
  expect(billing.project).toBe('billing-svc');
  expect(billing.starts.map((s) => s.type === 'start' && `${s.start.agent} ${s.start.project.id}`)).toEqual(['claude-code prj_bill', 'codex prj_bill']);
  // A word naming an agent keeps the default project.
  expect(whoItems({ machines: [two], chosen: HERE, query: 'codex', current: null }).project).toBe('harbor');
});

test('nothing running there: one column of start rows; a computer where nothing starts says why', () => {
  const quiet = whoItems({ machines: [studio({ groups: [] })], chosen: HERE, query: '', current: null });
  expect(quiet.none).toBe(true);
  expect(quiet.starts).toHaveLength(3);
  const off = whoItems({ machines: [studio(), laptop({ launch: null, notice: 'Starting agents is off on Laptop', notReady: undefined })], chosen: LAPTOP, query: '', current: null });
  expect(off.notice).toBe('Starting agents is off on Laptop');
  expect(off.starts).toEqual([]);
});

test("the current choice: a session by its id, a start row by its computer and agent wherever To's folder moved it", () => {
  const items = whoItems({ machines: [studio()], chosen: HERE, query: '', current: null });
  const claude = items.starts[0]!;
  expect(whoOn(claude.key, claude, toStartKey(null, 'claude-code', 'prj_elsewhere'))).toBe(true);
  expect(whoOn(items.starts[1]!.key, items.starts[1]!, toStartKey(null, 'claude-code', 'prj_harbor'))).toBe(false);
  const first = items.sessions[0]!;
  expect(whoOn(first.key, first, first.key)).toBe(true);
  expect(whoOn(first.key, first, null)).toBe(false);
});

test("with words typed, a start row in another project is never To's choice: picking it must move To there", () => {
  const two = studio({ launch: { agents: [CLAUDE, CODEX], projects: [project('prj_harbor', 'harbor', '/Users/ada/harbor'), project('prj_bill', 'billing-svc', '/Users/ada/code/billing-svc')] } });
  const typed = whoItems({ machines: [two], chosen: HERE, query: 'billing', current: { id: 'prj_harbor', root: '/Users/ada/harbor' } });
  const claude = typed.starts.find((s) => s.type === 'start' && s.start.agent === 'claude-code')!;
  expect(claude.type === 'start' && claude.start.project.id).toBe('prj_bill');
  // To is "New Claude Code session in harbor".
  const to = toStartKey(null, 'claude-code', 'prj_harbor');
  expect(whoOn(claude.key, claude, to, true)).toBe(false);
  // Its own project, typed: still To's choice.
  const harbor = whoItems({ machines: [two], chosen: HERE, query: 'claude', current: { id: 'prj_harbor', root: '/Users/ada/harbor' } }).starts[0]!;
  expect(whoOn(harbor.key, harbor, to, true)).toBe(true);
});

test("words name a computer: its own agents are offered, never the rail's computer's, and every group names its computer", () => {
  const items = whoItems({ machines: [studio(), laptop()], chosen: HERE, query: 'laptop', current: null });
  expect(labels(items)).toEqual(['opencode:']);
  expect(items.named).toBe(true);
  const offered = items.starts.map((s) => `${s.machine.name}:${s.type === 'start' ? s.start.agent : `x:${s.agent}`}`);
  expect(offered).toEqual(['Laptop:claude-code', 'Laptop:opencode', 'Laptop:x:codex', 'Laptop:x:pi']);
  expect(items.groups.map((g) => `${g.machine.name} ${g.project}`)).toEqual(['Laptop harbor']);
  // An agent's name finds it on every computer that can start it (or says why one can't), each in its own group.
  const codex = whoItems({ machines: [studio(), laptop()], chosen: LAPTOP, query: 'codex', current: null });
  expect(codex.groups.map((g) => `${g.machine.name}: ${g.starts.map((s) => (s.type === 'start' ? s.start.agent : `x:${s.agent}`)).join(' ')}`)).toEqual(['Studio: codex', 'Laptop: x:codex']);
  // One computer: nothing to name.
  expect(whoItems({ machines: [studio()], chosen: HERE, query: 'codex', current: null }).named).toBe(false);
  expect(whoItems({ machines: [studio(), laptop()], chosen: HERE, query: '', current: null }).named).toBe(false);
});

test('words naming several projects offer new sessions in each of them, as To\'s filter did', () => {
  const m = studio({ launch: { agents: [CLAUDE, CODEX], projects: [project('prj_harbor', 'harbor', '/Users/ada/harbor'), project('prj_fern', 'fern-api', '/Users/ada/fern-api'), project('prj_hweb', 'harbor-web', '/Users/ada/harbor-web')] } });
  const items = whoItems({ machines: [m], chosen: HERE, query: 'harbor', current: null });
  expect(items.groups.map((g) => g.project)).toEqual(['harbor', 'harbor-web']);
  expect(items.starts.map((s) => s.type === 'start' && `${s.start.agent} ${s.start.project.id}`)).toEqual(['claude-code prj_harbor', 'codex prj_harbor', 'claude-code prj_hweb', 'codex prj_hweb']);
  // An agent and a project together: that agent in that project.
  expect(whoItems({ machines: [m], chosen: HERE, query: 'codex fern', current: null }).starts.map((s) => s.type === 'start' && `${s.start.agent} ${s.start.project.id}`)).toEqual(['codex prj_fern']);
});

test('nothing running, nothing to start and nothing to say: not the one-column panel, so "Running sessions" says it is empty', () => {
  const bare = whoItems({ machines: [studio({ groups: [], launch: null })], chosen: HERE, query: '', current: null });
  expect(bare.none).toBe(false);
  expect(whoItems({ machines: [studio({ groups: [] })], chosen: HERE, query: '', current: null }).none).toBe(true);
});

test('words that match no new-session row still show the chosen computer\'s column, marked unmatched', () => {
  const typo = whoItems({ machines: [studio()], chosen: HERE, query: 'biling', current: null });
  expect(typo.starts.length).toBeGreaterThan(0);
  expect(typo.matched).toBe(false);
  expect(whoItems({ machines: [studio()], chosen: HERE, query: 'codex', current: null }).matched).toBe(true);
});

test('two running sessions that would read the same (agent, name, project) are told apart by their folder, else by their computer', () => {
  const same = (root: string, at: string) => ({ ...session('claude-code', 'deploy-notes', at), root });
  const m = studio({
    groups: groupsOf(
      { id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor', sessions: [same('/Users/ada/harbor-wt/login', '2026-12-01T09:00:00.000Z'), same('/Users/ada/harbor-wt/billing', '2026-12-01T08:00:00.000Z'), session('codex', '', '2026-12-01T07:00:00.000Z')] },
    ),
  });
  const items = whoItems({ machines: [m], chosen: HERE, query: '', current: null });
  const twins = whoTwins(items.sessions);
  expect(items.sessions.map((s) => twins.get(s.key) ?? null)).toEqual(['login', 'billing', null]);
  // The same last folder name: two of them.
  const deep = studio({ groups: groupsOf({ id: 'prj_harbor', name: 'harbor', root: '/a', sessions: [same('/Users/ada/one/harbor', '2026-12-01T09:00:00.000Z'), same('/Users/ada/two/harbor', '2026-12-01T08:00:00.000Z')] }) });
  const d = whoItems({ machines: [deep], chosen: HERE, query: '', current: null });
  expect(d.sessions.map((s) => whoTwins(d.sessions).get(s.key))).toEqual(['one/harbor', 'two/harbor']);
  // The same folder on two computers (typing finds both): the computer tells them apart.
  const there = laptop({ groups: groupsOf({ id: 'prj_harbor_l', name: 'harbor', root: '/Users/ada/harbor', sessions: [session('claude-code', 'deploy-notes', '2026-12-01T06:00:00.000Z')] }) });
  const here = studio({ groups: groupsOf({ id: 'prj_harbor', name: 'harbor', root: '/Users/ada/harbor', sessions: [session('claude-code', 'deploy-notes', '2026-12-01T09:00:00.000Z')] }) });
  const both = whoItems({ machines: [here, there], chosen: HERE, query: 'deploy', current: null });
  expect(both.sessions.map((s) => whoTwins(both.sessions).get(s.key))).toEqual(['Studio', 'Laptop']);
});
