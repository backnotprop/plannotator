/**
 * `plannotator inbox coordinator usage` (docs/agent-guides/inbox-coordinator.md): each account's plan usage as the
 * Inbox last read it for the Accounts page. Pure: it is given the readers' kept answers and starts no read. An
 * account's address is never passed on, only its name here.
 */
import type { InboxAccountsRead, InboxCodexAccount, InboxOpenCodeUsage } from "@plannotator/core/inbox-types";
import { ageWords } from "./coordinator-view";

/** A reading older than this is marked old, as the Accounts page says how old one is (accountsOverview.ts). */
export const COORDINATOR_USAGE_OLD_MS = 15 * 60_000;

/** A reader's kept answer and when it was read (ms); null: nothing was read since the Inbox started. */
export interface KeptUsage<T> {
  read: T;
  at: number;
}

export interface CoordinatorUsageReads {
  claude: KeptUsage<InboxAccountsRead> | null;
  codex: KeptUsage<InboxCodexAccount> | null;
  opencode: KeptUsage<InboxOpenCodeUsage> | null;
}

export type CoordinatorUsageAgent = "claude-code" | "codex" | "opencode";

export interface CoordinatorUsageLimit {
  /** Null: the limit has reset since the reading, so its figure is no longer true. */
  used_percent: number | null;
  resets_at: string | null;
  reset_since_read: boolean;
}

export interface CoordinatorUsageAccount {
  agent: CoordinatorUsageAgent;
  account: string;
  plan: string | null;
  /** The account a new agent of this kind runs on. */
  in_use: boolean;
  /** Null: not reported. */
  five_hour: CoordinatorUsageLimit | null;
  week: CoordinatorUsageLimit | null;
  /** Any other limit reported: one model's weekly limit, OpenCode's month. */
  other: (CoordinatorUsageLimit & { name: string })[];
  read_at: string | null;
  old: boolean;
  /** Why there are no figures; null when there are. */
  no_figures: string | null;
}

export interface CoordinatorUsage {
  accounts: CoordinatorUsageAccount[];
  /** Agent kinds with no reading at all. */
  not_read: CoordinatorUsageAgent[];
}

const NAMES: Record<CoordinatorUsageAgent, string> = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode" };

const iso = (ms: number) => new Date(ms).toISOString();

function limit(pct: number, resetsAt: string | null, now: number): CoordinatorUsageLimit {
  const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  const known = Number.isFinite(at);
  const past = known && at <= now;
  return { used_percent: past ? null : Math.max(0, Math.min(100, Math.round(pct))), resets_at: known ? iso(at) : null, reset_since_read: past };
}

export function coordinatorUsage(reads: CoordinatorUsageReads, now: number): CoordinatorUsage {
  const accounts: CoordinatorUsageAccount[] = [];
  const not_read: CoordinatorUsageAgent[] = [];
  const base = (agent: CoordinatorUsageAgent, account: string, at: number | null) => ({
    agent,
    account,
    plan: null as string | null,
    in_use: true,
    five_hour: null as CoordinatorUsageLimit | null,
    week: null as CoordinatorUsageLimit | null,
    other: [] as CoordinatorUsageAccount["other"],
    read_at: at === null ? null : iso(at),
    old: at !== null && now - at > COORDINATOR_USAGE_OLD_MS,
    no_figures: null as string | null,
  });

  const { claude, codex, opencode } = reads;
  // `not_installed` here is the reader's own tool missing, not Claude Code: nothing was read.
  if (!claude || claude.read.state === "not_installed") not_read.push("claude-code");
  else if (claude.read.state === "failed") accounts.push({ ...base("claude-code", "Main", claude.at), no_figures: "could not be read" });
  else {
    for (const a of claude.read.accounts) {
      const at = a.usageAgeSeconds === null ? (a.usage ? claude.at : null) : claude.at - a.usageAgeSeconds * 1000;
      const row = { ...base("claude-code", a.alias ?? a.organizationName ?? `Account ${a.number}`, at), plan: a.plan ?? null, in_use: a.active };
      if (a.usage) {
        row.five_hour = a.usage.fiveHour && limit(a.usage.fiveHour.pct, a.usage.fiveHour.resetsAt, now);
        row.week = a.usage.sevenDay && limit(a.usage.sevenDay.pct, a.usage.sevenDay.resetsAt, now);
        row.other = a.usage.scoped.map((w) => ({ name: `${w.name} week`, ...limit(w.pct, w.resetsAt, now) }));
      } else {
        row.no_figures =
          a.usageStatus === "api_key" ? "API key, no plan limits" : a.usageStatus === "no_credentials" || a.usageStatus === "relogin_required" ? "not signed in" : a.usageStatus === "ok" ? "no limits reported" : a.usageError === null ? "not read yet" : "could not be read";
      }
      accounts.push(row);
    }
  }

  if (!codex) not_read.push("codex");
  else if (codex.read.state !== "missing") {
    const row = base("codex", "Main", codex.at);
    if (codex.read.state === "signed_out") row.no_figures = "not signed in";
    else if (codex.read.state === "unknown") row.no_figures = "could not be read";
    else if (codex.read.kind === "api_key") row.no_figures = "API key, no plan limits";
    else {
      row.plan = codex.read.plan;
      // A window with no length: the first is the 5-hour one, the second the week's, as the page reads them.
      (codex.read.limits ?? []).forEach((l, i) => {
        const mins = l.window_mins ?? (i === 0 ? 300 : 10_080);
        const read = limit(l.used_percent, l.resets_at, now);
        if (mins === 300) row.five_hour = read;
        else if (mins === 10_080) row.week = read;
        else row.other.push({ name: mins % 1440 === 0 ? `${mins / 1440} days` : `${Math.round(mins / 60)} hours`, ...read });
      });
      if (codex.read.limits === null) row.no_figures = codex.read.kind === "chatgpt" ? "could not be read" : "no plan limits";
      else if (codex.read.limits.length === 0) row.no_figures = "no limits reported";
    }
    accounts.push(row);
  }

  if (!opencode) not_read.push("opencode");
  // Signed out of OpenCode Console: OpenCode may use other providers, with no account to show (as the page).
  else if (opencode.read.state === "unknown") accounts.push({ ...base("opencode", "Main", opencode.at), no_figures: "could not be read" });
  else if (opencode.read.state === "signed_in") {
    const row = base("opencode", "Main", Date.parse(opencode.read.read_at));
    if (!opencode.read.go) row.no_figures = "OpenCode Console, no Go plan";
    else {
      row.plan = "Go";
      for (const l of opencode.read.limits) {
        // Refused now is full, whatever the figure says.
        const read = limit(l.limited ? 100 : l.used_percent, l.resets_at, now);
        if (l.window === "5h") row.five_hour = read;
        else if (l.window === "week") row.week = read;
        else row.other.push({ name: "month", ...read });
      }
    }
    accounts.push(row);
  }
  return { accounts, not_read };
}

/** The lines the command prints: one per account, then the kinds not read. */
export function coordinatorUsageText(usage: CoordinatorUsage, now: number): string {
  const words = (name: string, l: CoordinatorUsageLimit | null) => {
    if (!l) return `${name} not reported`;
    if (l.used_percent === null) return `${name} reset since this reading`;
    return `${name} ${l.used_percent}% used${l.resets_at ? `, resets in ${ageWords(Date.parse(l.resets_at) - now)} (${l.resets_at.slice(0, 16)}Z)` : ""}`;
  };
  const lines = usage.accounts.map((a) => {
    const several = usage.accounts.filter((b) => b.agent === a.agent).length > 1;
    const head = `${NAMES[a.agent]} · ${a.account}${a.plan ? ` (${a.plan})` : ""}${several && a.in_use ? " [new agents use this one]" : ""}`;
    const figures = a.no_figures ? [a.no_figures] : [words("5 hours", a.five_hour), words("week", a.week), ...a.other.map((l) => words(l.name, l))];
    const read = a.read_at ? `read ${ageWords(now - Date.parse(a.read_at))} ago${a.old ? " (old: it may have changed)" : ""}` : null;
    return [head, ...figures, read].filter(Boolean).join(" · ");
  });
  if (usage.not_read.length > 0) lines.push(`Not read: ${usage.not_read.map((agent) => NAMES[agent]).join(", ")}.`);
  return lines.join("\n") || "No usage to show.";
}
