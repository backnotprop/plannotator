/**
 * `plannotator inbox coordinator usage` (docs/agent-guides/inbox-coordinator.md): this computer's load now, and each
 * account's plan usage as the Inbox last read it for the Accounts page. Pure: it is given the readers' kept answers and starts no read. An
 * account's address is never passed on, only its name here.
 */
import type { InboxAccount, InboxAccountsRead, InboxAgent, InboxAntigravityUsage, InboxCodexAccount, InboxOpenCodeUsage, InboxRunsOn } from "@plannotator/core/inbox-types";
import { openCodeBudgetName, openCodeBudgetPercent, openCodeBudgetSpend } from "@plannotator/core/inbox-opencode-budget";
import { piPlansOf } from "@plannotator/core/inbox-pi-plan";
import { ageWords } from "./coordinator-view";

/**
 * A reading older than this is marked old, as the Accounts page says how old one is (accountsOverview.ts); `usage`
 * reads again from this age (packages/server/inbox-usage-refresh.ts).
 */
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
  antigravity: KeptUsage<InboxAntigravityUsage> | null;
}

export type CoordinatorUsageAgent = "claude-code" | "codex" | "opencode" | "antigravity" | "pi";

export interface CoordinatorUsageLimit {
  /** Null: the limit has reset since the reading, so its figure is no longer true. */
  used_percent: number | null;
  resets_at: string | null;
  reset_since_read: boolean;
  /** The plan refuses requests on it now, whatever its figure says (OpenCode Go). */
  refused?: true;
  /** How many are left, where the plan counts instead of giving a percentage (Antigravity). */
  left?: number;
  /** Dollars spent and allowed, for a budget (OpenCode Console). */
  spend?: string;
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
  /** Limit resets banked for the person, and when the first expires. Only the person uses one, in the Inbox window. */
  resets?: { available: number; use_by: string | null };
  /** Why there are no figures; null when there are. */
  no_figures: string | null;
}

/** This computer now (inbox-computer-load.ts). Null: could not be read. */
export interface ComputerLoad {
  memory_free_percent: number | null;
  /** The system's own word for it, where it has one (a Mac). */
  memory_pressure: "normal" | "high" | "critical" | null;
  /** Memory moved out to disk. A Mac low on memory swaps until it reads as free again, so this is said beside it. */
  swap_used_gb: number | null;
  /** The disk the person's home folder is on. Absent: from an Inbox that does not say. */
  disk?: { free_gb: number; total_gb: number } | null;
  /** The last minute's load, against the cores there are. */
  processor: { load: number; cores: number } | null;
}

/** The agents running on this computer, as this Inbox knows them. */
export interface ComputerAgents {
  open: number;
  /** A turn runs. */
  working: number;
  /** A thread of theirs waits on the person; whether a turn runs too is not known. */
  waiting: number;
  /** Their app says nothing about turns (Codex, T3 Code, …): they may be busy. */
  not_known: number;
}

/** The agents whose process runs here: not an ended one, a launch that stopped or failed, or one in the cloud. */
export function agentsRunningHere(agents: readonly InboxAgent[]): InboxAgent[] {
  return agents.filter((a) => {
    const run = a.launch?.run;
    const gone = run === "stopped" || run === "missing" || run === "clone_failed" || run === "clone_cancelled" || (run === "failed" && !a.launch?.turn_error);
    return a.live && a.state !== "ended" && !gone && !a.moved && !a.session.startsWith("cloud.");
  });
}

export function computerAgents(agents: readonly InboxAgent[]): ComputerAgents {
  const out: ComputerAgents = { open: 0, working: 0, waiting: 0, not_known: 0 };
  for (const a of agentsRunningHere(agents)) {
    const run = a.launch?.run;
    out.open++;
    if (a.state === "working" || run === "working" || run === "starting") out.working++;
    else if (a.turns_unknown) out.not_known++;
    else if (a.state === "waiting") out.waiting++;
  }
  return out;
}

/**
 * The line for the cloud agents connected here: each can be given work now, whether or not the linked accounts below
 * can start new ones. Null: none.
 */
export function cloudAgentsLine(agents: readonly InboxAgent[]): string | null {
  const n = agents.filter((a) => a.live && a.state !== "ended" && a.session.startsWith("cloud.")).length;
  return n === 0 ? null : `${n} cloud agent${n === 1 ? "" : "s"} connected, off this computer: \`agents\` lists ${n === 1 ? "it" : "them"}, \`send\` gives ${n === 1 ? "it" : "one"} work when the person has said so`;
}

export interface CoordinatorUsage {
  /** Null: not read. */
  computer: (ComputerLoad & { agents: ComputerAgents }) | null;
  /** The linked computers, each with its line; an agent can start there (`start --computer`). Absent: none linked. */
  linked?: { name: string; line: string; unread?: "away" | "needs_update"; load: ComputerLoad | null; agents: ComputerAgents | null }[];
  /** The connected cloud agents' line, then one per linked cloud account, in its own words: what room it has. Empty: none of either. */
  cloud: string[];
  accounts: CoordinatorUsageAccount[];
  /** Agent kinds with no reading at all. */
  not_read: CoordinatorUsageAgent[];
  /** The other kinds a coordinator starts: the Inbox has no reader of their plans, so none will ever show. */
  no_reader: string[];
}

/** Said, so a kind missing from the lines is not taken for one with room. */
const NO_READER = ["Pi", "Oh My Pi", "Mistral Vibe"];

const NAMES: Record<CoordinatorUsageAgent, string> = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity", pi: "Pi" };

const iso = (ms: number) => new Date(ms).toISOString();

function limit(pct: number, resetsAt: string | null, now: number): CoordinatorUsageLimit {
  const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  const known = Number.isFinite(at);
  const past = known && at <= now;
  return { used_percent: past ? null : Math.max(0, Math.min(100, Math.round(pct))), resets_at: known ? iso(at) : null, reset_since_read: past };
}

/** A personal Claude organization is named after its address ("a@b.c's Organization"): such a name is not shown. */
const accountName = (a: InboxAccount) => [a.alias, a.organizationName].find((name) => name && !name.includes("@")) ?? `Account ${a.number}`;

/** Two accounts of one name are told apart by their number. */
const toldApart = (accounts: readonly InboxAccount[], a: InboxAccount) => (accounts.filter((b) => accountName(b) === accountName(a)).length > 1 ? `${accountName(a)} #${a.number}` : accountName(a));

/** Why a Claude account has no figures to trust, or null when it has: an expired login's kept figures are not room. */
function noClaudeFigures(a: InboxAccount): string | null {
  if (a.usageStatus === "api_key") return "API key, no plan limits";
  if (a.usageStatus === "no_credentials" || a.usageStatus === "relogin_required") return "not signed in";
  if (a.usage) return null;
  if (a.usageStatus === "ok") return "no limits reported";
  return a.usageStatus === null && a.usageError === null ? "not read yet" : "could not be read";
}

export function coordinatorUsage(reads: CoordinatorUsageReads, computer: CoordinatorUsage["computer"], cloud: string[], now: number, piRuns: readonly InboxRunsOn[] = []): CoordinatorUsage {
  const accounts: CoordinatorUsageAccount[] = [];
  const not_read: CoordinatorUsageAgent[] = [];
  const base = (agent: CoordinatorUsageAgent, account: string, at: number | null): CoordinatorUsageAccount => ({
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

  const { claude, codex, opencode, antigravity } = reads;
  // `not_installed` here is the reader's own tool missing, not Claude Code: nothing was read.
  if (!claude || claude.read.state === "not_installed" || claude.read.state === "off") not_read.push("claude-code");
  else if (claude.read.state === "failed") accounts.push({ ...base("claude-code", "Main", claude.at), no_figures: "could not be read" });
  else {
    for (const a of claude.read.accounts) {
      const at = a.usageAgeSeconds === null ? (a.usage ? claude.at : null) : claude.at - a.usageAgeSeconds * 1000;
      const row = { ...base("claude-code", toldApart(claude.read.accounts, a), at), plan: a.plan ?? null, in_use: a.active, no_figures: noClaudeFigures(a) };
      if (a.usage && row.no_figures === null) {
        row.five_hour = a.usage.fiveHour && limit(a.usage.fiveHour.pct, a.usage.fiveHour.resetsAt, now);
        row.week = a.usage.sevenDay && limit(a.usage.sevenDay.pct, a.usage.sevenDay.resetsAt, now);
        row.other = a.usage.scoped.map((w) => ({ name: `${w.name} week`, ...limit(w.pct, w.resetsAt, now) }));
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
      if (codex.read.resets) row.resets = codex.read.resets;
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
    if (!opencode.read.go && opencode.read.budgets.length === 0) row.no_figures = "pay as you go, no limit set";
    if (opencode.read.go) {
      row.plan = "Go";
      for (const l of opencode.read.limits) {
        const at = limit(l.used_percent, l.resets_at, now);
        const read: CoordinatorUsageLimit = l.limited && !at.reset_since_read ? { ...at, refused: true } : at;
        if (l.window === "5h") row.five_hour = read;
        else if (l.window === "week") row.week = read;
        else row.other.push({ name: "month", ...read });
      }
    }
    for (const b of opencode.read.budgets) {
      const read = limit(openCodeBudgetPercent(b), b.resets_at, now);
      row.other.push({ name: openCodeBudgetName(b), ...read, spend: openCodeBudgetSpend(b), ...(b.spent >= b.limit && !read.reset_since_read ? { refused: true as const } : {}) });
    }
    accounts.push(row);
  }
  if (!antigravity) not_read.push("antigravity");
  else if (antigravity.read.state === "unknown") accounts.push({ ...base("antigravity", "Main", antigravity.at), no_figures: "could not be read" });
  else if (antigravity.read.state === "old") accounts.push({ ...base("antigravity", "Main", null), no_figures: "update Antigravity to see its limits" });
  // It may still run on an API key, billed per use. The page shows nothing for it; here, silence could read as room.
  else if (antigravity.read.state === "signed_out") accounts.push({ ...base("antigravity", "Main", antigravity.at), no_figures: "not signed in with Google, no plan limits" });
  else if (antigravity.read.state === "read") {
    if (antigravity.read.groups.length === 0) accounts.push({ ...base("antigravity", "Main", antigravity.at), no_figures: "this plan reports no limits" });
    // One sign-in: each row is a group of models with limits of its own.
    for (const group of antigravity.read.groups) {
      const row = base("antigravity", group.name, antigravity.at);
      for (const l of group.limits) {
        const read: CoordinatorUsageLimit = l.used_percent === null ? { used_percent: null, resets_at: l.resets_at, reset_since_read: false, left: l.left ?? 0 } : limit(l.used_percent, l.resets_at, now);
        if (l.window === "5h") row.five_hour = read;
        else if (l.window === "week") row.week = read;
        else row.other.push({ name: l.name ?? "other limit", ...read });
      }
      accounts.push(row);
    }
  }
  // Pi has no plan of its own: whose limit its sessions here use up, with no figure, so nothing is counted twice.
  const pi = piPlansOf(piRuns);
  for (const plan of pi) accounts.push({ ...base("pi", plan.name, null), no_figures: plan.text.charAt(0).toLowerCase() + plan.text.slice(1) });
  return { computer, cloud, accounts, not_read, no_reader: NO_READER.filter((name) => name !== NAMES.pi || pi.length === 0) };
}

/** Less free than this and a checkout with its packages, or a build, may fill it. */
const DISK_LOW_GB = 10;

/** How busy one computer is, a part each. */
export function computerFigures({ memory_free_percent: free, memory_pressure: pressure, swap_used_gb: swap, disk, processor, agents }: NonNullable<CoordinatorUsage["computer"]>): string[] {
  const memory = free === null && pressure === null ? "memory not read" : [free !== null && `memory ${free}% free`, pressure && `${free === null ? "memory " : ""}pressure ${pressure}`].filter(Boolean).join(", ");
  const doing = [`${agents.working} working`, agents.waiting > 0 && `${agents.waiting} waiting on the person`, agents.not_known > 0 && `${agents.not_known} may be working (their app does not say)`].filter(Boolean).join(", ");
  const open = `${agents.open} agent${agents.open === 1 ? "" : "s"} open${agents.open > 0 ? `: ${doing}` : ""}`;
  const room = disk && `disk ${disk.free_gb} GB free of ${disk.total_gb}${disk.free_gb < DISK_LOW_GB ? ", nearly full" : ""}`;
  return [memory, swap !== null && swap > 0 && `swap ${swap} GB used`, room, processor ? `processor load ${processor.load} on ${processor.cores} cores` : "processor load not read", open].filter((part): part is string => !!part);
}

/** The lines the command prints: this computer, the cloud accounts, one per plan account, then the kinds not read. */
export function coordinatorUsageText(usage: CoordinatorUsage, now: number): string {
  const words = (name: string, l: CoordinatorUsageLimit | null) => {
    if (!l) return `${name} not reported`;
    if (l.left !== undefined) return `${name} ${l.left} left`;
    if (l.used_percent === null) return `${name} reset since this reading`;
    return `${name} ${l.used_percent}% used${l.spend ? ` (${l.spend})` : ""}${l.refused ? ", at its limit now" : ""}${l.resets_at ? `, resets in ${ageWords(Date.parse(l.resets_at) - now)} (${l.resets_at.slice(0, 16)}Z)` : ""}`;
  };
  const lines = usage.accounts.map((a) => {
    const several = usage.accounts.some((b) => b.agent === a.agent && !b.in_use);
    const head = `${NAMES[a.agent]} · ${a.account}${a.plan ? ` (${a.plan})` : ""}${several && a.in_use ? " [new agents use this one]" : ""}`;
    const figures = a.no_figures ? [a.no_figures] : [...(a.five_hour || a.week || a.other.length === 0 ? [words("5 hours", a.five_hour), words("week", a.week)] : []), ...a.other.map((l) => words(l.name, l))];
    const read = a.read_at ? `read ${ageWords(now - Date.parse(a.read_at))} ago${a.old ? " (old: it may have changed)" : ""}` : null;
    const banked = a.resets ? `${a.resets.available} limit ${a.resets.available === 1 ? "reset" : "resets"} banked${a.resets.use_by ? `, first expires ${a.resets.use_by.slice(0, 10)}` : ""} (only the person can use one, on the Usage page or in the stopped thread)` : null;
    return [head, ...figures, banked, read].filter(Boolean).join(" · ");
  });
  lines.unshift(...(usage.computer ? [["This computer", ...computerFigures(usage.computer)].join(" · ")] : []), ...(usage.linked ?? []).map((one) => one.line), ...usage.cloud);
  if (usage.not_read.length > 0) lines.push(`Plan usage not read: ${usage.not_read.map((agent) => NAMES[agent]).join(", ")}.`);
  lines.push(`No plan figures for ${usage.no_reader.join(", ")}: the Inbox can't read them.`);
  return lines.join("\n");
}
