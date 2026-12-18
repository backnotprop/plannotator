import { describe, expect, test } from 'bun:test';
import type { InboxAccount, InboxAgent } from '@plannotator/core/inbox-types';
import { usageAccounts } from './usageAvailability';
import { codexLimitTitle } from './components/LimitReset';
import { resetText, claudeAccountToUse, overviewFullest, overviewGroups, overviewNearLimit, piRuns, runningAgents, STALE_AFTER_MS, type OverviewInput, type OverviewMeter } from './accountsOverview';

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
        linked: [{ id: 'm1', name: 'Mini', codex: { read: signedIn(95), at: NOW }, codexAdded: { read: [{ number: 2, name: 'work', id: 'work-1', account: signedIn(5) }, { number: 3, name: 'gone', id: 'gone-1', account: { state: 'missing' } }], at: NOW }, antigravity: null, opencode: null }],
        running: new Map([['self', { codex: 2 }], ['m1', { codex: 1 }]]),
      }),
    );
    const rows = groups.find((group) => group.tool === 'codex')!.rows;
    expect(rows.map((row) => [row.key, row.note, row.agents, row.removable ?? null])).toEqual([
      ['codex:self:main', null, 2, null],
      ['codex:self:2', null, 0, { id: 'spare-1', machine: null }],
      ['codex:m1:main', 'on Mini', 1, null],
      ['codex:m1:2', 'on Mini', 0, { id: 'work-1', machine: 'm1' }],
    ]);
    expect(rows[1]!.problem).toEqual({ text: 'Signed out. Remove it, then add it again.' });
    expect(overviewNearLimit(groups)).toEqual({ tool: 'codex', pct: 95 });
    // The banked resets are Main's: an added account offers none yet.
    expect(rows.map((row) => !!row.codex)).toEqual([true, false, true, false]);
  });

  test("Antigravity: a row per group of models, here and on a linked machine; a count has no bar, and a plan with no limits says so", () => {
    const limit = (window: '5h' | 'week' | 'other', used_percent: number | null, over: object = {}) => ({ window, name: null, used_percent, left: null, resets_at: inHours(2), ...over });
    const groups = overviewGroups(
      input({
        antigravity: { at: NOW, read: { state: 'read', groups: [{ name: 'Gemini models', limits: [limit('5h', 20), limit('week', 92)] }, { name: 'Claude and GPT models', limits: [limit('week', null, { left: 12 }), limit('other', 50, { name: 'Credits' })] }] } },
        linked: [
          { id: 'm1', name: 'Mini', antigravity: { at: NOW, read: { state: 'read', groups: [] } }, opencode: null },
          { id: 'm2', name: 'Studio', antigravity: { at: NOW, read: { state: 'old' } }, opencode: null },
          { id: 'm3', name: 'Away', antigravity: null, opencode: null },
        ],
      }),
    );
    const [group] = groups;
    expect(group!.name).toBe('Antigravity');
    expect(group!.rows.map((row) => [row.name, row.note, row.problem?.text ?? null])).toEqual([
      ['Gemini models', null, null],
      ['Claude and GPT models', null, null],
      ['Main', 'on Mini', 'This plan doesn’t report limits.'],
      ['Main', 'on Studio', 'Update Antigravity to see its limits.'],
    ]);
    expect(group!.rows[0]!.cells.map((cell) => meterOf(cell).pct)).toEqual([20, 92]);
    expect(group!.rows[1]!.cells).toEqual([{ none: 'Not reported' }, { none: '12 left' }]);
    expect(group!.rows[1]!.extra).toBe('Credits 50% used');
    expect(overviewNearLimit(groups)).toEqual({ tool: 'antigravity', pct: 92 });
    for (const state of ['signed_out', 'missing'] as const) expect(overviewGroups(input({ antigravity: { at: NOW, read: { state } } }))).toEqual([]);
  });

  test("OpenCode: a row per monthly budget under Go's windows, in the month's column; with neither, no limit is said, never 0%; a linked machine shows its own", () => {
    const budget = { shared: true, covers: null, per_model: false, limit: 50, spent: 32, resets_at: inHours(200) };
    const signedIn = (go: boolean, budgets: object[]) => ({ at: NOW, read: { state: 'signed_in' as const, go, limits: [], budgets: budgets as (typeof budget)[], read_at: new Date(NOW).toISOString() } });
    const rowsOf = (over: Partial<OverviewInput>) => overviewGroups(input({ running: new Map([['self', { opencode: 2 }]]), ...over }))[0]!.rows;
    const rows = rowsOf({
      opencode: signedIn(true, [budget, { ...budget, shared: false, covers: 'Anthropic', per_model: true, spent: 50.5 }]),
      linked: [{ id: 'm1', name: 'Mini', antigravity: null, opencode: signedIn(false, []) }, { id: 'm2', name: 'Studio', antigravity: null, opencode: signedIn(false, [budget]) }],
    });
    expect(rows.map((row) => [row.name, row.plan, row.note, row.extra, row.agents, row.problem?.text ?? null])).toEqual([
      ['Main', 'Go', null, null, 2, null],
      ['Workspace budget', null, null, '$32 of $50', 0, null],
      ['Your budget for Anthropic, each model', null, null, '$50.50 of $50 on the most used model', 0, null],
      ['Main', null, 'on Mini', null, 0, 'Pay as you go, no limit set.'],
      ['Workspace budget', null, 'on Studio', '$32 of $50', 0, null],
    ]);
    expect(rows[1]!.cells).toEqual([null, null, { pct: 64, resetsAt: budget.resets_at, high: false, expired: false }]);
    expect(rows[2]!.cells[2]).toMatchObject({ pct: 100, high: true });
    // With no Go row, the agents count on the first budget.
    expect(rowsOf({ opencode: signedIn(false, [budget]) })[0]!.agents).toBe(2);
    expect(overviewNearLimit(overviewGroups(input({ opencode: signedIn(false, [{ ...budget, spent: 48 }]) })))).toEqual({ tool: 'opencode', pct: 96 });
  });

  test('the Claude account to sign in to for a reset: named when several are listed or the agent is on a linked computer, never an added one', () => {
    const row = (key: string, over: object = {}) => ({ key, name: 'Main', removable: null, ...over });
    const added = row('claude-code:self:2', { name: 'Work', removable: { id: 'work', machine: null } });
    const of = (rows: object[], machine: string | null, computer: string | null) => claudeAccountToUse([{ tool: 'claude-code', rows }] as never, machine, computer);
    expect(of([row('claude-code:self:1')], null, null)).toBeNull();
    expect(of([added, row('claude-code:self:1')], null, null)).toBe('Main on this computer');
    expect(of([row('claude-code:self:1'), row('claude-code:m1:1')], 'm1', 'Mini')).toBe('Main on Mini');
    expect(of([], null, null)).toBeNull();
    expect(of([], 'm1', 'Mini')).toBe('the account Claude Code uses on Mini');
  });

  test("a linked machine's Codex has a row of its own, which offers that machine's resets; signed out there, it has none", () => {
    const codex = (used_percent: number) => ({ read: { state: 'signed_in' as const, kind: 'chatgpt' as const, plan: 'ChatGPT Plus', limits: [{ window_mins: 300, used_percent, resets_at: inHours(1) }], resets: { available: 2, use_by: null } }, at: NOW });
    const linked = [
      { id: 'm1', name: 'Mini', codex: codex(96), antigravity: null, opencode: null },
      { id: 'm2', name: 'Loft', codex: { read: { state: 'signed_out' as const }, at: NOW }, antigravity: null, opencode: null },
    ];
    const [group] = overviewGroups(input({ codex: codex(12), linked }));
    expect(group!.rows.map((row) => [row.key, row.note, row.cells[0] && 'pct' in row.cells[0] && row.cells[0].pct, row.codex?.machine?.id ?? null])).toEqual([
      ['codex:self:main', null, 12, null],
      ['codex:m1:main', 'on Mini', 96, 'm1'],
    ]);
  });

  test("Pi: whose limit its sessions use up, with no figure, so a plan shown above is not counted twice; a linked machine's too", () => {
    const pi = (provider: string, name: string, signed_in: boolean, over: object = {}) => ({ host: 'pi', state: 'idle', runs_on: { provider, name, signed_in }, ...over });
    const agents = [
      { machine: 'ibx_self', agents: [pi('openai-codex', 'ChatGPT Codex', true), pi('openai-codex', 'ChatGPT Codex', true), pi('anthropic', 'Anthropic', false), pi('opencode-go', 'OpenCode Go', false, { state: 'ended' }), { host: 'pi', state: 'idle' }] },
      { machine: 'm1', agents: [pi('anthropic', 'Anthropic', true)] },
      { machine: 'm2', agents: [{ host: 'codex', state: 'idle' }] },
    ] as never;
    const groups = overviewGroups(input({ machines: [{ id: 'm1', name: 'Mini', read: null }], pi: piRuns(agents, 'ibx_self') }));
    // Once computers are linked, this one's group carries its own id.
    expect(runningAgents([{ machine: 'ibx_self', agents: [{ host: 'codex', state: 'idle' }] }] as never, 'ibx_self').get('self')).toEqual({ codex: 1 });
    expect(groups[0]!.rows.map((row) => [row.name, row.note, row.agents, row.problem?.text, row.cells])).toEqual([
      ['Codex', null, 2, 'Counts toward your Codex limits.', []],
      ['Anthropic API key', null, 1, 'Billed per use.', []],
      ['Claude login', 'on Mini', 1, 'Billed as extra usage, not from your plan’s limits.', []],
    ]);
    expect(overviewNearLimit(groups)).toBeNull();
  });

  test('two Codex windows, Claude on a linked machine and OpenCode Go side by side, in that tool order', () => {
    const groups = overviewGroups(
      input({
        claude: { read: { state: 'accounts', accounts: [claude()] }, at: NOW },
        machines: [{ id: 'm1', name: 'Mac mini', read: { state: 'accounts', accounts: [claude({ alias: 'studio' })] } }],
        codex: { read: { state: 'signed_in', kind: 'chatgpt', plan: 'ChatGPT Plus', limits: [{ window_mins: 300, used_percent: 12, resets_at: inHours(1) }, { window_mins: 10080, used_percent: 30, resets_at: inHours(90) }] }, at: NOW },
        opencode: { read: { state: 'signed_in', go: true, limits: [{ window: '5h', used_percent: 5, limited: false, resets_at: inHours(3) }, { window: 'month', used_percent: 60, limited: true, resets_at: inHours(200) }], budgets: [], read_at: new Date(NOW).toISOString() }, at: NOW },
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

  test('the Usage icon shows the fullest limit read in the last 15 minutes, below 90% too, and a refused one first', () => {
    const meter = (pct: number, extra: Partial<OverviewMeter> = {}): OverviewMeter => ({ pct, resetsAt: null, high: pct >= 90, expired: false, ...extra });
    const row = (key: string, cells: OverviewMeter[], stale = false) => ({ key, name: key, plan: null, note: null, cells, extra: null, problem: null, readAt: NOW, stale, agents: 0 });
    const group = (tool: 'claude-code' | 'codex', rows: ReturnType<typeof row>[]) => ({ tool, name: tool, columns: ['5 hours', 'Week'], rows, line: null });
    // A stale 97% is not a reading of now; an expired one has reset.
    const groups = [group('claude-code', [row('old', [meter(97)], true), row('gone', [meter(99, { expired: true })])]), group('codex', [row('main', [meter(12), meter(70)])])];
    expect(overviewFullest(groups)).toEqual({ tool: 'codex', pct: 70, high: false });
    expect(overviewNearLimit(groups)).toBeNull();
    groups[0]!.rows.push(row('limited', [meter(40, { high: true, limited: true })]));
    expect(overviewFullest(groups)).toEqual({ tool: 'claude-code', pct: 40, high: true });
    expect(overviewFullest([group('codex', [row('old', [meter(50)], true)])])).toBeNull();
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

  test('with no Claude Code found, nothing is said of it here', () => {
    expect(overviewGroups(input({ claude: { read: { state: 'not_installed' }, at: NOW } }))).toEqual([]);
  });

  test('an added account that needs a sign-in is added again, never signed in as Main; another provider has no plan to fail', () => {
    const [group] = overviewGroups(input({ claude: { read: { state: 'accounts', accounts: [claude({ usageStatus: 'no_plan', usage: null }), claude({ number: 2, active: false, id: 'side', alias: 'side', usageStatus: 'relogin_required', usage: null })] }, at: NOW } }));
    expect(group!.rows.map((row) => [row.problem, row.cells.length])).toEqual([
      [null, 0],
      [{ text: 'Login expired. Remove it and add it again.' }, 0],
    ]);
  });
});

test('limit recovery counts each launch once and separates unknown logins on different computers', async () => {
  const { recoveryGroups } = await import('./planRecovery');
  const rows = Array.from({ length: 13 }, (_, index) => ({
    thread_id: 'launch-' + index,
    machine: 'studio',
    plan_limit: { state: 'waiting', plan: 'codex', login: null, at: new Date().toISOString(), window: null, used_percent: 100, back_at: null },
  })) as unknown as import('@plannotator/core/inbox-types').InboxListRow[];
  const other = { ...rows[0]!, machine: 'mini' };
  const { waiting } = recoveryGroups([...rows, rows[0]!, other], 'studio');
  expect([...waiting]).toEqual([['codex:self', 13], ['codex:mini', 1]]);
  for (const row of [...rows, other]) row.plan_limit = { ...row.plan_limit!, state: 'went_on', wave: 'a' };
  const resumed = recoveryGroups([...rows, rows[1]!, other], 'studio');
  expect([...resumed.waves.values()].map(g => g.size)).toEqual([13, 1]);
  expect(resumed.waiting.size).toBe(0);
});

describe('Usage by availability', () => {
  const window = (pct: number, hours: number) => ({ pct, resetsAt: inHours(hours), countdown: null, clock: null });
  const accounts = (...accounts: InboxAccount[]) => ({ at: NOW, read: { state: 'accounts' as const, accounts } });
  const codex = (five: number, week: number, end: string | null = inHours(2)) => ({
    state: 'signed_in' as const, kind: 'chatgpt' as const, plan: 'Plus',
    limits: [{ used_percent: five, window_mins: 300, resets_at: end }, { used_percent: week, window_mins: 10080, resets_at: inHours(40) }],
  });

  test('a refused limit leads, followed by fresh accounts in descending order, with old readings separate', () => {
    const groups = overviewGroups(input({
      claude: accounts(
        claude({ number: 1, alias: 'work', usage: { fiveHour: window(40, 1), sevenDay: null, scoped: [] } }),
        claude({ number: 2, alias: 'travel', usageAgeSeconds: 4200 }),
        claude({ number: 3, alias: 'personal', usage: { fiveHour: window(69, 1), sevenDay: window(67, 12), scoped: [] } }),
      ),
      codex: { read: codex(100,64), at: NOW },
    }));
    expect(usageAccounts(groups).map(a => [a.row.key, a.section, a.primary?.meter?.pct])).toEqual([
      ['codex:self:main', 'At limit', 100],
      ['claude-code:self:3', 'Available', 69],
      ['claude-code:self:1', 'Available', 40],
      ['claude-code:self:2', 'Needs attention', 91],
    ]);
  });
  test('a model limit has a name, its own clock and a warning only while current', () => {
    const groups = overviewGroups(input({claude: accounts(claude({
      usage:{fiveHour:window(40,1),sevenDay:window(33,1),scoped:[{ ...window(95,10), name:'Opus' },{ ...window(100,-1), name:'Sonnet' }]}
    }))}));
    const first = usageAccounts(groups)[0]!;
    expect(first.primary).toMatchObject({scope:'Opus',meter:{pct:95,resetsAt:inHours(10)}});
    expect(first.limits).toHaveLength(4);
    expect(overviewNearLimit(groups)).toEqual({tool:'claude-code',pct:95});
  });
  test('two full windows use the later reset on the page and in the thread, with no guess if one time is missing or stale', () => {
    const account = codex(100,100);
    const both = usageAccounts(overviewGroups(input({codex:{read:account,at:NOW}})))[0]!;
    expect(both.primary?.label).toBe('Week');
    expect(codexLimitTitle(account,NOW,NOW).back).toBe(resetText(inHours(40),new Date(NOW)));
    expect(codexLimitTitle(codex(100,100,null),NOW,NOW).back).toBeNull();
    expect(codexLimitTitle(account,NOW-3600000,NOW).back).toBeNull();
    expect(codexLimitTitle(codex(100,64,inHours(-1)),NOW,NOW).back).toBeNull();
  });
});
