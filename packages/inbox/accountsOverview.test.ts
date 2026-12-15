import { describe, expect, test } from 'bun:test';
import type { InboxAccount, InboxAgent } from '@plannotator/core/inbox-types';
import { overviewGroups, overviewNearLimit, runningAgents, STALE_AFTER_MS, type OverviewInput, type OverviewMeter } from './accountsOverview';

const NOW = Date.parse('2026-12-14T17:00:00Z');
const inHours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();

function claude(over: Partial<InboxAccount> = {}): InboxAccount {
  return {
    number: 1,
    alias: 'work',
    email: null,
    organizationName: null,
    isOrganization: false,
    active: true,
    usageStatus: null,
    usageError: null,
    usageRetryAt: null,
    usage: { fiveHour: { pct: 42, resetsAt: inHours(2), countdown: null, clock: null }, sevenDay: { pct: 91, resetsAt: inHours(48), countdown: null, clock: null }, scoped: [] },
    usageAgeSeconds: 60,
    ...over,
  };
}

const input = (over: Partial<OverviewInput> = {}): OverviewInput => ({ claude: null, machines: [], machinesAt: NOW, codex: null, opencode: null, now: NOW, ...over });
const meterOf = (cell: unknown) => cell as OverviewMeter;

describe('the Accounts overview', () => {
  test('a limit whose reset has passed since the reading shows no old figure', () => {
    const account = claude({ usage: { fiveHour: { pct: 97, resetsAt: inHours(-0.5), countdown: null, clock: null }, sevenDay: null, scoped: [] } });
    const [group] = overviewGroups(input({ claude: { read: { state: 'accounts', accounts: [account] }, at: NOW } }));
    const five = meterOf(group!.rows[0]!.cells[0]);
    expect(five.expired).toBe(true);
    // An expired 97% never counts as near the limit in the sidebar.
    expect(overviewNearLimit([group!])).toBeNull();
    expect(group!.rows[0]!.cells[1]).toEqual({ none: 'Not reported' });
  });

  test('a reading older than the stale age says so; its age counts from when it was read, not answered', () => {
    const fresh = claude({ number: 1, usageAgeSeconds: 60 });
    const old = claude({ number: 2, alias: 'home', usageAgeSeconds: STALE_AFTER_MS / 1000 + 60 });
    const [group] = overviewGroups(input({ claude: { read: { state: 'accounts', accounts: [fresh, old] }, at: NOW } }));
    expect(group!.rows.map((row) => row.stale)).toEqual([false, true]);
    expect(group!.rows[1]!.readAt).toBe(NOW - (STALE_AFTER_MS + 60_000));
  });

  test("Codex accounts added here and a linked machine's, after Main: only added ones can be removed, agents count on Main, and one signed out says what to do", () => {
    const signedIn = (pct: number) => ({ state: 'signed_in' as const, kind: 'chatgpt' as const, plan: 'ChatGPT Plus', limits: [{ window_mins: 300, used_percent: pct, resets_at: inHours(1) }] });
    const groups = overviewGroups(
      input({
        codex: { read: signedIn(12), at: NOW },
        codexAdded: { read: [{ number: 2, name: 'spare', id: 'spare-1', account: { state: 'signed_out' } }], at: NOW },
        codexMachines: [{ id: 'm1', name: 'Mini', accounts: { read: [{ number: 1, name: 'Main', account: signedIn(95) }, { number: 2, name: 'work', id: 'work-1', account: signedIn(5) }, { number: 3, name: 'gone', id: 'gone-1', account: { state: 'missing' } }], at: NOW } }],
        running: new Map([['self', { codex: 2 }], ['m1', { codex: 1 }]]),
      }),
    );
    const rows = groups.find((group) => group.tool === 'codex')!.rows;
    expect(rows.map((row) => [row.key, row.note, row.agents, row.removable ?? null])).toEqual([
      ['codex:self:1', null, 2, null],
      ['codex:self:2', null, 0, { id: 'spare-1', machine: null }],
      ['codex:m1:1', 'on Mini', 1, null],
      ['codex:m1:2', 'on Mini', 0, { id: 'work-1', machine: 'm1' }],
    ]);
    expect(rows[1]!.problem).toEqual({ text: 'Signed out. Remove it, then add it again.' });
    expect(overviewNearLimit(groups)).toEqual({ tool: 'codex', pct: 95 });
  });

  test('two Codex windows, Claude on a linked machine and OpenCode Go side by side, in that tool order', () => {
    const groups = overviewGroups(
      input({
        claude: { read: { state: 'accounts', accounts: [claude()] }, at: NOW },
        machines: [{ id: 'm1', name: 'Mac mini', read: { state: 'accounts', accounts: [claude({ alias: 'studio' })] } }],
        codex: { read: { state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Plus', limits: [{ window_mins: 300, used_percent: 12, resets_at: inHours(1) }, { window_mins: 10080, used_percent: 30, resets_at: inHours(90) }] }, at: NOW },
        opencode: { read: { state: 'signed_in', go: true, limits: [{ window: '5h', used_percent: 5, limited: false, resets_at: inHours(3) }, { window: 'month', used_percent: 60, limited: true, resets_at: inHours(200) }], read_at: new Date(NOW).toISOString() }, at: NOW },
      }),
    );
    expect(groups.map((g) => g.tool)).toEqual(['claude-code', 'codex', 'opencode']);
    expect(groups[0]!.rows.map((r) => r.note)).toEqual([null, 'on Mac mini']);
    expect(groups[1]!.rows[0]!.plan).toBe('Plus');
    expect(groups[1]!.rows[0]!.cells.map((c) => meterOf(c).pct)).toEqual([12, 30]);
    const oc = groups[2]!.rows[0]!;
    expect(oc.cells[1]).toEqual({ none: 'Not reported' });
    // Refused now: amber, whatever its figure.
    expect(meterOf(oc.cells[2]).high).toBe(true);
    expect(overviewNearLimit(groups)).toEqual({ tool: 'claude-code', pct: 91 });
  });

  test('running agents count on the account in use on their own machine, and an ended one never counts', () => {
    const agent = (host: string, state: InboxAgent['state'] = 'working') => ({ host, state }) as InboxAgent;
    const running = runningAgents([
      { agents: [agent('claude-code'), agent('claude-code', 'idle'), agent('claude-code', 'ended'), agent('codex'), agent('pi')], total: 5, ended_today: 1 },
      { machine: 'm1', agents: [agent('claude-code')], total: 1, ended_today: 0 },
    ]);
    const groups = overviewGroups(
      input({
        claude: { read: { state: 'accounts', accounts: [claude(), claude({ number: 2, alias: 'side', active: false })] }, at: NOW },
        machines: [{ id: 'm1', name: 'Mac mini', read: { state: 'accounts', accounts: [claude({ alias: 'studio' })] } }],
        codex: { read: { state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Plus', limits: [] }, at: NOW },
        running,
      }),
    );
    expect(groups[0]!.rows.map((r) => [r.name, r.agents])).toEqual([['work', 2], ['side', 0], ['studio', 1]]);
    expect(groups[1]!.rows[0]!.agents).toBe(1);
  });

  test('signed out or unreadable rows say what is wrong; a missing tool shows no group', () => {
    const groups = overviewGroups(
      input({
        claude: { read: { state: 'accounts', accounts: [claude({ usageStatus: 'relogin_required', usage: null })] }, at: NOW },
        codex: { read: { state: 'signed_out' }, at: NOW },
        opencode: { read: { state: 'missing' }, at: NOW },
      }),
    );
    expect(groups.map((g) => g.tool)).toEqual(['claude-code', 'codex']);
    expect(groups[0]!.rows[0]!.problem).toEqual({ text: 'Login expired', command: 'claude /login' });
    expect(groups[1]!.rows[0]!.problem).toEqual({ text: 'Not signed in', command: 'codex login' });
  });

  test('with no Claude Code found, its usage is not read, and never asks for an install', () => {
    const [group] = overviewGroups(input({ claude: { read: { state: 'not_installed' }, at: NOW } }));
    expect(group!.rows).toEqual([]);
    expect(group!.line).not.toMatch(/claude-swap|install/i);
  });
});
