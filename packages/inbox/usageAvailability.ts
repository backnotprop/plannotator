import type { OverviewGroup, OverviewMeter, OverviewRow } from './accountsOverview';

export interface UsageLimit {
  label: string;
  meter?: OverviewMeter;
  note?: string;
  scope?: string;
  spend?: string;
}
const order = ['At limit', 'Available', 'Shared limits', 'Needs attention', 'Other plans'] as const;
type Section = (typeof order)[number];

export interface UsageAccount {
  group: OverviewGroup;
  row: OverviewRow;
  limits: UsageLimit[];
  primary?: UsageLimit;
  section: Section;
}

/** An account can have several independent model families or budgets. Keep the scope on
 * its figure, so e.g. a full Opus window doesn't imply all of Claude Code has stopped. */
function limitsOf(group: OverviewGroup, row: OverviewRow): UsageLimit[] {
  const budget = group.tool === 'opencode' && row.extra;
  const scope = group.tool === 'antigravity' || budget ? row.name : undefined;
  const limits = row.cells.flatMap((cell, i): UsageLimit[] => {
    if (!cell) return [];
    const label = group.columns[i]!;
    const reading = 'none' in cell ? { note: cell.none } : { meter: cell };
    return [{ label, scope, ...reading, ...(budget ? { spend: budget } : {}) }];
  });
  for (const { name, meter } of row.scoped ?? []) limits.push({ label: 'Week', scope: name, meter });
  if (group.tool === 'antigravity' && row.extra) limits.push({ label: row.name, note: row.extra });
  return limits;
}

// A missing time wins a tie between full windows. There is no reliable return time in that case.
function rank({ meter }: UsageLimit) {
  if (!meter || meter.expired) return -1;
  if (!meter.limited) return meter.pct;
  return Date.parse(meter.resetsAt ?? '') || Infinity;
}

export function usageAccounts(groups: OverviewGroup[]): UsageAccount[] {
  const result: UsageAccount[] = [];
  for (const group of groups) {
    const accounts = new Map<string, UsageAccount>();
    for (const row of group.rows) {
      const key = group.tool === 'antigravity' || group.tool === 'opencode' ? row.key.split(':', 2).join(':') : row.key;
      let account = accounts.get(key);
      if (!account) {
        account = { group, row, limits: [], section: 'Other plans' };
        accounts.set(key, account);
      }
      account.limits.push(...limitsOf(group, row));
    }
    for (const account of accounts.values()) {
      const { row, limits } = account;
      for (const limit of limits) {
        if (!limit.meter || limit.meter.expired) continue;
        if (!account.primary || rank(limit) > rank(account.primary)) account.primary = limit;
      }
      if (group.tool === 'pi') account.section = 'Shared limits';
      else if (row.stale || (!account.primary && limits.some((l) => l.meter?.expired)) || (row.problem && row.readAt === null)) account.section = 'Needs attention';
      else if (account.primary) account.section = account.primary.meter!.limited ? 'At limit' : 'Available';
      result.push(account);
    }
  }
  return result.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section) || (b.primary?.meter?.pct ?? 0) - (a.primary?.meter?.pct ?? 0));
}
