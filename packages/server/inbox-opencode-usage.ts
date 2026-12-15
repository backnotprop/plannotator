/**
 * OpenCode's usage, read-only, for Settings → Agents' OpenCode row and the Accounts overview
 * (`GET /api/inbox/opencode/usage`). OpenCode itself is asked: `opencode api --standalone GET
 * /api/experimental/usage/limits`, a private OpenCode server that answers the OpenCode Console workspace its login
 * is signed in to, with OpenCode Go's three windows when the workspace has Go, and exits. No model is asked. The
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
 *  - Named fields only: each Go window's used percent, whether Go refuses requests now, and when it resets. Never the
 *    workspace's id, name or usage address, a budget, or OpenCode's own text.
 *  - One run at a time, and an answer serves for `OPENCODE_USAGE_TTL_MS`, a failure's too. Nothing polls here.
 */
import type { InboxOpenCodeLimit, InboxOpenCodeUsage } from "@plannotator/core/inbox-types";
import type { AgentRunResult } from "./inbox-agents";

/** OpenCode's own usage route, asked of a private server; it answers for the folder it runs in. */
export const OPENCODE_USAGE_ARGS = ["api", "--standalone", "GET", "/api/experimental/usage/limits"] as const;
/** How long a person waits. OpenCode asks OpenCode Console behind this, for 15 s at most. */
export const OPENCODE_USAGE_WAIT_MS = 20_000;
/** Last resort for a run that is truly stuck; a slow login renewal ends long before this. */
export const OPENCODE_USAGE_HARD_LIMIT_MS = 120_000;
/** How long one answer serves every window, a failure's too. */
export const OPENCODE_USAGE_TTL_MS = 30_000;

const WINDOWS = [
  ["rolling", "5h"],
  ["weekly", "week"],
  ["monthly", "month"],
] as const;

function limitOf(meter: unknown, window: InboxOpenCodeLimit["window"]): InboxOpenCodeLimit | null {
  if (!meter || typeof meter !== "object") return null;
  const { percent, limited, resetsAt } = meter as Record<string, unknown>;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
  const at = typeof resetsAt === "number" && Number.isFinite(resetsAt) ? new Date(resetsAt) : null;
  return {
    window,
    used_percent: Math.max(0, Math.min(100, Math.round(percent))),
    limited: limited === true,
    resets_at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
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
  const go = (data as { go?: unknown }).go;
  if (go === undefined) return { state: "signed_in", go: false, limits: [], read_at: readAt.toISOString() };
  const limits = go && typeof go === "object" ? WINDOWS.map(([key, window]) => limitOf((go as Record<string, unknown>)[key], window)).filter((limit): limit is InboxOpenCodeLimit => limit !== null) : [];
  // A Go answer this build can't read is not "no Go plan".
  if (limits.length === 0) return { state: "unknown" };
  return { state: "signed_in", go: true, limits, read_at: readAt.toISOString() };
}

export interface InboxOpenCodeUsageReader {
  read(): Promise<InboxOpenCodeUsage>;
  /** The last answer that did not fail, else the kept one, and when it came; starts nothing. */
  last(): { at: number; read: InboxOpenCodeUsage } | null;
  /** When it last read, failed or not. */
  readAt(): number | null;
}

/**
 * `run`: runs OpenCode's usage route (the launch host's `usageRun`, `OPENCODE_USAGE_ARGS`), never killed before the
 * hard limit it is given; null when OpenCode 2 is not found here.
 */
export function createInboxOpenCodeUsage(options: {
  run: (hardLimitMs: number) => Promise<AgentRunResult | null> | null;
  now?: () => number;
  waitMs?: number;
}): InboxOpenCodeUsageReader {
  const now = options.now ?? Date.now;
  const waitMs = options.waitMs ?? OPENCODE_USAGE_WAIT_MS;

  const readOnce = async (): Promise<InboxOpenCodeUsage> => {
    const result = await options.run(OPENCODE_USAGE_HARD_LIMIT_MS);
    if (!result) return { state: "missing" };
    // OpenCode's `api` exits 1 on an error answer (measured, 2.3.2).
    if (result.exitCode !== 0 || result.timedOut) return { state: "unknown" };
    return openCodeUsageOf(result.stdout, new Date(now()));
  };

  let kept: { at: number; usage: InboxOpenCodeUsage } | null = null;
  let good: { at: number; usage: InboxOpenCodeUsage } | null = null;
  /** The run under way: a later ask joins it, also after an earlier one stopped waiting. */
  let running: Promise<InboxOpenCodeUsage> | null = null;
  return {
    read() {
      if (kept && now() - kept.at < OPENCODE_USAGE_TTL_MS && now() >= kept.at) return Promise.resolve(kept.usage);
      running ??= readOnce()
        .catch((): InboxOpenCodeUsage => ({ state: "unknown" }))
        .then((usage) => {
          kept = { at: now(), usage };
          if (usage.state !== "unknown") good = kept;
          return usage;
        })
        .finally(() => {
          running = null;
        });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<InboxOpenCodeUsage>((done) => {
        timer = setTimeout(() => done({ state: "unknown" }), waitMs);
      });
      return Promise.race([running, waited]).finally(() => clearTimeout(timer));
    },
    last: () => {
      const answer = good ?? kept;
      return answer && { at: answer.at, read: answer.usage };
    },
    readAt: () => kept?.at ?? null,
  };
}
