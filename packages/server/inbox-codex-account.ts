/**
 * Codex's account, read-only, for Settings → Agents' Codex row (`GET /api/inbox/codex/account`): signed in or not,
 * with ChatGPT (which plan) or an API key, and the ChatGPT plan's usage limits. Codex itself is asked, the way voice
 * asks it (inbox-voice.ts): a short-lived `codex app-server`, `account/read` (local: Codex's cached login), then for a
 * ChatGPT login `account/rateLimits/read` (a call to ChatGPT, 5 s at most), and Codex stops.
 *
 * What must stay true here:
 *  - A banked reset is used only by `useReset`, for the person's press (inbox.ts checks that), never by a read, a
 *    retry or an agent. One key per reset, kept on disk until Codex says what became of it, so a double press, a lost
 *    answer or a restart asks for the same one again and can never use two.
 *  - Plannotator never reads, stores or moves credentials, and never signs anyone in or out: a person who is not
 *    signed in is shown `codex login` to run themselves.
 *  - Named fields only: the plan word, the signed-in address, each window's used percent, its length and reset time.
 *    Never an account or workspace id, or Codex's own text.
 *  - Read only when a window asks, on the Accounts overview's timing (packages/inbox/useOverview.tsx), or a
 *    coordinator's `usage` does (inbox-usage-refresh.ts), one run at a time, and an answer serves for 30 s, a
 *    failure's too. Nothing polls here.
 *  - A limits read that is slow is not killed while Codex may be renewing its login inside it: the asker waits 5 s,
 *    Codex goes on until it answers (`LIMITS_HARD_MS` at most), and no other run starts meanwhile.
 *  - Usage does not need Codex connected to the Inbox: launch's `tool_off` (no Inbox MCP entry) reads all the same.
 *  - Launch's own check (inbox-launch-codex.ts `available()`) also reads it, with a reader of its own, when
 *    `codex login status` says signed out: a provider that needs no OpenAI account still starts.
 */
import { CodexAppServerProcess } from "@plannotator/ai/providers/codex-app-server";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inboxAccountEmail, inboxResetWorthIt, type InboxCodexAccount, type InboxCodexAccountRow, type InboxCodexLimit, type InboxLimitReset, type InboxLimitResets, type InboxMachineCodexAccountsRead } from "@plannotator/core/inbox-types";
import { writeAgentFileAtomic } from "./agent-files";
import { FOLDER_ID } from "./inbox-account-folders";
import { codexHome, type AgentEnvironment } from "./inbox-agents";
import { codexCliCandidates } from "./inbox-codex-wake";

/** Codex's start and its account answer. */
const CODEX_MS = 10_000;
/** The limits read goes to ChatGPT: never a long wait for Settings. */
const LIMITS_MS = 5_000;
/** Last resort for one that is truly stuck. */
const LIMITS_HARD_MS = 120_000;
/** How long one answer serves every window. */
export const CODEX_ACCOUNT_TTL_MS = 30_000;
/** The person waits for a reset this long; Codex goes on past it, and the next press joins it or asks again with its key. */
const RESET_WAIT_MS = 25_000;
/** After one was used, no other for this long: Codex's own count may lag behind it, and a second window's press would use two. */
const RESET_HOLD_MS = 30_000;
/** An account answer is a few KB: a longer line is a broken `codex`. */
const LINE_MAX = 1024 * 1024;

const PLANS: Record<string, string> = {
  free: "ChatGPT Free",
  go: "ChatGPT Go",
  plus: "ChatGPT Plus",
  pro: "ChatGPT Pro",
  prolite: "ChatGPT Pro",
  promax: "ChatGPT Pro",
  team: "ChatGPT Business",
  business: "ChatGPT Business",
  self_serve_business_prolite: "ChatGPT Business",
  self_serve_business_usage_based: "ChatGPT Business",
  enterprise: "ChatGPT Enterprise",
  ent26: "ChatGPT Enterprise",
  enterprise_cbp_automation: "ChatGPT Enterprise",
  enterprise_cbp_usage_based: "ChatGPT Enterprise",
  edu: "ChatGPT Edu",
  edu_plus: "ChatGPT Edu",
  edu_pro: "ChatGPT Edu",
};

/** A plan as the person reads it ("ChatGPT Plus"); "ChatGPT" for one this build does not know. */
export function codexPlanName(plan: unknown): string {
  return typeof plan === "string" && Object.hasOwn(PLANS, plan) ? PLANS[plan]! : "ChatGPT";
}

/** One rate-limit window by name: a used percent that is a finite number, else null (never 0 for a window not reported). */
function limitOf(window: unknown): InboxCodexLimit | null {
  if (!window || typeof window !== "object") return null;
  const { usedPercent, windowDurationMins, resetsAt } = window as Record<string, unknown>;
  if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) return null;
  return {
    used_percent: Math.max(0, Math.min(100, Math.round(usedPercent))),
    window_mins: typeof windowDurationMins === "number" && Number.isFinite(windowDurationMins) && windowDurationMins > 0 ? Math.round(windowDurationMins) : null,
    resets_at: typeof resetsAt === "number" && Number.isFinite(resetsAt) ? new Date(resetsAt * 1000).toISOString() : null,
  };
}

/** `account/rateLimits/read`'s Codex limits (its `codex` entry first, as T3 Code reads it) and the plan it names. */
export function codexLimitsOf(result: unknown): { limits: InboxCodexLimit[]; plan: string | null } {
  const read = (result ?? {}) as { rateLimits?: unknown; rateLimitsByLimitId?: unknown };
  const byId = read.rateLimitsByLimitId && typeof read.rateLimitsByLimitId === "object" ? (read.rateLimitsByLimitId as Record<string, unknown>).codex : undefined;
  const snapshot = (byId ?? read.rateLimits ?? {}) as { primary?: unknown; secondary?: unknown; planType?: unknown };
  const limits = [limitOf(snapshot.primary), limitOf(snapshot.secondary)].filter((limit): limit is InboxCodexLimit => limit !== null);
  return { limits, plan: typeof snapshot.planType === "string" ? snapshot.planType : null };
}

/** The resets banked, and the one that expires first: the one a press uses. A kind of reset this build does not know is never picked. */
export function codexResetsOf(result: unknown): { resets: InboxLimitResets; credit: string | null } | null {
  const summary = (result as { rateLimitResetCredits?: unknown } | null)?.rateLimitResetCredits as { availableCount?: unknown; credits?: unknown } | null | undefined;
  const available = typeof summary?.availableCount === "number" && Number.isSafeInteger(summary.availableCount) && summary.availableCount > 0 ? summary.availableCount : 0;
  if (!summary || available === 0) return null;
  const usable = (Array.isArray(summary.credits) ? summary.credits : [])
    .filter((credit): credit is { id: string; expiresAt?: unknown } => credit?.status === "available" && credit.resetType === "codexRateLimits" && typeof credit.id === "string")
    .map(({ id, expiresAt }) => ({ id, at: typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt * 1000 : null }))
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const first = usable[0];
  return { resets: { available, use_by: first?.at ? new Date(first.at).toISOString() : null }, credit: first?.id ?? null };
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** A linked machine's Codex account as this build knows it, named fields only; null when it is not one. */
export function peerCodexAccount(value: unknown): InboxCodexAccount | null {
  if (!record(value)) return null;
  if (value.state === "signed_out" || value.state === "missing" || value.state === "unknown") return { state: value.state };
  if (value.state !== "signed_in" || (value.kind !== "chatgpt" && value.kind !== "api_key" && value.kind !== "other")) return null;
  const time = (at: unknown) => (typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : null);
  const limits = Array.isArray(value.limits)
    ? value.limits.slice(0, 8).flatMap((limit): InboxCodexLimit[] =>
        record(limit) && typeof limit.used_percent === "number" && Number.isFinite(limit.used_percent)
          ? [{ used_percent: Math.max(0, Math.min(100, limit.used_percent)), window_mins: typeof limit.window_mins === "number" && limit.window_mins > 0 ? limit.window_mins : null, resets_at: time(limit.resets_at) }]
          : [],
      )
    : null;
  const resets = record(value.resets) && Number.isSafeInteger(value.resets.available) && (value.resets.available as number) > 0 ? { resets: { available: value.resets.available as number, use_by: time(value.resets.use_by) } } : {};
  const email = value.kind === "chatgpt" ? inboxAccountEmail(value.email) : null;
  return { state: "signed_in", kind: value.kind, plan: typeof value.plan === "string" ? value.plan.replace(/\p{Cc}/gu, " ").slice(0, 80) : null, limits, ...resets, ...(email ? { email } : {}), ...(Number.isSafeInteger(value.waiting_agents) && (value.waiting_agents as number) >= 0 ? { waiting_agents: value.waiting_agents as number } : {}) };
}

export function parsePeerCodexAccounts(value: unknown): InboxMachineCodexAccountsRead {
  if (!record(value) || value.state !== "accounts" || !Array.isArray(value.accounts)) return { state: "needs_update" };
  const accounts: InboxCodexAccountRow[] = [];
  for (const row of value.accounts.slice(0, 50)) {
    const account = record(row) ? peerCodexAccount(row.account) : null;
    if (!record(row) || !account || typeof row.name !== "string" || !Number.isInteger(row.number)) return { state: "needs_update" };
    accounts.push({ number: row.number as number, name: row.name.replace(/\p{Cc}/gu, " ").slice(0, 80), ...(typeof row.id === "string" && FOLDER_ID.test(row.id) ? { id: row.id } : {}), account });
  }
  return { state: "accounts", accounts };
}

const PEER_OUTCOMES: readonly InboxLimitReset["outcome"][] = ["reset", "already_used", "nothing_to_reset", "none_left", "changed", "not_sure", "old", "failed"];
/** A linked machine's word on a reset pressed here; one this build does not know is not taken for a reset that was not used. */
export function parsePeerReset(value: unknown): InboxLimitReset {
  const outcome = PEER_OUTCOMES.find((known) => known === (value as { outcome?: unknown } | null)?.outcome) ?? "not_sure";
  return { outcome, account: peerCodexAccount((value as { account?: unknown } | null)?.account) };
}

/** What Codex says became of a reset asked for. */
const CONSUMED: ReadonlyMap<unknown, InboxLimitReset["outcome"]> = new Map([["reset", "reset"], ["alreadyRedeemed", "already_used"], ["nothingToReset", "nothing_to_reset"], ["noCredit", "none_left"]]);

/** `account/read`'s answer as the row's state (no limits yet). */
export function codexAccountOf(result: unknown): InboxCodexAccount {
  const read = (result ?? {}) as { account?: unknown; requiresOpenaiAuth?: unknown };
  const account = read.account as { type?: unknown; planType?: unknown; email?: unknown } | null | undefined;
  if (!account) return read.requiresOpenaiAuth === false ? { state: "signed_in", kind: "other", plan: null, limits: null } : { state: "signed_out" };
  if (account.type === "chatgpt") {
    const email = inboxAccountEmail(account.email);
    return { state: "signed_in", kind: "chatgpt", plan: codexPlanName(account.planType), limits: null, ...(email ? { email } : {}) };
  }
  if (account.type === "apiKey") return { state: "signed_in", kind: "api_key", plan: null, limits: null };
  return { state: "signed_in", kind: "other", plan: null, limits: null };
}

export interface InboxCodexAccountReader {
  read(): Promise<InboxCodexAccount>;
  /** The last answer that did not fail, else the kept one, and when it came; starts nothing. */
  last(): { at: number; read: InboxCodexAccount } | null;
  /** When it last read, failed or not. */
  readAt(): number | null;
  /**
   * The person's press: uses one banked reset. `seen`: how many the window showed; any other number now is `changed`,
   * so a press on an old picture, or a second one, uses nothing.
   */
  useReset(seen: number): Promise<InboxLimitReset>;
  stop(): void;
}

/**
 * `environment`: the env a launch finds `codex` and its home on (read again for each run). `ready`: launch's own check
 * for Codex (New message's), asked first: a Codex not found or too old is never run here, and a check that says signed
 * out is the answer without running Codex. A Codex the Inbox is only not connected to (`tool_off`) is read.
 */
export function createInboxCodexAccount(options: {
  environment: () => AgentEnvironment;
  ready?: () => Promise<{ ok: true } | { ok: false; code?: string }> | null;
  dataDir: string;
  extraClis?: readonly string[];
  /** Use the launcher's argv resolver when this read is a launch prerequisite. */
  launchArgv?: (path: string, args: string[]) => string[];
  now?: () => number;
  /** Tests: the wait for the limits (`LIMITS_MS`). */
  limitsMs?: number;
  /** Tests: the person's wait for a reset (`RESET_WAIT_MS`), and the pause between two reads after one. */
  resetWaitMs?: number;
  resetReadGapMs?: number;
}): InboxCodexAccountReader {
  const now = options.now ?? Date.now;
  const running = new Set<CodexAppServerProcess>();
  let kept: { at: number; account: InboxCodexAccount } | null = null;
  /** The newest answer that did not fail: a failed read later does not take its figures away from `last()`. */
  let good: { at: number; account: InboxCodexAccount } | null = null;
  const keep = (account: InboxCodexAccount) => {
    kept = { at: now(), account };
    if (account.state !== "unknown" && !(account.state === "signed_in" && account.kind === "chatgpt" && account.limits === null)) good = kept;
  };
  /** A slow limits read nobody waits for any more, until Codex has answered it. */
  let finishing: Promise<void> | null = null;

  type SignedIn = Extract<InboxCodexAccount, { state: "signed_in" }>;
  const withLimitsOf = (account: SignedIn, answer: unknown): SignedIn => {
    const { limits, plan } = codexLimitsOf(answer);
    const banked = codexResetsOf(answer);
    // The limits' plan is fresher than the login's cached one.
    return { ...account, plan: plan ? codexPlanName(plan) : account.plan, limits, ...(banked ? { resets: banked.resets } : {}) };
  };

  /** Launch's answer, as far as an account read cares: the Inbox's own MCP entry is no part of reading usage. */
  const readable = async (): Promise<{ ok: boolean; code?: string }> => {
    if (!options.ready) return { ok: true };
    const ready: { ok: boolean; code?: string } = (await options.ready()) ?? { ok: false };
    return ready.code === "tool_off" ? { ok: true } : ready;
  };

  const readOnce = async (): Promise<InboxCodexAccount> => {
    const ready = await readable();
    if (!ready.ok) return ready.code === "signed_out" ? { state: "signed_out" } : ready.code === "missing" ? { state: "missing" } : { state: "unknown" };
    const environment = options.environment();
    /** Codex's config and login are read from the home it runs with, never one the Inbox was not given. */
    const codexEnv = { ...environment.env, CODEX_HOME: codexHome(environment) };
    const path = codexCliCandidates(environment, options.extraClis)[0];
    if (!path) return { state: "missing" };
    const codex = new CodexAppServerProcess(LINE_MAX, options.launchArgv);
    running.add(codex);
    const end = () => {
      running.delete(codex);
      codex.kill();
    };
    try {
      await codex.start(path, options.dataDir, CODEX_MS, codexEnv);
      const account = codexAccountOf(await codex.sendAndWait({ method: "account/read", params: {} }, CODEX_MS));
      if (account.state !== "signed_in" || account.kind !== "chatgpt") return account;
      const withLimits = codex.sendAndWait({ method: "account/rateLimits/read", params: {} }, LIMITS_HARD_MS).then((answer): InboxCodexAccount => {
        return withLimitsOf(account, answer);
      }, () => account);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((done) => {
        timer = setTimeout(() => done(null), options.limitsMs ?? LIMITS_MS);
      });
      const read = await Promise.race([withLimits, late]).finally(() => clearTimeout(timer));
      if (read) return read;
      finishing = withLimits.then(keep).finally(() => {
        finishing = null;
        end();
      });
      return account;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "missing" } : { state: "unknown" };
    } finally {
      if (!finishing) end();
    }
  };

  /** The reset asked for and not yet settled, by the Codex home it is for: its key is used again until Codex says what became of it. */
  const pendingFile = (home: string) => join(options.dataDir, "inbox", "codex-resets", `${createHash("sha256").update(home).digest("hex").slice(0, 24)}.json`);
  const pendingOf = (home: string): { key: string; credit: string | null; available: number } | null => {
    try {
      const kept = JSON.parse(readFileSync(pendingFile(home), "utf8")) as { key?: unknown; credit?: unknown; available?: unknown };
      return typeof kept.key === "string" && kept.key ? { key: kept.key, credit: typeof kept.credit === "string" ? kept.credit : null, available: Number(kept.available) || 0 } : null;
    } catch {
      return null;
    }
  };
  let usedAt = Number.NEGATIVE_INFINITY;

  const useOnce = async (seen: number): Promise<InboxLimitReset> => {
    // Never two Codexes on one login that may be renewed: a read going ends first.
    await reading?.catch(() => {});
    await finishing?.catch(() => {});
    if (!(await readable()).ok) return { outcome: "failed", account: null };
    const environment = options.environment();
    const home = codexHome(environment);
    const path = codexCliCandidates(environment, options.extraClis)[0];
    if (!path) return { outcome: "failed", account: null };
    const codex = new CodexAppServerProcess(LINE_MAX);
    running.add(codex);
    /** Once the reset is asked for, whatever goes wrong after may have used it. */
    let asked = false;
    try {
      await codex.start(path, options.dataDir, CODEX_MS, { ...environment.env, CODEX_HOME: home });
      const account = codexAccountOf(await codex.sendAndWait({ method: "account/read", params: {} }, CODEX_MS));
      if (account.state !== "signed_in" || account.kind !== "chatgpt") return { outcome: "failed", account };
      const limitsNow = async () => {
        const answer = await codex.sendAndWait({ method: "account/rateLimits/read", params: {} }, LIMITS_HARD_MS);
        return { account: withLimitsOf(account, answer), banked: codexResetsOf(answer) };
      };
      const before = await limitsNow();
      const answer = (outcome: InboxLimitReset["outcome"], now = before.account): InboxLimitReset => {
        keep(now);
        return { outcome, account: now };
      };
      const settled = () => rmSync(pendingFile(home), { force: true });
      const left = before.banked?.resets.available ?? 0;
      const worthIt = inboxResetWorthIt(before.account.limits, Date.now());
      let pending = pendingOf(home);
      if (pending && !worthIt) {
        // The earlier press: gone through when there is one fewer now. Else it waits, unused, for a limit to win back.
        if (left >= pending.available) return answer("nothing_to_reset");
        settled();
        return answer("already_used");
      }
      if (!pending) {
        if (!before.banked) return answer("none_left");
        if (left !== seen || now() - usedAt < RESET_HOLD_MS) return answer("changed");
        if (!worthIt) return answer("nothing_to_reset");
        pending = { key: randomUUID(), credit: before.banked.credit, available: left };
        // On the disk before it is asked for: a crash between the two asks again with the same key.
        writeAgentFileAtomic(pendingFile(home), JSON.stringify(pending), 0o600, true, true);
      }
      asked = true;
      let said: unknown;
      try {
        said = ((await codex.sendAndWait({ method: "account/rateLimitResetCredit/consume", params: { idempotencyKey: pending.key, ...(pending.credit ? { creditId: pending.credit } : {}) } }, LIMITS_HARD_MS)) as { outcome?: unknown } | null)?.outcome;
      } catch (error) {
        // A Codex that does not know the request used nothing.
        if (!/unknown (method|variant)|method not found/i.test(error instanceof Error ? error.message : "")) throw error;
        settled();
        return answer("old");
      }
      const outcome = CONSUMED.get(said);
      if (!outcome) return { outcome: "not_sure", account: null };
      settled();
      // No credit, with some still banked: the one it was for has expired.
      if (outcome === "none_left") return answer(left > 0 ? "changed" : "none_left");
      if (outcome === "nothing_to_reset") return answer(outcome);
      usedAt = now();
      // ChatGPT's figures may come a moment after its word: read until they show it.
      let after: Awaited<ReturnType<typeof limitsNow>> | null = null;
      for (let i = 0; i < 4; i++) {
        if (i > 0) await new Promise((done) => setTimeout(done, options.resetReadGapMs ?? 1_000));
        after = await limitsNow().catch(() => after);
        if (outcome === "already_used" || (after && !inboxResetWorthIt(after.account.limits, Date.now()))) break;
      }
      if (!after) {
        // Used, and not read since: the old figures are no longer true, so the next read asks Codex.
        kept = good = null;
        return { outcome, account: null };
      }
      return answer(outcome, after.account);
    } catch {
      return { outcome: asked ? "not_sure" : "failed", account: null };
    } finally {
      running.delete(codex);
      codex.kill();
    }
  };

  let reading: Promise<InboxCodexAccount> | null = null;
  let resetting: Promise<InboxLimitReset> | null = null;
  return {
    useReset(seen) {
      // A second press while one runs is the same press.
      resetting ??= useOnce(seen).finally(() => {
        resetting = null;
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<InboxLimitReset>((done) => {
        timer = setTimeout(() => done({ outcome: "not_sure", account: null }), options.resetWaitMs ?? RESET_WAIT_MS);
      });
      return Promise.race([resetting, late]).finally(() => clearTimeout(timer));
    },
    read() {
      // No second Codex beside a reset under way; what it reads after is kept.
      if (resetting) return kept ? Promise.resolve(kept.account) : resetting.then((used) => used.account ?? { state: "unknown" });
      if (kept && (finishing || (now() - kept.at < CODEX_ACCOUNT_TTL_MS && now() >= kept.at))) return Promise.resolve(kept.account);
      reading ??= readOnce()
        .then((account) => {
          keep(account);
          return account;
        })
        .finally(() => {
          reading = null;
        });
      return reading;
    },
    last: () => {
      const answer = good ?? kept;
      return answer && { at: answer.at, read: answer.account };
    },
    readAt: () => kept?.at ?? null,
    stop() {
      for (const codex of running) codex.kill(true);
      running.clear();
    },
  };
}
