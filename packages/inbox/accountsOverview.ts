// Figures are used, not left (approval "accounts-page", 2026-11-01). A limit whose reset has passed shows no figure.
import type { InboxAccount, InboxAgentsGroup, InboxCodexAccount, InboxCodexAccountRow, InboxOpenCodeUsage, InboxUsageWindow } from '@plannotator/core/inbox-types';
import { clockTime, monthDay, weekdayName } from '@plannotator/core/inbox-format';
import type { AccountsView, MachineAccounts } from './useAccounts';
import { rowName } from './components/Accounts';

export type OverviewTool = 'claude-code' | 'codex' | 'opencode';

export const OVERVIEW_HIGH_PCT = 90;
export const STALE_AFTER_MS = 15 * 60_000;

export interface OverviewMeter {
  pct: number;
  resetsAt: string | null;
  high: boolean;
  expired: boolean;
}

export type OverviewCell = OverviewMeter | { none: string };

export interface OverviewRow {
  key: string;
  name: string;
  plan: string | null;
  note: string | null;
  cells: OverviewCell[];
  extra: string | null;
  problem: { text: string; command?: string } | null;
  readAt: number | null;
  stale: boolean;
  /** Agents not ended on it. Every Claude Code session on a machine shares its one login, so they count on the account in use. */
  agents: number;
  /** An account added in its own folder (experimental.accounts): what Remove takes, here or on a linked machine. */
  removable?: { id: string; machine: string | null } | null;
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

export function runningAgents(groups: readonly InboxAgentsGroup[] | null): RunningAgents {
  const out = new Map<string, Partial<Record<OverviewTool, number>>>();
  for (const group of groups ?? []) {
    const counts = out.get(group.machine ?? 'self') ?? {};
    for (const agent of group.agents) {
      if (agent.state === 'ended' || (agent.host !== 'claude-code' && agent.host !== 'codex' && agent.host !== 'opencode')) continue;
      counts[agent.host] = (counts[agent.host] ?? 0) + 1;
    }
    out.set(group.machine ?? 'self', counts);
  }
  return out;
}

const isPast = (iso: string | null, now: number) => iso !== null && Date.parse(iso) <= now;

function meter(pct: number, resetsAt: string | null, now: number, refused = false): OverviewMeter {
  const shown = Math.max(0, Math.min(100, Math.round(pct)));
  return { pct: shown, resetsAt, high: refused || shown >= OVERVIEW_HIGH_PCT, expired: isPast(resetsAt, now) };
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
  const { label, number } = rowName(accounts, account);
  const name = number === null ? label : `${label} #${number}`;
  const key = `claude-code:${machine?.id ?? 'self'}:${account.number}`;
  const readAt = account.usageAgeSeconds === null ? answeredAt : answeredAt - account.usageAgeSeconds * 1000;
  const agents = account.active ? (running.get(machine?.id ?? 'self')?.['claude-code'] ?? 0) : 0;
  const plan = account.plan ? account.plan.charAt(0).toUpperCase() + account.plan.slice(1) : null;
  const removable = account.id ? { id: account.id, machine: machine?.id ?? null } : null;
  const base = { key, name, plan, note: machine ? `on ${machine.name}` : null, extra: null, readAt, stale: stale(readAt, now), agents, removable };
  if (account.usageStatus === 'api_key') return { ...base, note: [base.note, 'API key'].filter(Boolean).join(' · '), cells: [], problem: null };
  if (account.usageStatus === 'relogin_required') return { ...base, cells: [], problem: { text: 'Login expired', command: 'claude /login' } };
  const usage = account.usage;
  if (!usage) return { ...base, readAt: null, stale: false, cells: [], problem: { text: 'No reading yet' } };
  const cell = (window: InboxUsageWindow | null): OverviewCell => (window ? meter(window.pct, window.resetsAt, now) : { none: 'Not reported' });
  const extra = usage.scoped.map((window) => `${window.name} ${Math.round(window.pct)}%`).join(' · ') || null;
  return { ...base, cells: [cell(usage.fiveHour), cell(usage.sevenDay)], extra, problem: null };
}

const CLAUDE_FAILED = 'Claude Code’s usage could not be read just now.';

function claudeGroup(self: Timed<AccountsView> | null, machines: MachineAccounts[], machinesAt: number, now: number, running: RunningAgents): OverviewGroup | null {
  const rows: OverviewRow[] = [];
  let line: string | null = null;
  const view = self?.read ?? null;
  if (view?.state === 'accounts') rows.push(...view.accounts.map((account) => claudeRow(view.accounts, account, self!.at, now, null, running)));
  // `off` (experimental.accounts): nothing is read, and nothing is said of it.
  else if (view?.state === 'not_installed') line = 'Claude Code wasn’t found on this computer.';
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

/** A linked machine's Codex accounts, as last answered. */
export interface MachineCodex {
  id: string;
  name: string;
  accounts: Timed<InboxCodexAccountRow[]>;
}

function codexRow({ number, name, id, account: read }: InboxCodexAccountRow, at: number, now: number, machine: MachineCodex | null, running: RunningAgents): OverviewRow | null {
  if (read.state === 'missing') return null;
  const on = machine?.id ?? 'self';
  const base: OverviewRow = {
    key: `codex:${on}:${number}`,
    name,
    plan: null,
    note: machine ? `on ${machine.name}` : null,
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
  if (read.kind === 'api_key') return { ...base, note: [base.note, 'API key'].filter(Boolean).join(' · ') };
  const plan = read.plan?.replace(/^ChatGPT /, '') ?? null;
  const limits = read.limits ?? [];
  const lengthOf = (mins: number | null, index: number) => mins ?? (index === 0 ? 300 : 10080);
  const cell = (mins: number): OverviewCell => {
    const limit = limits.find((l, i) => lengthOf(l.window_mins, i) === mins);
    return limit ? meter(limit.used_percent, limit.resets_at, now) : { none: plan ? `Not reported on ${plan}` : 'Not reported' };
  };
  return { ...base, plan, cells: [cell(300), cell(10080)] };
}

function codexGroup({ codex, codexAdded, codexMachines, now }: OverviewInput, running: RunningAgents): OverviewGroup | null {
  const rows = [
    ...(codex ? [codexRow({ number: 1, name: 'Main', account: codex.read }, codex.at, now, null, running)] : []),
    ...(codexAdded?.read ?? []).map((row) => codexRow(row, codexAdded!.at, now, null, running)),
    ...(codexMachines ?? []).flatMap((machine) => machine.accounts.read.map((row) => codexRow(row, machine.accounts.at, now, machine, running))),
  ].filter((row): row is OverviewRow => row !== null);
  return rows.length > 0 ? { tool: 'codex', name: 'Codex', columns: CODEX_COLUMNS, rows, line: null } : null;
}

const OPENCODE_COLUMNS = ['5 hours', 'Week', 'Month'];

function openCodeGroup(opencode: Timed<InboxOpenCodeUsage> | null, now: number, running: RunningAgents): OverviewGroup | null {
  if (!opencode) return null;
  const { read } = opencode;
  // Signed out of OpenCode Console: OpenCode may use other providers, with no account to show.
  if (read.state === 'missing' || read.state === 'signed_out') return null;
  const base = { key: 'opencode:self:main', name: 'Main', note: null, extra: null, agents: running.get('self')?.opencode ?? 0 };
  let row: OverviewRow;
  if (read.state === 'unknown') row = { ...base, plan: null, cells: [], problem: { text: 'Couldn’t read usage just now' }, readAt: null, stale: false };
  else {
    const readAt = Date.parse(read.read_at);
    const cell = (window: '5h' | 'week' | 'month'): OverviewCell => {
      const limit = read.limits.find((l) => l.window === window);
      return limit ? meter(limit.used_percent, limit.resets_at, now, limit.limited) : { none: 'Not reported' };
    };
    row = read.go
      ? { ...base, plan: 'Go', cells: [cell('5h'), cell('week'), cell('month')], problem: null, readAt, stale: stale(readAt, now) }
      : { ...base, plan: null, note: 'OpenCode Console, no Go plan', cells: [], problem: null, readAt, stale: stale(readAt, now) };
  }
  return { tool: 'opencode', name: 'OpenCode', columns: OPENCODE_COLUMNS, rows: [row], line: null };
}

export interface OverviewInput {
  claude: Timed<AccountsView> | null;
  machines: MachineAccounts[];
  machinesAt: number;
  /** Codex's Main on this computer. */
  codex: Timed<InboxCodexAccount> | null;
  /** Those added here, and a linked machine's own (experimental.accounts). */
  codexAdded?: Timed<InboxCodexAccountRow[]> | null;
  codexMachines?: MachineCodex[];
  opencode: Timed<InboxOpenCodeUsage> | null;
  running?: RunningAgents;
  now: number;
}

export function overviewGroups(input: OverviewInput): OverviewGroup[] {
  const running = input.running ?? new Map();
  return [claudeGroup(input.claude, input.machines, input.machinesAt, input.now, running), codexGroup(input, running), openCodeGroup(input.opencode, input.now, running)].filter((group): group is OverviewGroup => group !== null);
}

// An old reading, or a limit reset since, is no warning.
export function overviewNearLimit(groups: OverviewGroup[]): { tool: OverviewTool; pct: number } | null {
  let top: { tool: OverviewTool; pct: number } | null = null;
  for (const group of groups) {
    for (const row of group.rows) {
      if (row.stale) continue;
      for (const cell of row.cells) {
        if ('none' in cell || cell.expired || !cell.high) continue;
        if (!top || cell.pct > top.pct) top = { tool: group.tool, pct: cell.pct };
      }
    }
  }
  return top;
}
