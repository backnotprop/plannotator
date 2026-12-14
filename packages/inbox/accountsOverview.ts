/**
 * The Accounts overview (the person, 2026-12-14: "click it and just see an overview of all my accounts"): every
 * account of every tool, one group per tool, one row per account, what is used of each limit and when it resets.
 * This file turns the reads into those rows; components/AccountsPage.tsx draws them.
 *
 * Never stale without saying so: every row knows when it was read. A row read more than `STALE_AFTER_MS` ago says how
 * long ago; a limit whose reset time has passed since the reading shows "Refresh needed", never its old figure.
 *
 * The reads: Claude Code through Settings → Accounts' read (`useAccounts`, this computer and each linked machine),
 * Codex through its account line (`GET /api/inbox/codex/account`), OpenCode through its usage read
 * (`GET /api/inbox/opencode/usage`). Figures are used, not left (approval "accounts-page", 2026-11-01).
 */
import type { InboxAccount, InboxCodexAccount, InboxOpenCodeUsage, InboxUsageWindow } from '@plannotator/core/inbox-types';
import { clockTime, monthDay, weekdayName } from '@plannotator/core/inbox-format';
import type { AccountsView, MachineAccounts } from './useAccounts';
import { rowName } from './components/Accounts';

export type OverviewTool = 'claude-code' | 'codex' | 'opencode';

/** At this much used, a limit turns amber and its row's figure shows in the sidebar (the Accounts page's point). */
export const OVERVIEW_HIGH_PCT = 90;
/** Past this, a row says how old its reading is. */
export const STALE_AFTER_MS = 15 * 60_000;

/** One limit in its column. */
export interface OverviewMeter {
  pct: number;
  /** ISO time, or null when the tool did not say. */
  resetsAt: string | null;
  /** At `OVERVIEW_HIGH_PCT` or more, or refused now: amber. */
  high: boolean;
  /** Its reset time has passed since the reading: the figure is gone, and the cell says "Refresh needed". */
  expired: boolean;
}

/** A column with nothing in it for this row: the tool did not report that limit. */
export type OverviewCell = OverviewMeter | { none: string };

export interface OverviewRow {
  key: string;
  name: string;
  /** "Max 20x", "Plus", "Go"; null when the tool did not say. */
  plan: string | null;
  /** Quiet words under the name: "on Mac mini", "API key". */
  note: string | null;
  /** One cell per group column, in order. Empty when `problem` stands in for them. */
  cells: OverviewCell[];
  /** Limits beyond the columns, already worded: "Fable 33%". */
  extra: string | null;
  /** Why it has no figures: words, and what to run when there is one thing to do. */
  problem: { text: string; command?: string } | null;
  /** When this reading was taken (epoch ms); null with no reading. */
  readAt: number | null;
  /** Read more than `STALE_AFTER_MS` ago. */
  stale: boolean;
}

export interface OverviewGroup {
  tool: OverviewTool;
  name: string;
  columns: string[];
  rows: OverviewRow[];
  /** One line in place of rows: why this tool's accounts can't be read here. */
  line: string | null;
}

/** A tool's read, and when its answer came (epoch ms). */
export interface Timed<T> {
  read: T;
  at: number;
}

const isPast = (iso: string | null, now: number) => iso !== null && Date.parse(iso) <= now;

function meter(pct: number, resetsAt: string | null, now: number, refused = false): OverviewMeter {
  const shown = Math.max(0, Math.min(100, Math.round(pct)));
  return { pct: shown, resetsAt, high: refused || shown >= OVERVIEW_HIGH_PCT, expired: isPast(resetsAt, now) };
}

const stale = (readAt: number | null, now: number) => readAt !== null && now - readAt > STALE_AFTER_MS;

/** When a limit resets, in the person's own clock: a time today, a weekday this week, else a date. */
export function resetText(at: string | null, now = new Date()): string | null {
  const when = at ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime())) return null;
  const time = clockTime(when);
  if (when.toDateString() === now.toDateString()) return time;
  if (when.getTime() - now.getTime() < 6 * 86_400_000) return `${weekdayName(when)} ${time}`;
  return monthDay(when);
}

/** How long ago a reading was taken, as a row says it: "12 min ago", "3 h ago", "2 days ago". */
export function ageText(readAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - readAt) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

// ── Claude Code ──

const CLAUDE_COLUMNS = ['5 hours', 'Week'];

function claudeRow(accounts: InboxAccount[], account: InboxAccount, answeredAt: number, now: number, machine: { id: string; name: string } | null): OverviewRow {
  const { label, number } = rowName(accounts, account);
  const name = number === null ? label : `${label} #${number}`;
  const key = `claude-code:${machine?.id ?? 'self'}:${account.number}`;
  const readAt = account.usageAgeSeconds === null ? answeredAt : answeredAt - account.usageAgeSeconds * 1000;
  const base = { key, name, plan: null, note: machine ? `on ${machine.name}` : null, extra: null, readAt, stale: stale(readAt, now) };
  if (account.usageStatus === 'api_key') return { ...base, note: [base.note, 'API key'].filter(Boolean).join(' · '), cells: [], problem: null };
  if (account.usageStatus === 'relogin_required') return { ...base, cells: [], problem: { text: 'Login expired', command: 'claude /login' } };
  const usage = account.usage;
  if (!usage) return { ...base, readAt: null, stale: false, cells: [], problem: { text: 'No reading yet' } };
  const cell = (window: InboxUsageWindow | null): OverviewCell => (window ? meter(window.pct, window.resetsAt, now) : { none: 'Not reported' });
  const extra = usage.scoped.map((window) => `${window.name} ${Math.round(window.pct)}%`).join(' · ') || null;
  return { ...base, cells: [cell(usage.fiveHour), cell(usage.sevenDay)], extra, problem: null };
}

const CLAUDE_FAILED = 'Claude Code’s usage could not be read just now.';

function claudeGroup(self: Timed<AccountsView> | null, machines: MachineAccounts[], machinesAt: number, now: number): OverviewGroup | null {
  const rows: OverviewRow[] = [];
  let line: string | null = null;
  const view = self?.read ?? null;
  if (view?.state === 'accounts') rows.push(...view.accounts.map((account) => claudeRow(view.accounts, account, self!.at, now, null)));
  // No install prompt here: the Claude rows move to the Inbox's own read (one folder per account) when it lands.
  else if (view?.state === 'not_installed') line = 'Claude Code usage isn’t read yet.';
  else if (view?.state === 'failed' || view?.state === 'unreachable') line = CLAUDE_FAILED;
  for (const machine of machines) {
    if (machine.read?.state !== 'accounts') continue;
    const accounts = machine.read.accounts;
    rows.push(...accounts.map((account) => claudeRow(accounts, account, machinesAt, now, machine)));
  }
  if (rows.length === 0 && line === null) return null;
  return { tool: 'claude-code', name: 'Claude Code', columns: CLAUDE_COLUMNS, rows, line: rows.length > 0 ? null : line };
}

// ── Codex ──

const CODEX_COLUMNS = ['5 hours', 'Week'];

function codexGroup(codex: Timed<InboxCodexAccount> | null, now: number): OverviewGroup | null {
  if (!codex) return null;
  const { read, at } = codex;
  const base = { key: 'codex:self:main', name: 'Main', plan: null, note: null, extra: null, readAt: at, stale: stale(at, now) };
  let row: OverviewRow;
  if (read.state === 'missing') return null;
  if (read.state === 'signed_out') row = { ...base, readAt: null, stale: false, cells: [], problem: { text: 'Not signed in', command: 'codex login' } };
  else if (read.state === 'unknown') row = { ...base, readAt: null, stale: false, cells: [], problem: { text: 'Couldn’t read usage just now' } };
  else if (read.kind === 'api_key') row = { ...base, note: 'API key', cells: [], problem: null };
  else {
    const plan = read.plan?.replace(/^ChatGPT /, '') ?? null;
    const limits = read.limits ?? [];
    // A limit Codex gives no length for is the 5-hour one first, the weekly one second (codexAccount.ts reads it so).
    const lengthOf = (mins: number | null, index: number) => mins ?? (index === 0 ? 300 : 10080);
    const cell = (mins: number): OverviewCell => {
      const limit = limits.find((l, i) => lengthOf(l.window_mins, i) === mins);
      return limit ? meter(limit.used_percent, limit.resets_at, now) : { none: plan ? `Not reported on ${plan}` : 'Not reported' };
    };
    row = { ...base, plan, cells: [cell(300), cell(10080)], problem: null };
  }
  return { tool: 'codex', name: 'Codex', columns: CODEX_COLUMNS, rows: [row], line: null };
}

// ── OpenCode ──

const OPENCODE_COLUMNS = ['5 hours', 'Week', 'Month'];

function openCodeGroup(opencode: Timed<InboxOpenCodeUsage> | null, now: number): OverviewGroup | null {
  if (!opencode) return null;
  const { read } = opencode;
  // No Console login: OpenCode may use other providers, and has no account to show here.
  if (read.state === 'missing' || read.state === 'signed_out') return null;
  const base = { key: 'opencode:self:main', name: 'Main', note: null, extra: null };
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
  /** When the linked machines' reads last answered (epoch ms). */
  machinesAt: number;
  codex: Timed<InboxCodexAccount> | null;
  opencode: Timed<InboxOpenCodeUsage> | null;
  now: number;
}

/** Every tool with something to show, Claude Code, then Codex, then OpenCode. */
export function overviewGroups(input: OverviewInput): OverviewGroup[] {
  return [claudeGroup(input.claude, input.machines, input.machinesAt, input.now), codexGroup(input.codex, input.now), openCodeGroup(input.opencode, input.now)].filter((group): group is OverviewGroup => group !== null);
}

/** The highest figure of any limit not expired, for the sidebar row: shown there only at `OVERVIEW_HIGH_PCT` or more. */
export function overviewNearLimit(groups: OverviewGroup[]): { tool: OverviewTool; pct: number } | null {
  let top: { tool: OverviewTool; pct: number } | null = null;
  for (const group of groups) {
    for (const row of group.rows) {
      for (const cell of row.cells) {
        if ('none' in cell || cell.expired || !cell.high) continue;
        if (!top || cell.pct > top.pct) top = { tool: group.tool, pct: cell.pct };
      }
    }
  }
  return top;
}
