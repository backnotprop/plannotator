/**
 * A thread row's agent card (agents/agentCardFacts.ts): what it says of an agent, and what it leaves out when the window
 * does not know it. Catches a card that prints a model or a place it does not have, loses the linked computer, says a
 * linked computer that is asleep is working, or finds the wrong agent for a row.
 */
import { expect, test } from 'bun:test';
import type { InboxAgent, InboxAgentsGroup } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { machinesModel } from '../machines';
import { agentCardFacts, alsoWords, findListedAgent, type AgentWho } from './agentCardFacts';

const NOW = new Date('2026-12-20T18:40:00');
const STARTED = new Date('2026-12-20T18:38:00').toISOString();

const agent = (over: Partial<InboxAgent> = {}): InboxAgent => ({
  id: 'ag_1', session: 'ses_1', host: 'claude-code', project: { id: 'prj', name: 'harbor' }, state: 'working', waiting: 0, live: true, started_at: STARTED, last_seen_at: STARTED, ...over,
});
const machine = (id: string, name: string, state: MachineView['state'], self = false) => ({ id, name, self, state, since: STARTED, reason: null, version: null, address: null, both_ways: true, waiting: 0 }) as MachineView;
const MACHINES = machinesModel([machine('ibx_mini', 'Mac mini', 'online', true), machine('ibx_studio', 'Studio', 'online'), machine('ibx_laptop', 'Laptop', 'offline')]);
const who = (over: Partial<AgentWho> = {}): AgentWho => ({ host: 'claude-code', name: 'Claude Code', session: 'ses_1', machine: null, ...over });

const card = (a: InboxAgent | null, w = who()) => {
  const facts = agentCardFacts(w, a, MACHINES, false, NOW);
  return { name: facts.name, sub: facts.sub, state: facts.state, rows: Object.fromEntries(facts.rows) };
};

test('a Claude Code agent: its kind and project, what it does, its model and thinking, where it runs and when it started', () => {
  expect(card(agent({ model: 'claude-opus-5-5', effort: 'high', runs_in: { in: 'rex' } }), who({ machine: 'ibx_studio' }))).toEqual({
    name: 'Claude Code',
    sub: 'harbor',
    state: 'Working',
    rows: { Model: 'Opus 5.5', Thinking: 'High', Runs: 'In Rex on Studio', Started: expect.stringContaining('6:38') },
  });
  expect(card(agent({ label: 'Atlas', runs_in: { in: 'background' } })).sub).toBe('Claude Code · harbor');
  expect(card(agent({ runs_in: { in: 'background' } })).rows.Runs).toBe('In the background on this computer');
});

test('what the window does not know is left out, never "unknown"', () => {
  const bare = card(agent({ host: 'antigravity', state: 'idle', turns_unknown: true, started_at: null }), who({ host: 'antigravity', name: 'Antigravity' }));
  expect(bare.rows).toEqual({ Runs: 'On this computer' });
  expect(card(agent({ live: false, state: 'ended', model: 'claude-opus-5-5', effort: 'high' })).rows.Model).toBeUndefined();
  expect(card(null, who({ host: 'codex', name: 'Codex' }))).toEqual({ name: 'Codex', sub: '', state: null, rows: {} });
});

test('boat and Conductor say so; a linked computer that is asleep says that instead of what the agent last did', () => {
  expect(card(agent({ boat: { machine: 'bx_1' } }), who({ machine: 'ibx_studio' })).rows.Runs).toBe('On boat');
  expect(card(agent({ runs_in: { in: 'conductor' } }), who({ machine: 'ibx_studio' })).rows.Runs).toBe('In Conductor on Studio');
  expect(card(agent(), who({ machine: 'ibx_laptop' })).state).toStartWith('Laptop asleep since');
  expect(card(null, who({ machine: 'ibx_gone', computer: 'Old iMac', away: true })).state).toBe('Old iMac is asleep');
});

test('a stopped launch reads Stopped, not Idle', () => {
  expect(card(agent({ state: 'idle', launch: { id: 'l1', thread_id: 't1', started: true, run: 'stopped' } })).state).toBe('Stopped');
});

test("a row finds its own computer's agent by key or session, never a same-named session on another computer", () => {
  const groups: InboxAgentsGroup[] = [
    { machine: 'ibx_mini', agents: [agent({ id: 'ag_here', session: 'ses_x' })], total: 1, ended_today: 0 },
    { machine: 'ibx_studio', agents: [agent({ id: 'ag_far', session: 'ses_x', continues: ['ses_old'] })], total: 1, ended_today: 0 },
  ];
  expect(findListedAgent(who({ session: 'ses_x' }), groups, 'ibx_mini')?.id).toBe('ag_here');
  expect(findListedAgent(who({ session: 'ses_old', machine: 'ibx_studio' }), groups, 'ibx_mini')?.id).toBe('ag_far');
  expect(findListedAgent(who({ key: 'ibx_studio\u0000ag_far', session: null }), groups, 'ibx_mini')?.id).toBe('ag_far');
  expect(findListedAgent(who({ session: 'ses_x', machine: 'ibx_laptop' }), groups, 'ibx_mini')).toBeNull();
});

test('models read as people write them; an id the card does not know stays as it came', () => {
  const model = (id: string) => card(agent({ model: id })).rows.Model;
  expect(['claude-sonnet-5-5', 'gemini-3.1-pro', 'gpt-5.5-codex', 'gpt-5', 'kimi-k2'].map(model)).toEqual(['Sonnet 5.5', 'Gemini 3.1 Pro', 'GPT-5.5 Codex', 'GPT-5', 'kimi-k2']);
});

test("a session's given name leads the card even when its agent is not listed; the agents past the cards are named, not only counted", () => {
  const named = card(null, who({ label: 'Docs pass', project: 'harbor' }));
  expect([named.name, named.sub]).toEqual(['Docs pass', 'Claude Code · harbor']);
  expect(card(agent({ label: 'Atlas' }), who({ label: 'Docs pass' })).name).toBe('Atlas');
  expect(alsoWords(['Pi', 'Cursor'])).toBe('Also Pi and Cursor');
  expect(alsoWords(['Codex', 'Codex', 'Docs pass'])).toBe('Also 2 Codex and Docs pass');
});
