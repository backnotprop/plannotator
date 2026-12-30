/**
 * Antigravity's plan usage, read-only, for the Usage page and a coordinator's `usage`
 * (`GET /api/inbox/accounts/antigravity`). Antigravity itself is asked: `agy usage --json`, its own command for an
 * account's quota. The launch host runs it (`usageRun`, inbox-launch-antigravity.ts).
 *
 * What must stay true here:
 *  - It never starts a model or a sign-in. `agy usage` does neither: signed out, with a sign-in it can't use, or with no
 *    network it exits 1 ("Please sign in") and opens no browser (checked on 1.5.31 with made-up sign-ins). An `agy` from
 *    before that command (`ANTIGRAVITY_USAGE_MIN_VERSION`) is never asked: `agy -p /usage` could spend a model turn.
 *  - Plannotator never reads, copies, stores or moves Antigravity's sign-in. `agy` reads its own, and may renew it inside
 *    that run, so a run is never killed for being slow (inbox-usage-reader.ts).
 *  - Named fields only: a group's name, and each limit's figure and reset. Never `agy`'s own text.
 */
import type { InboxAntigravityGroup, InboxAntigravityLimit, InboxAntigravityUsage, InboxMachineAntigravityUsage } from "@plannotator/core/inbox-types";
import type { AgentRunResult } from "./inbox-agents";
import { keptUsageReader, USAGE_HARD_LIMIT_MS, type KeptUsageReader } from "./inbox-usage-reader";

/** The first `agy` with `agy usage`. */
export const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";
/** `agy`'s error text goes with its answer (`2>&1`): a run left to finish keeps only stdout, and "Please sign in" is on stderr. */
export const ANTIGRAVITY_USAGE_ARGV = (agy: string): string[] => ["/bin/sh", "-c", 'exec "$0" usage --json 2>&1', agy];
/** A read never updates the person's `agy` (it takes `true`, not `1`). */
export const ANTIGRAVITY_USAGE_ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" } as const;

const GROUPS_MAX = 20;
const LIMITS_MAX = 20;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const label = (value: unknown): string | null => {
  const text = typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim() : "";
  return text && text.length <= 60 ? text : null;
};
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** A count `agy` reports: a whole number, also as text (a protobuf int64 in JSON). */
function countOf(value: unknown): number | null {
  const count = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return finite(count) && count >= 0 ? Math.floor(count) : null;
}

/** `agy` gives 1970 (or year 1) for a limit whose window has not started. */
function resetOf(value: unknown): string | null {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : null;
}

function limitOf(bucket: unknown): InboxAntigravityLimit | null {
  // Disabled: not metered, so "0% used" would be room that is not there.
  if (!isRecord(bucket) || bucket.disabled === true) return null;
  const { remaining_fraction: fraction, window } = bucket;
  const used_percent = finite(fraction) ? Math.max(0, Math.min(100, Math.round((1 - fraction) * 100))) : null;
  const left = used_percent === null ? countOf(bucket.remaining_amount) : null;
  // No figure at all ("quota info unavailable"): nothing to show.
  if (used_percent === null && left === null) return null;
  return { window: window === "5h" ? "5h" : window === "weekly" ? "week" : "other", name: label(bucket.name), used_percent, left, resets_at: resetOf(bucket.reset_time) };
}

/** What a run printed, as the answer. */
export function antigravityUsageOf(output: string): InboxAntigravityUsage {
  let answer: unknown = null;
  for (const text of [output, ...output.split("\n").reverse()]) {
    if (!text.trimStart().startsWith("{")) continue;
    try {
      answer = JSON.parse(text);
      break;
    } catch {
      // Not the answer: a line of something else.
    }
  }
  const command = isRecord(answer) && answer.status === "SUCCESS" && isRecord(answer.command) ? answer.command : null;
  const groups = command?.name === "usage" && isRecord(command.data) && Array.isArray(command.data.groups) ? command.data.groups : null;
  if (!groups) return { state: /please sign in/i.test(output) ? "signed_out" : "unknown" };
  return {
    state: "read",
    groups: groups.slice(0, GROUPS_MAX).flatMap((group): InboxAntigravityGroup[] => {
      const limits = isRecord(group) && Array.isArray(group.buckets) ? group.buckets.slice(0, LIMITS_MAX).flatMap((bucket) => limitOf(bucket) ?? []) : [];
      return limits.length > 0 ? [{ name: label((group as Record<string, unknown>).name) ?? "Models", limits }] : [];
    }),
  };
}

export type InboxAntigravityUsageReader = KeptUsageReader<InboxAntigravityUsage>;

/** `run`: the launch host's `usageRun`: `old` for an `agy` without the command, null when there is none here. */
export function createInboxAntigravityUsage(options: { run: (hardLimitMs: number) => Promise<AgentRunResult | "old" | null> | null; now?: () => number; waitMs?: number }): InboxAntigravityUsageReader {
  return keptUsageReader<InboxAntigravityUsage>({
    readOnce: async () => {
      const result = await options.run(USAGE_HARD_LIMIT_MS);
      if (!result) return { state: "missing" };
      if (result === "old") return { state: "old" };
      return result.timedOut ? { state: "unknown" } : antigravityUsageOf(result.stdout);
    },
    failed: { state: "unknown" },
    isFailed: (usage) => usage.state === "unknown",
    now: options.now,
    waitMs: options.waitMs,
  });
}

/** A linked machine's answer, picked by name here too: it may be older, newer or hostile. A shape this build can't read is a version apart. */
export function parsePeerAntigravityUsage(value: unknown): InboxMachineAntigravityUsage {
  if (!isRecord(value)) return { state: "needs_update" };
  if (value.state === "signed_out" || value.state === "old" || value.state === "missing" || value.state === "unknown") return { state: value.state };
  if (value.state !== "read" || !Array.isArray(value.groups)) return { state: "needs_update" };
  const groups = value.groups.slice(0, GROUPS_MAX).map((group): InboxAntigravityGroup | null => {
    const name = isRecord(group) ? label(group.name) : null;
    if (!isRecord(group) || !name || !Array.isArray(group.limits)) return null;
    const limits = group.limits.slice(0, LIMITS_MAX).map((limit): InboxAntigravityLimit | null => {
      if (!isRecord(limit) || (limit.window !== "5h" && limit.window !== "week" && limit.window !== "other")) return null;
      const used_percent = finite(limit.used_percent) ? Math.max(0, Math.min(100, limit.used_percent)) : null;
      const left = used_percent === null ? countOf(limit.left) : null;
      return used_percent === null && left === null ? null : { window: limit.window, name: label(limit.name), used_percent, left, resets_at: resetOf(limit.resets_at) };
    });
    return limits.some((limit) => limit === null) ? null : { name, limits: limits as InboxAntigravityLimit[] };
  });
  return groups.some((group) => group === null) ? { state: "needs_update" } : { state: "read", groups: groups as InboxAntigravityGroup[] };
}
