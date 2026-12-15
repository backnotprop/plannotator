/**
 * OpenCode's usage, read-only, for Settings → Agents' OpenCode row and the Accounts overview
 * (`GET /api/inbox/opencode/usage`). OpenCode itself is asked: `opencode api --standalone GET
 * /api/experimental/usage/limits`, a private OpenCode server that answers the OpenCode Console workspace its login
 * is signed in to, with OpenCode Go's three windows when the workspace has Go and every monthly budget it sets, and exits. No model is asked. The
 * launch host runs it (`usageRun`, inbox-launch-opencode.ts): the binary and env its model lists use, in the home
 * folder so no project's config or plugins load, never in the list reads' turn (the message box's models go first).
 *
 * What must stay true here:
 *  - Plannotator never reads, stores or moves credentials, and never signs anyone in or out. OpenCode reads its own
 *    login, and may renew it, inside that run.
 *  - So a run is never killed for being slow: the person waits `OPENCODE_USAGE_WAIT_MS`, the run goes on, and only
 *    one still going at `OPENCODE_USAGE_HARD_LIMIT_MS` is killed, as truly stuck (`runUntilExit`, the same rule as
 *    the Accounts page's Claude Code read). The Inbox stopping leaves it to finish.
 *  - `--standalone`, never OpenCode's background service: that service listens on one port for the whole computer,
 *    so a second OpenCode profile could never start its own, and a read must not lean on a server the person runs.
 *  - Named fields only: each Go window's used percent, whether Go refuses requests now, and when it resets; each budget's
 *    dollars, what it counts and when it resets. Never the workspace's id, name or usage address, or a budget's id.
 *    OpenCode does not report a balance, so none is shown.
 *  - One run at a time, and an answer serves for `OPENCODE_USAGE_TTL_MS`, a failure's too. Nothing polls here.
 */
import type { InboxMachineOpenCodeUsage, InboxOpenCodeBudget, InboxOpenCodeLimit, InboxOpenCodeUsage } from "@plannotator/core/inbox-types";
import type { AgentRunResult } from "./inbox-agents";
import { keptUsageReader, USAGE_HARD_LIMIT_MS, USAGE_TTL_MS, USAGE_WAIT_MS, type KeptUsageReader } from "./inbox-usage-reader";

/** OpenCode's own usage route, asked of a private server; it answers for the folder it runs in. */
export const OPENCODE_USAGE_ARGS = ["api", "--standalone", "GET", "/api/experimental/usage/limits"] as const;
/** How long a person waits. OpenCode asks OpenCode Console behind this, for 15 s at most. */
export const OPENCODE_USAGE_WAIT_MS = USAGE_WAIT_MS;
export const OPENCODE_USAGE_HARD_LIMIT_MS = USAGE_HARD_LIMIT_MS;
export const OPENCODE_USAGE_TTL_MS = USAGE_TTL_MS;

const WINDOWS = [
  ["rolling", "5h"],
  ["weekly", "week"],
  ["monthly", "month"],
] as const;

/** OpenCode's time (ms) as ISO, or an ISO time as it is. */
function isoOf(time: unknown): string | null {
  const at = typeof time === "number" || (typeof time === "string" && time.length <= 64) ? new Date(time) : null;
  return at && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
}

const BUDGETS_MAX = 20;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const word = (value: unknown): string | null => {
  const text = typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim() : "";
  return text && text.length <= 200 ? text : null;
};
const amount = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null);

const named = (names: string[]): string | null => (names.length === 0 ? null : names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`);

/** What a budget counts, as OpenCode's own page says it: by vendor, by price, or models picked one by one. */
function coversOf(budget: Record<string, unknown>): string | null {
  if (budget.coverage === "all") return null;
  const vendors = named((Array.isArray(budget.vendors) ? budget.vendors : []).flatMap((vendor) => word(vendor) ?? []));
  if (vendors) return vendors;
  const price = amount(budget.inputPriceAtLeast);
  if (price !== null) return `models from $${price} per 1M input tokens`;
  return named((Array.isArray(budget.models) ? budget.models : []).flatMap((model) => (isRecord(model) ? (word(model.name) ?? []) : []))) ?? "some models";
}

function budgetOf(budget: unknown): InboxOpenCodeBudget | null {
  if (!isRecord(budget)) return null;
  const limit = amount(budget.limit);
  const spent = amount(budget.spent);
  return limit === null || spent === null ? null : { shared: budget.shared === true, covers: coversOf(budget), per_model: budget.per === "model", limit, spent, resets_at: isoOf(budget.resetsAt) };
}

function limitOf(meter: unknown, window: InboxOpenCodeLimit["window"]): InboxOpenCodeLimit | null {
  if (!meter || typeof meter !== "object") return null;
  const { percent, limited, resetsAt } = meter as Record<string, unknown>;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
  return {
    window,
    used_percent: Math.max(0, Math.min(100, Math.round(percent))),
    limited: limited === true,
    resets_at: isoOf(resetsAt),
  };
}

/** `opencode api`'s answer as the row's state: `data` null is no Console login; a `go` with its windows is Go. */
export function openCodeUsageOf(stdout: string, readAt: Date): InboxOpenCodeUsage {
  let answer: unknown;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return { state: "unknown" };
  }
  if (!answer || typeof answer !== "object" || !("data" in answer)) return { state: "unknown" };
  const data = (answer as { data: unknown }).data;
  if (data === null) return { state: "signed_out" };
  if (!data || typeof data !== "object") return { state: "unknown" };
  const { go, budgets: set } = data as { go?: unknown; budgets?: unknown };
  const read = Array.isArray(set) ? set.slice(0, BUDGETS_MAX).map(budgetOf) : [null];
  const budgets = read.filter((budget): budget is InboxOpenCodeBudget => budget !== null);
  const read_at = readAt.toISOString();
  // Budgets this build can't read are not "no limit set".
  if (go === undefined) return budgets.length < read.length ? { state: "unknown" } : { state: "signed_in", go: false, limits: [], budgets, read_at };
  const limits = go && typeof go === "object" ? WINDOWS.map(([key, window]) => limitOf((go as Record<string, unknown>)[key], window)).filter((limit): limit is InboxOpenCodeLimit => limit !== null) : [];
  // A Go answer this build can't read is not "no Go plan".
  if (limits.length === 0) return { state: "unknown" };
  return { state: "signed_in", go: true, limits, budgets, read_at };
}

export type InboxOpenCodeUsageReader = KeptUsageReader<InboxOpenCodeUsage>;

/**
 * `run`: runs OpenCode's usage route (the launch host's `usageRun`, `OPENCODE_USAGE_ARGS`), never killed before the
 * hard limit it is given; null when OpenCode 2 is not found here.
 */
export function createInboxOpenCodeUsage(options: {
  run: (hardLimitMs: number) => Promise<AgentRunResult | "old" | null> | null;
  now?: () => number;
  waitMs?: number;
}): InboxOpenCodeUsageReader {
  const now = options.now ?? Date.now;
  const readOnce = async (): Promise<InboxOpenCodeUsage> => {
    const result = await options.run(OPENCODE_USAGE_HARD_LIMIT_MS);
    if (!result || result === "old") return { state: "missing" };
    // OpenCode's `api` exits 1 on an error answer (measured, 2.3.2).
    if (result.exitCode !== 0 || result.timedOut) return { state: "unknown" };
    return openCodeUsageOf(result.stdout, new Date(now()));
  };
  return keptUsageReader({ readOnce, failed: { state: "unknown" }, isFailed: (usage) => usage.state === "unknown", now, waitMs: options.waitMs ?? OPENCODE_USAGE_WAIT_MS, ttlMs: OPENCODE_USAGE_TTL_MS });
}

/** A linked machine's answer, picked by name here too: it may be older, newer or hostile. A shape this build can't read is a version apart. */
export function parsePeerOpenCodeUsage(value: unknown): InboxMachineOpenCodeUsage {
  if (!isRecord(value)) return { state: "needs_update" };
  if (value.state === "signed_out" || value.state === "missing" || value.state === "unknown") return { state: value.state };
  const read_at = isoOf(value.read_at);
  if (value.state !== "signed_in" || !Array.isArray(value.limits) || !Array.isArray(value.budgets) || !read_at) return { state: "needs_update" };
  const limits = value.limits.slice(0, WINDOWS.length).map((limit) => {
    const window = WINDOWS.find(([, name]) => isRecord(limit) && limit.window === name)?.[1];
    return window ? limitOf({ percent: limit.used_percent, limited: limit.limited, resetsAt: limit.resets_at }, window) : null;
  });
  const budgets = value.budgets.slice(0, BUDGETS_MAX).map((budget): InboxOpenCodeBudget | null => {
    const limit = isRecord(budget) ? amount(budget.limit) : null;
    const spent = isRecord(budget) ? amount(budget.spent) : null;
    return limit === null || spent === null ? null : { shared: budget.shared === true, covers: word(budget.covers), per_model: budget.per_model === true, limit, spent, resets_at: isoOf(budget.resets_at) };
  });
  if ([...limits, ...budgets].some((item) => item === null)) return { state: "needs_update" };
  return { state: "signed_in", go: value.go === true, limits: limits as InboxOpenCodeLimit[], budgets: budgets as InboxOpenCodeBudget[], read_at };
}
