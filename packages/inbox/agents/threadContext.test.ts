/**
 * How full each live agent's context window is in a thread (`threadContext` in agents/model.ts), for the meter in the
 * thread's bar, and the level its color follows (`contextLevel`).
 *
 * What this catches: an ended agent's last figure shown as if it were running, an agent that reports nothing shown as
 * 0%, a conversation that went on under a new session id losing its figure, another machine's thread showing this
 * machine's agent with the same session id (one experience across machines), an older linked Inbox (no figure)
 * crashing or showing one, and the level edges at 70 and 90 moving.
 */
import { expect, test } from 'bun:test';
import type { InboxAgent, InboxAgentsGroup, InboxListRow, InboxParticipant } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { machinesModel } from '../machines';
import { contextLevel, threadContext } from './model';

const SELF = 'ibx_01K0000000000000000000000S';
const MAC = 'ibx_01K0000000000000000000000M';
const view = (id: string, name: string): MachineView =>
  ({ id, name, self: id === SELF, state: 'online', since: '2026-11-09T08:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0 }) as MachineView;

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
const who = (session: string, host = 'claude-code'): InboxParticipant => ({ host, session });
const NONE: InboxListRow[] = [];
const flat = machinesModel(null);
const figures = (out: ReturnType<typeof threadContext>) => out.map((c) => [c.session, c.context]);

test('one live agent reporting 63: its figure and name', () => {
  const out = threadContext([who('ses_a')], [group([agent('ses_a', { context: 63, label: 'Billing refactor' })])], flat, NONE, null);
  expect(out).toEqual([{ session: 'ses_a', name: 'Billing refactor', context: 63 }]);
});

test('a live agent that reports no figure (an older engine, or before its first answer): nothing, never 0%', () => {
  expect(threadContext([who('ses_a')], [group([agent('ses_a')])], flat, NONE, null)).toEqual([]);
});

test('an agent that ended, or is no longer live, shows nothing even with its last figure', () => {
  expect(threadContext([who('ses_a')], [group([agent('ses_a', { state: 'ended', live: false, context: 80 })])], flat, NONE, null)).toEqual([]);
  expect(threadContext([who('ses_a')], [group([agent('ses_a', { live: false, context: 80 })])], flat, NONE, null)).toEqual([]);
});

test('a conversation that went on under a new session id: the agent it is now, its figure', () => {
  const out = threadContext([who('ses_old')], [group([agent('ses_new', { continues: ['ses_old'], context: 41 })])], flat, NONE, null);
  expect(figures(out)).toEqual([['ses_old', 41]]);
});

test("another machine's thread: that machine's agent's figure, never this one's with the same session id", () => {
  const machines = machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook')]);
  const groups = [group([agent('ses_a', { context: 12 })], SELF), group([agent('ses_a', { context: 77 })], MAC)];
  expect(figures(threadContext([who('ses_a')], groups, machines, NONE, MAC))).toEqual([['ses_a', 77]]);
  expect(figures(threadContext([who('ses_a')], groups, machines, NONE, null))).toEqual([['ses_a', 12]]);
});

test('a linked machine on an older Inbox (its agents carry no figure): nothing, and no error', () => {
  const machines = machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook')]);
  const groups = [group([agent('ses_b', { context: 50 })], SELF), group([agent('ses_a')], MAC)];
  expect(threadContext([who('ses_a')], groups, machines, NONE, MAC)).toEqual([]);
});

test('two sessions at 40 and 85: both, in the order they joined', () => {
  const groups = [group([agent('ses_b', { context: 85 }), agent('ses_a', { context: 40 })])];
  expect(figures(threadContext([who('ses_a'), who('ses_b'), who('ses_a')], groups, flat, NONE, null))).toEqual([
    ['ses_a', 40],
    ['ses_b', 85],
  ]);
});

test('only the person, or no agents list at all: nothing', () => {
  expect(threadContext([], [group([agent('ses_a', { context: 63 })])], flat, NONE, null)).toEqual([]);
  expect(threadContext([who('ses_a')], null, flat, NONE, null)).toEqual([]);
});

test('the level: muted below 70, amber from 70 to 89, red from 90', () => {
  expect([0, 69, 70, 89, 90, 100].map(contextLevel)).toEqual(['low', 'low', 'high', 'high', 'full', 'full']);
});
