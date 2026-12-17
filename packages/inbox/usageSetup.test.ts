import type { InboxAccount } from '@plannotator/core/inbox-types';
import type { MachineAccounts } from './useAccounts';
import { expect, test } from 'bun:test';
import type { InboxAgent, InboxAuthor } from '@plannotator/core/inbox-types';
import { overviewGroups, overviewNearLimit } from './accountsOverview';
import { usageActivity, usageSteps, withoutSetupRows, type UsageSetupInput } from './usageSetup';

const author = (host: string, machine?: string): InboxAuthor => ({ kind: 'agent', session: 's', name: null, host, machine });
const off = { state: 'off' } as const;
const out = { read: { state: 'signed_out' }, at: 1 } as const;
const mini = { id: 'm', name: 'Mini', read: off };
const main = (over: Partial<InboxAccount> = {}): InboxAccount => ({ number: 1, active: true, alias: 'Main', email: null, organizationName: null, isOrganization: false, usageStatus: 'ok', usageError: null, usageRetryAt: null, usageAgeSeconds: 0, usage: { fiveHour: { pct: 96, countdown: null, clock: null, resetsAt: null }, sevenDay: null, scoped: [] }, ...over });
const claude = (over: Partial<InboxAccount> = {}): MachineAccounts['read'] & object => ({ state: 'accounts', accounts: [main(over)] });
const signedOut = { usageStatus: 'no_credentials', usage: null } as const;
const inputs = (): UsageSetupInput => ({
  view: off,
  machines: [mini],
  usage: { codex: out, antigravity: out, opencode: out, linked: [{ ...mini, codex: out, antigravity: out, opencode: out }] },
  activity: usageActivity([], null, null),
});

test('installed programs alone give no invitation, including an unused computer with signed-out accounts', () => {
  expect(usageSteps(inputs())).toEqual([]);
});

test('a writer on a linked computer, a hand-off back here and duplicate threads resolve to the right computers', () => {
  const input = inputs();
  input.activity = usageActivity(
    [
      { author: author('codex', 'm') },
      { author: author('codex'), machine: 'm', addressee: { host: 'claude-code', machine: 'local', session: 't' } },
      { author: author('opencode'), machine: 'local' },
    ],
    null,
    'local',
  );
  const steps = usageSteps(input);
  expect(steps.map((s) => [s.tool, s.computer, s.command ?? s.action])).toEqual([
    ['opencode', null, '/connect'],
    ['codex', 'Mini', 'codex login'],
  ]);
  input.machines = [{ ...mini, read: { state: 'offline' } }];
  expect(usageSteps(input).some((s) => s.tool === 'codex')).toBe(false);
});

test('a signed-out Claude Code is set up on the computer that answered so, agents or none; its empty row goes', () => {
  const input = inputs();
  input.view = claude(signedOut);
  input.machines = [{ ...mini, read: claude(signedOut) }];
  const steps = usageSteps(input);
  expect(steps.map((s) => [s.key, s.computer, s.command, s.agentless])).toEqual([
    ['claude-code:self:1', null, 'claude auth login', true],
    ['claude-code:m:1', 'Mini', 'claude auth login', true],
  ]);
  const groups = overviewGroups({ ...input.usage, codex: null, antigravity: null, opencode: null, linked: [], machines: input.machines, machinesAt: 1, now: 1, claude: { at: 1, read: input.view! } });
  expect(withoutSetupRows(groups, steps)).toEqual([]);
});

test('an unreadable Claude login points to that computer and never to a sign-in; a key, another provider or kept figures ask nothing', () => {
  const input = inputs();
  input.view = claude({ usageStatus: null, usageError: 'unavailable', usage: null });
  input.machines = [{ ...mini, read: claude({ usageStatus: null, usageError: 'timeout', usage: null }) }];
  expect(usageSteps(input).map((s) => [s.computer, s.action, s.command])).toEqual([
    [null, 'agents', undefined],
    ['Mini', undefined, undefined],
  ]);
  input.machines = [];
  for (const read of [claude({ usageStatus: 'api_key', usage: null }), claude({ usageStatus: 'no_plan', usage: null }), claude({ usageError: 'timeout' })]) {
    input.view = read;
    expect(usageSteps(input)).toEqual([]);
  }
});

test('a computer without Claude Code says nothing unless a Claude Code agent is known there', () => {
  const input = inputs();
  input.view = { state: 'not_installed', tool: 'claude' };
  input.machines = [];
  expect(usageSteps(input)).toEqual([]);
  input.activity = usageActivity([{ author: author('claude-code') }], null, null);
  expect(usageSteps(input).map((s) => s.key)).toEqual(['claude-code:self']);
  expect(overviewGroups({ ...input.usage, codex: null, antigravity: null, opencode: null, linked: [], machines: [], machinesAt: 1, now: 1, claude: { at: 1, read: input.view! } })).toEqual([]);
});

test('an API key, an unavailable reader and a missing CLI never prompt the person to change their sign-in', () => {
  const input = inputs();
  input.activity = usageActivity(
    ['opencode', 'codex', 'antigravity'].map((h) => ({ author: author(h) })),
    null,
    null,
  );
  input.usage.codex = { at: 1, read: { state: 'signed_in', kind: 'api_key', limits: null, plan: null } };
  input.usage.antigravity = { at: 1, read: { state: 'unknown' } };
  input.usage.opencode = { at: 1, read: { state: 'missing' } };
  expect(usageSteps(input).map((s) => [s.tool, s.command, s.action])).toEqual([['antigravity', undefined, 'agents']]);
  const groups = overviewGroups({ ...input.usage, machines: [], machinesAt: 1, now: 1, claude: null });
  expect(withoutSetupRows(groups, usageSteps(input)).map((g) => g.tool)).toEqual(['codex']);
  input.usage.codex = { at: 1, read: { state: 'unknown' } };
  expect(usageSteps(input).find((s) => s.tool === 'codex')?.action).toBe('agents');
});

test('only the outdated Antigravity gets an update. Its former error row is replaced without losing another reading', () => {
  const input = inputs();
  input.activity = usageActivity([{ author: author('antigravity') }, { author: author('antigravity'), machine: 'm' }], null, null);
  input.usage.antigravity = { at: 1, read: { state: 'old' } };
  input.usage.codex = { at: 1, read: { state: 'signed_in', kind: 'chatgpt', plan: null, limits: [{ used_percent: 99, window_mins: 300, resets_at: null }] } };
  const groups = overviewGroups({ ...input.usage, machines: [], machinesAt: 1, now: 1, claude: null });
  const steps = usageSteps(input);
  expect(steps.map((s) => [s.computer, s.command])).toEqual([
    [null, 'agy update'],
    ['Mini', 'agy login'],
  ]);
  const listed = withoutSetupRows(groups, steps);
  expect(listed.map((g) => g.tool)).toEqual(['codex']);
  expect(overviewNearLimit(listed)?.pct).toBe(99);
});

test('Pi gets no independent login, even on a computer with signed-out Codex. Older sessions without provider information can update', () => {
  const input = inputs();
  const pi = { host: 'pi', live: true, state: 'idle' } as InboxAgent;
  const steps = (agent: InboxAgent) => usageSteps({ ...input, activity: usageActivity([], [{ machine: 'm', agents: [agent], total: 1, ended_today: 0 }], null) });
  expect(steps(pi).map((s) => [s.tool, s.computer, s.command])).toEqual([['pi', 'Mini', undefined]]);
  expect(steps({ ...pi, runs_on: { provider: 'openai-codex', name: 'ChatGPT', signed_in: true } })).toEqual([]);
  expect(steps({ ...pi, runtime: 'oh-my-pi' })).toEqual([]);
  expect(steps({ ...pi, state: 'ended' })).toEqual([]);
});

test('unknown readings on another computer name it and never open local settings or suggest a sign-in', () => {
  const input = inputs();
  const unknown = { read: { state: 'unknown' }, at: 1 } as const;
  input.activity = usageActivity(
    ['codex', 'opencode', 'antigravity'].map((host) => ({ machine: 'm', author: author(host) })),
    null,
    null,
  );
  input.usage.linked = [{ ...mini, codex: unknown, opencode: unknown, antigravity: unknown }];
  const steps = usageSteps(input);
  expect(steps).toHaveLength(3);
  expect(steps.every((s) => s.computer === 'Mini' && !s.action && !s.command)).toBe(true);
});
