/**
 * Cloud agents in the sidebar's Agents section (agents/model.ts `agentsGroups`, `agentFacts`): the owner asked
 * "Shouldn't cloud agents appear in their own section under agents".
 *
 * What this catches: a cloud agent (a cloud host such as Grok Bot, or a `cloud.<12 hex>` session) listed under the
 * computer whose Inbox it is paired to, or listed twice; the cloud group not last, or drawn with nobody in it; a cloud
 * agent losing the machine its Stop, Rename and threads go through; and its hover card naming a computer it does not
 * run on.
 */
import { expect, test } from 'bun:test';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { machinesModel } from '../machines';
import { agentFacts, agentsGroups, type AgentsGroup } from './model';
import { holdAgentOrder } from './heldOrder';

const STUDIO = 'ibx_01K0000000000000000000000S';
const LAPTOP = 'ibx_01K0000000000000000000000L';
const view = (id: string, name: string): MachineView =>
  ({ id, name, self: id === STUDIO, state: 'online', since: '2026-11-30T08:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0 }) as MachineView;
const agent = (id: string, over: Partial<InboxAgent> = {}): InboxAgent => ({
  id,
  session: id,
  host: 'claude-code',
  project: { id: 'prj_harbor', name: 'harbor' },
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-11-30T09:14:00.000Z',
  last_seen_at: '2026-11-30T09:46:00.000Z',
  ...over,
});
const grok = (id: string) => agent(id, { session: id, host: 'cloud-grok', project: null });
const group = (agents: InboxAgent[], machine?: string): InboxAgentsGroup => ({ ...(machine ? { machine } : {}), agents, total: agents.length, ended_today: 0 });
const shape = (groups: AgentsGroup[]) => groups.map((g) => [g.cloud ? 'cloud' : (g.machine?.name ?? 'flat'), g.agents.map((e) => e.agent.id)]);
const linked = () => machinesModel([view(STUDIO, 'Studio'), view(LAPTOP, 'Laptop')]);

test('one computer: its local agents stay one flat group, the cloud agents leave it for a last group of their own', () => {
  const groups = agentsGroups([group([agent('ses_a'), grok('cloud.0123456789ab'), agent('ses_b')])], machinesModel(null), []);
  expect(shape(groups)).toEqual([
    ['flat', ['ses_a', 'ses_b']],
    ['cloud', ['cloud.0123456789ab']],
  ]);
  // Still paired to this Inbox: its Stop, Rename and threads go through it.
  expect(groups[1]!.agents[0]!.machine).toBeNull();
  expect(groups[1]!.machine).toBeNull();
});

test('a cloud session id alone marks a cloud agent, whatever host it names', () => {
  const groups = agentsGroups([group([agent('ses_a'), agent('cloud.fedcba987654', { host: 'claude-code' })])], machinesModel(null), []);
  expect(shape(groups)).toEqual([
    ['flat', ['ses_a']],
    ['cloud', ['cloud.fedcba987654']],
  ]);
});

test('only cloud agents: the computer group is empty and the cloud group holds them', () => {
  const groups = agentsGroups([group([grok('cloud.0123456789ab')])], machinesModel(null), []);
  expect(shape(groups)).toEqual([
    ['flat', []],
    ['cloud', ['cloud.0123456789ab']],
  ]);
});

test('no cloud agent: no cloud group', () => {
  expect(shape(agentsGroups([group([agent('ses_a')])], machinesModel(null), []))).toEqual([['flat', ['ses_a']]]);
});

test('two computers: each keeps its local agents; cloud agents paired on either are one group, last, each with its own machine', () => {
  const listed = [group([agent('ses_s'), grok('cloud.aaaaaaaaaaaa')], STUDIO), group([grok('cloud.bbbbbbbbbbbb'), agent('ses_l')], LAPTOP)];
  const groups = agentsGroups(listed, linked(), []);
  expect(shape(groups)).toEqual([
    ['Studio', ['ses_s']],
    ['Laptop', ['ses_l']],
    ['cloud', ['cloud.aaaaaaaaaaaa', 'cloud.bbbbbbbbbbbb']],
  ]);
  expect(groups[2]!.agents.map((e) => e.machine)).toEqual([STUDIO, LAPTOP]);
  // Listed once: no entry is in two groups.
  const all = groups.flatMap((g) => g.agents.map((e) => e.agent.id));
  expect(new Set(all).size).toBe(all.length);
});

test('with the pointer on the list, the flat group and the cloud group each keep their own drawn order', () => {
  const first = agentsGroups([group([agent('ses_a'), agent('ses_b'), grok('cloud.aaaaaaaaaaaa'), grok('cloud.bbbbbbbbbbbb')])], machinesModel(null), []);
  const next = agentsGroups([group([agent('ses_b'), agent('ses_a'), grok('cloud.bbbbbbbbbbbb'), grok('cloud.aaaaaaaaaaaa')])], machinesModel(null), []);
  expect(shape(holdAgentOrder(first, next))).toEqual([
    ['flat', ['ses_a', 'ses_b']],
    ['cloud', ['cloud.aaaaaaaaaaaa', 'cloud.bbbbbbbbbbbb']],
  ]);
});

test('the hover card of a cloud agent leaves out the computer it is paired to; a local agent there still names it', () => {
  const groups = agentsGroups([group([agent('ses_l'), grok('cloud.bbbbbbbbbbbb')], LAPTOP)], linked(), []);
  const laptop = view(LAPTOP, 'Laptop');
  const local = groups.find((g) => g.machine?.id === LAPTOP)!.agents[0]!;
  const cloud = groups.find((g) => g.cloud)!.agents[0]!;
  expect(agentFacts(local, laptop).sub).toBe('Claude Code · harbor · Laptop');
  expect(agentFacts(cloud, laptop).sub).toBe('Grok Bot');
});
