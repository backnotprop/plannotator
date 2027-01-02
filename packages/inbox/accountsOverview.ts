// Figures are used, not left (approval "accounts-page", 2026-11-01). A limit whose reset has passed shows no figure.
import type { InboxAccount, InboxAgentsGroup, InboxAntigravityLimit, InboxAntigravityUsage, InboxCodexAccount, InboxCodexAccountRow, InboxOpenCodeUsage, InboxRunsOn, InboxUsageWindow } from '@plannotator/core/inbox-types';
import { clockTime, monthDay, weekdayName } from '@plannotator/core/inbox-format';
import { openCodeBudgetName, openCodeBudgetPercent, openCodeBudgetSpend } from '@plannotator/core/inbox-opencode-budget';
import { piPlansOf } from '@plannotator/core/inbox-pi-plan';
import type { AccountsView, MachineAccounts } from './useAccounts';
import { rowName } from './components/Accounts';

export type OverviewTool = 'claude-code' | 'codex' | 'antigravity' | 'opencode' | 'pi';

export const OVERVIEW_HIGH_PCT = 90;
export const STALE_AFTER_MS = 15 * 60_000;

export interface OverviewMeter {
  pct: number;
  resetsAt: string | null;
  high: boolean;
  expired: boolean;
  limited?: boolean;
}

/** Null: a limit of another length, with nothing to say here (an OpenCode budget is monthly). */
export type OverviewCell = OverviewMeter | { none: string } | null;

export interface OverviewRow {
  key: string;
  name: string;
  plan: string | null;
  note: string | null;
  /** The linked computer the row's account is on; null or absent: this computer. */
  computer?: string | null;
  /** The address the agent's own CLI says it is signed in as. */
  email?: string | null;
  cells: OverviewCell[];
  extra: string | null;
  scoped?: { name: string; meter: OverviewMeter }[];
  problem: { text: string; command?: string } | null;
  readAt: number | null;
  stale: boolean;
  /** Agents not ended on it. Every Claude Code session on a machine shares its one login, so they count on the account in use. */
  agents: number;
  /** An account added in its own folder: what Remove takes, here or on a linked machine. */
  removable?: { id: string; machine: string | null } | null;
  /** A Claude account at or near a limit: where a reset of its is used (components/LimitReset.tsx). */
  claudeReset?: boolean;
  claudeMain?: { machine: string | null };
  /** Codex's own account, whose banked resets the row offers (components/LimitReset.tsx), here or on a linked machine. */
  codex?: { account: InboxCodexAccount; machine: { id: string; name: string } | null };
}

export interface OverviewGroup {
  tool: OverviewTool;
  name: string;
  columns: string[];
  rows: OverviewRow[];
  line: string | null;
}

export interface Timed<T> {
  read: T;
  at: number;
}

/** Agents not ended, by machine (`self`: this Inbox) and tool. */
export type RunningAgents = ReadonlyMap<string, Partial<Record<OverviewTool, number>>>;

/** This Inbox's own group has no machine, or, once computers are linked, its own id (`self`). */
const machineOf = (group: InboxAgentsGroup, self: string | null): string | null => (!group.machine || group.machine === self ? null : group.machine);

export function runningAgents(groups: readonly InboxAgentsGroup[] | null, self: string | null = null): RunningAgents {
  const out = new Map<string, Partial<Record<OverviewTool, number>>>();
  for (const group of groups ?? []) {
    const machine = machineOf(group, self) ?? 'self';
    const counts = out.get(machine) ?? {};
    for (const agent of group.agents) {
      if (agent.state === 'ended' || (agent.host !== 'claude-code' && agent.host !== 'codex' && agent.host !== 'opencode')) continue;
      counts[agent.host] = (counts[agent.host] ?? 0) + 1;
    }
    out.set(machine, counts);
  }
  return out;
}

const isPast = (iso: string | null, now: number) => iso !== null && Date.parse(iso) <= now;

function meter(pct: number, resetsAt: string | null, now: number, refused = false): OverviewMeter {
  const shown = Math.max(0, Math.min(100, Math.round(pct)));
  return { pct: shown, resetsAt, high: refused || shown >= OVERVIEW_HIGH_PCT, expired: isPast(resetsAt, now), ...(refused || pct >= 100 ? { limited: true } : {}) };
}

const stale = (readAt: number | null, now: number) => readAt !== null && now - readAt > STALE_AFTER_MS;

export function resetText(at: string | null, now = new Date()): string | null {
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime())) return null;
  const time = clockTime(when);
  if (when.toDateString() === now.toDateString()) return time;
  if (when.getTime() - now.getTime() < 6 * 86_400_000) return `${weekdayName(when)} ${time}`;
  return monthDay(when);
}

export function ageText(readAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - readAt) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

const CLAUDE_COLUMNS = ['5 hours', 'Week'];

function claudeRow(accounts: InboxAccount[], account: InboxAccount, answeredAt: number, now: number, machine: { id: string; name: string } | null, running: RunningAgents): OverviewRow {
  const { label, number, organization } = rowName(accounts, account);
  const name = [number === null ? label : `${label} #${number}`, organization].filter(Boolean).join(' · ');
  const key = `claude-code:${machine?.id ?? 'self'}:${account.number}`;
  const readAt = account.usageAgeSeconds === null ? answeredAt : answeredAt - account.usageAgeSeconds * 1000;
  const agents = account.active ? (running.get(machine?.id ?? 'self')?.['claude-code'] ?? 0) : 0;
  const plan = account.plan ? account.plan.charAt(0).toUpperCase() + account.plan.slice(1) : null;
  const removable = account.id ? { id: account.id, machine: machine?.id ?? null } : null;
  const base = { key, name, plan, ...(account.active ? { claudeMain: { machine: machine?.id ?? null } } : {}), note: machine ? `on ${machine.name}` : null, computer: machine?.name ?? null, email: account.email, extra: null, readAt, stale: stale(readAt, now), agents, removable };
  if (account.usageStatus === 'api_key') return { ...base, note: [base.note, 'API key, no plan limits'].filter(Boolean).join(' · '), cells: [], problem: null };
  // A third-party provider: no Claude plan to show.
  if (account.usageStatus === 'no_plan') return { ...base, note: [base.note, 'No plan limits'].filter(Boolean).join(' · '), cells: [], problem: null };
  // `claude /login` signs in Main, never an added account's own folder: that one is added again.
  if (account.id && (account.usageStatus === 'relogin_required' || account.usageStatus === 'no_credentials')) return { ...base, cells: [], problem: { text: 'Login expired. Remove it and add it again.' } };
  if (account.usageStatus === 'relogin_required') return { ...base, cells: [], problem: { text: 'Login expired', command: 'claude /login' } };
  const usage = account.usage;
  if (!usage) return { ...base, readAt: null, stale: false, cells: [], problem: { text: 'No reading yet' } };
  const cell = (window: InboxUsageWindow | null): OverviewCell => (window ? meter(window.pct, window.resetsAt, now) : { none: 'Not reported' });
  const scoped = usage.scoped.map(window => ({ name: window.name, meter: meter(window.pct, window.resetsAt, now) }));
  const near = [usage.fiveHour, usage.sevenDay, ...usage.scoped].some((window) => window !== null && window.pct >= OVERVIEW_HIGH_PCT && !isPast(window.resetsAt, now));
  return { ...base, cells: [cell(usage.fiveHour), cell(usage.sevenDay)], scoped, problem: null, ...(near ? { claudeReset: true } : {}) };
}

/**
 * Which Claude account an agent on `machine` (null: this computer) uses up, said only when the person could take another:
 * several are listed, or a linked computer's, which may be signed in to another one. An agent runs on its computer's
 * Main, never on an account added here.
 */
export function claudeAccountToUse(groups: readonly OverviewGroup[], machine: string | null, computer: string | null): string | null {
  const rows = groups.find(({ tool }) => tool === 'claude-code')?.rows ?? [];
  const main = rows.find((row) => !row.removable && row.key.startsWith(`claude-code:${machine ?? 'self'}:`));
  if (main) return rows.length > 1 ? `${main.name} on ${computer ?? 'this computer'}` : null;
  return computer ? `the account Claude Code uses on ${computer}` : null;
}

const CLAUDE_FAILED = 'Claude Code’s usage could not be read just now.';

function claudeGroup(self: Timed<AccountsView> | null, machines: MachineAccounts[], machinesAt: number, now: number, running: RunningAgents): OverviewGroup | null {
  const rows: OverviewRow[] = [];
  let line: string | null = null;
  const view = self?.read ?? null;
  if (view?.state === 'accounts') rows.push(...view.accounts.map((account) => claudeRow(view.accounts, account, self!.at, now, null, running)));
  // Not installed says nothing here: with a Claude Code agent known there, the set-up row does (usageSetup.ts).
  else if (view?.state === 'failed' || view?.state === 'unreachable') line = CLAUDE_FAILED;
  for (const machine of machines) {
    if (machine.read?.state !== 'accounts') continue;
    const accounts = machine.read.accounts;
    rows.push(...accounts.map((account) => claudeRow(accounts, account, machinesAt, now, machine, running)));
  }
  if (rows.length === 0 && line === null) return null;
  return { tool: 'claude-code', name: 'Claude Code', columns: CLAUDE_COLUMNS, rows, line: rows.length > 0 ? null : line };
}

const CODEX_COLUMNS = ['5 hours', 'Week'];

/** One Codex account: Main (no `id`), or one added in a folder of the Inbox's own, which Remove takes. */
function codexRow({ number, name, id, account: read }: InboxCodexAccountRow, at: number, now: number, machine: LinkedUsage | null, running: RunningAgents): OverviewRow | null {
  // A linked machine's Main with no Codex login has nothing to show here; this computer's says how to sign in.
  if (read.state === 'missing' || (machine && !id && read.state === 'signed_out')) return null;
  const on = machine?.id ?? 'self';
  const base: OverviewRow = {
    key: `codex:${on}:${id ? number : 'main'}`,
    name,
    plan: null,
    note: machine ? `on ${machine.name}` : null,
    computer: machine?.name ?? null,
    email: read.state === 'signed_in' ? (read.email ?? null) : null,
    cells: [],
    extra: null,
    problem: null,
    readAt: at,
    stale: stale(at, now),
    agents: id ? 0 : (running.get(on)?.codex ?? 0),
    removable: id ? { id, machine: machine?.id ?? null } : null,
  };
  // An added account's folder is this Inbox's own: `codex login` in Terminal would sign in to Main.
  if (read.state === 'signed_out') return { ...base, readAt: null, stale: false, problem: id ? { text: 'Signed out. Remove it, then add it again.' } : { text: 'Not signed in', command: 'codex login' } };
  if (read.state === 'unknown') return { ...base, readAt: null, stale: false, problem: { text: 'Couldn’t read usage just now' } };
  if (read.kind === 'api_key') return { ...base, note: [base.note, 'API key, no plan limits'].filter(Boolean).join(' · ') };
  const plan = read.plan?.replace(/^ChatGPT /, '') ?? null;
  const limits = read.limits ?? [];
  const lengthOf = (mins: number | null, index: number) => mins ?? (index === 0 ? 300 : 10080);
  const cell = (mins: number): OverviewCell => {
    const limit = limits.find((l, i) => lengthOf(l.window_mins, i) === mins);
    return limit ? meter(limit.used_percent, limit.resets_at, now) : { none: plan ? `Not reported on ${plan}` : 'Not reported' };
  };
  // Its banked resets are Main's only for now: the reset there is for the Codex home a launch uses.
  return { ...base, plan, cells: [cell(300), cell(10080)], ...(id ? {} : { codex: { account: read, machine: machine && { id: machine.id, name: machine.name } } }) };
}

/** Main, then each added account, here and then on each linked machine. */
function codexRows(main: Timed<InboxCodexAccount> | null | undefined, added: Timed<InboxCodexAccountRow[]> | null | undefined, now: number, machine: LinkedUsage | null, running: RunningAgents): (OverviewRow | null)[] {
  return [...(main ? [codexRow({ number: 1, name: 'Main', account: main.read }, main.at, now, machine, running)] : []), ...(added?.read ?? []).map((row) => codexRow(row, added!.at, now, machine, running))];
}

function codexGroup({ codex, codexAdded, linked, now }: OverviewInput, running: RunningAgents): OverviewGroup | null {
  const rows = [...codexRows(codex, codexAdded, now, null, running), ...(linked ?? []).flatMap((machine) => codexRows(machine.codex, machine.codexAdded, now, machine, running))].filter((row): row is OverviewRow => row !== null);
  return rows.length > 0 ? { tool: 'codex', name: 'Codex', columns: CODEX_COLUMNS, rows, line: null } : null;
}

/** What a linked machine last answered of its own plans; null: nothing yet, or it is too old to ask. */
export interface LinkedUsage {
  id: string;
  name: string;
  codex?: Timed<InboxCodexAccount> | null;
  /** Codex accounts added there. */
  codexAdded?: Timed<InboxCodexAccountRow[]> | null;
  antigravity: Timed<InboxAntigravityUsage> | null;
  opencode: Timed<InboxOpenCodeUsage> | null;
}

const ANTIGRAVITY_COLUMNS = ['5 hours', 'Week'];

/** One row per group of models, each with limits of its own: `agy` does not say which group an agent is on, so no agents are counted. */
function antigravityRows({ read, at }: Timed<InboxAntigravityUsage>, now: number, machine: LinkedUsage | null): OverviewRow[] {
  // Not signed in with Google: Antigravity may run on an API key, billed per use, with no limits to show.
  if (read.state === 'missing' || read.state === 'signed_out') return [];
  const base = { key: `antigravity:${machine?.id ?? 'self'}`, name: 'Main', plan: null, note: machine ? `on ${machine.name}` : null, computer: machine?.name ?? null, cells: [], extra: null, agents: 0 };
  const said = (text: string): OverviewRow[] => [{ ...base, problem: { text }, readAt: null, stale: false }];
  if (read.state === 'unknown') return said('Couldn’t read usage just now');
  if (read.state === 'old') return said('Update Antigravity to see its limits.');
  if (read.groups.length === 0) return said('This plan doesn’t report limits.');
  const cell = (limit: InboxAntigravityLimit | undefined): OverviewCell =>
    !limit ? { none: 'Not reported' } : limit.used_percent === null ? { none: `${limit.left} left` } : meter(limit.used_percent, limit.resets_at, now);
  return read.groups.map((group, index) => ({
    ...base,
    key: `${base.key}:${index + 1}`,
    name: group.name,
    cells: [cell(group.limits.find((limit) => limit.window === '5h')), cell(group.limits.find((limit) => limit.window === 'week'))],
    extra: group.limits.filter((limit) => limit.window === 'other').map((limit) => `${limit.name ?? 'Other limit'} ${limit.used_percent === null ? `${limit.left} left` : `${Math.round(limit.used_percent)}% used`}`).join(' · ') || null,
    problem: null,
    readAt: at,
    stale: stale(at, now),
  }));
}

function antigravityGroup({ antigravity, linked, now }: OverviewInput): OverviewGroup | null {
  const rows = [...(antigravity ? antigravityRows(antigravity, now, null) : []), ...(linked ?? []).flatMap((machine) => (machine.antigravity ? antigravityRows(machine.antigravity, now, machine) : []))];
  return rows.length > 0 ? { tool: 'antigravity', name: 'Antigravity', columns: ANTIGRAVITY_COLUMNS, rows, line: null } : null;
}

const OPENCODE_COLUMNS = ['5 hours', 'Week', 'Month'];

/** Go's three windows on one row, then a row per monthly budget its workspace sets: OpenCode reports no balance. */
function openCodeRows({ read, at }: Timed<InboxOpenCodeUsage>, now: number, machine: LinkedUsage | null, running: RunningAgents): OverviewRow[] {
  // Signed out of OpenCode Console: OpenCode may use other providers, with no account to show.
  if (read.state === 'missing' || read.state === 'signed_out') return [];
  const on = machine?.id ?? 'self';
  // A linked machine's clock is its own: its reading is as old as its answer here.
  const readAt = read.state === 'signed_in' ? (machine ? at : Date.parse(read.read_at)) : null;
  const base = { name: 'Main', plan: null, note: machine ? `on ${machine.name}` : null, computer: machine?.name ?? null, cells: [], extra: null, problem: null, readAt, stale: stale(readAt, now), agents: 0 };
  const agents = running.get(on)?.opencode ?? 0;
  const main = { ...base, key: `opencode:${on}:main`, agents };
  if (read.state === 'unknown') return [{ ...main, problem: { text: 'Couldn’t read usage just now' } }];
  const budgets = read.budgets.map((budget, index): OverviewRow => ({
    ...base,
    key: `opencode:${on}:budget:${index + 1}`,
    name: openCodeBudgetName(budget),
    cells: [null, null, meter(openCodeBudgetPercent(budget), budget.resets_at, now, budget.spent >= budget.limit)],
    extra: openCodeBudgetSpend(budget),
    agents: read.go || index > 0 ? 0 : agents,
  }));
  if (!read.go) return budgets.length > 0 ? budgets : [{ ...main, problem: { text: 'Pay as you go, no limit set.' } }];
  const cell = (window: '5h' | 'week' | 'month'): OverviewCell => {
    const limit = read.limits.find((l) => l.window === window);
    return limit ? meter(limit.used_percent, limit.resets_at, now, limit.limited) : { none: 'Not reported' };
  };
  return [{ ...main, plan: 'Go', cells: [cell('5h'), cell('week'), cell('month')] }, ...budgets];
}

function openCodeGroup({ opencode, linked, now }: OverviewInput, running: RunningAgents): OverviewGroup | null {
  const rows = [...(opencode ? openCodeRows(opencode, now, null, running) : []), ...(linked ?? []).flatMap((machine) => (machine.opencode ? openCodeRows(machine.opencode, now, machine, running) : []))];
  return rows.length > 0 ? { tool: 'opencode', name: 'OpenCode', columns: OPENCODE_COLUMNS, rows, line: null } : null;
}

/** What each machine's Pi sessions run on now, by machine (`self`: this Inbox), from the agents list: a linked machine's too. */
export function piRuns(groups: readonly InboxAgentsGroup[] | null, self: string | null = null): PiRuns[] {
  return (groups ?? []).map((group) => ({ machine: machineOf(group, self), runs: group.agents.flatMap((agent) => (agent.host === 'pi' && agent.state !== 'ended' && agent.runs_on ? [agent.runs_on] : [])) })).filter(({ runs }) => runs.length > 0);
}
export interface PiRuns {
  machine: string | null;
  runs: InboxRunsOn[];
}

/** Pi has no plan of its own: a row per plan or provider its sessions run on now, saying whose limit that is. Never a figure, so nothing is counted twice. */
function piGroup({ pi, machines }: OverviewInput): OverviewGroup | null {
  const rows = (pi ?? []).flatMap(({ machine, runs }) => {
    const name = machine === null ? null : (machines.find(({ id }) => id === machine)?.name ?? 'another computer');
    return piPlansOf(runs).map((plan): OverviewRow => ({ key: `pi:${machine ?? 'self'}:${plan.name}`, name: plan.name, plan: null, note: name && `on ${name}`, computer: name ?? null, cells: [], extra: null, problem: { text: `${plan.text}.` }, readAt: null, stale: false, agents: plan.agents }));
  });
  return rows.length > 0 ? { tool: 'pi', name: 'Pi', columns: [], rows, line: null } : null;
}

export interface OverviewInput {
  claude: Timed<AccountsView> | null;
  machines: MachineAccounts[];
  machinesAt: number;
  /** Codex's Main on this computer. */
  codex: Timed<InboxCodexAccount> | null;
  /** Codex accounts added here. */
  codexAdded?: Timed<InboxCodexAccountRow[]> | null;
  opencode: Timed<InboxOpenCodeUsage> | null;
  antigravity?: Timed<InboxAntigravityUsage> | null;
  linked?: LinkedUsage[];
  pi?: PiRuns[];
  running?: RunningAgents;
  now: number;
}

export function overviewGroups(input: OverviewInput): OverviewGroup[] {
  const running = input.running ?? new Map();
  return [claudeGroup(input.claude, input.machines, input.machinesAt, input.now, running), codexGroup(input, running), antigravityGroup(input), openCodeGroup(input, running), piGroup(input)].filter((group): group is OverviewGroup => group !== null);
}

// An old reading, or a limit reset since, is no warning.
/**
 * The fullest limit of any account read in the last 15 minutes, the one that stops an agent first: the sidebar's Usage
 * icon. A limit at 90% or more (or refused) wins over any below it.
 */
export function overviewFullest(groups: readonly OverviewGroup[]): { tool: OverviewTool; pct: number; high: boolean } | null {
  let top: { tool: OverviewTool; pct: number; high: boolean } | null = null;
  for (const group of groups) {
    for (const row of group.rows) {
      if (row.stale) continue;
      for (const cell of [...row.cells, ...(row.scoped ?? []).map(s => s.meter)]) {
        if (!cell || 'none' in cell || cell.expired) continue;
        if (!top || (cell.high && !top.high) || (cell.high === top.high && cell.pct > top.pct)) top = { tool: group.tool, pct: cell.pct, high: cell.high };
      }
    }
  }
  return top;
}

/** The fullest limit at 90% or more; null below. */
export function overviewNearLimit(groups: OverviewGroup[]): { tool: OverviewTool; pct: number } | null {
  const top = overviewFullest(groups);
  return top?.high ? { tool: top.tool, pct: top.pct } : null;
}
