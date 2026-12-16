/**
 * Settings → Accounts with `experimental.accounts` (one folder per account, docs/agent-guides/inbox-accounts.md):
 * each Claude Code login's usage, asked of Claude Code itself. Plannotator never reads, copies or stores a login.
 *
 * Main is the folder plain `claude` uses, read where it is and never changed. Each account added here has its own
 * folder, `<data dir>/accounts/claude/<id>`, listed in `<data dir>/inbox/accounts.json` (an id, a name, when it was
 * added; never a token).
 *
 * One read is one `claude -p` in stream-json with two control requests and no prompt: `initialize` (its `account`
 * says how the folder is signed in) and `get_usage` (the 5-hour and weekly windows). Its input closes at once and it
 * exits by itself. No model request is made. Claude Code may renew a login due for it and save the new one, so a run is
 * never killed for being slow: only one still going at `INBOX_ACCOUNTS_HARD_LIMIT_MS` is, as truly stuck. One run per
 * account at a time; an answer serves `INBOX_ACCOUNTS_CACHE_MS`, a failure's too.
 *
 * All of it only while `on` (`experimental.accounts`) says so: off, nothing here starts Claude Code or opens a file that
 * says who is signed in, whoever asks (a window, Refresh, a coordinator, a linked machine), and the answer is `off`.
 *
 * Named fields only: an address, an organization or any field a later Claude Code adds never reaches the window.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxAccount, InboxAccountsRead, InboxAccountUsage, InboxUsageWindow } from "@plannotator/core/inbox-types";
import { runUntilExit, type AgentEnvironment } from "./inbox-agents";
import { INBOX_ACCOUNTS_CACHE_MS, INBOX_ACCOUNTS_HARD_LIMIT_MS, INBOX_ACCOUNTS_TIMEOUT_MS } from "./inbox-accounts";

/** The two requests, as Claude Code's SDK sends them. */
export const CLAUDE_USAGE_INPUT =
  JSON.stringify({ type: "control_request", request_id: "init", request: { subtype: "initialize" } }) +
  "\n" +
  JSON.stringify({ type: "control_request", request_id: "usage", request: { subtype: "get_usage" } }) +
  "\n";

/** No settings, MCP servers or transcript of the folder's own: only the login is used. */
export const CLAUDE_USAGE_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"] as const;

/** `initialize`'s answer lists every command and agent: far past the usual 64 KiB a run may print. */
const OUTPUT_CAP = 8 * 1024 * 1024;

/** An account added here: its folder's id under `<data dir>/accounts/claude`, and the name the person gave it. */
export interface ClaudeAccountFolder {
  id: string;
  name: string;
}

export const FOLDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME_MAX = 80;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max = 1_024): string | null => (typeof value === "string" && value !== "" && value.length <= max ? value : null);

/** The accounts added here, from `<data dir>/inbox/accounts.json`. A missing or unreadable list is none. */
export function readClaudeAccountFolders(dataDir: string): ClaudeAccountFolder[] {
  const file = join(dataDir, "inbox", "accounts.json");
  if (!existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const rows = isRecord(parsed) && Array.isArray(parsed.claude) ? parsed.claude : [];
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    const id = isRecord(row) && typeof row.id === "string" && FOLDER_ID.test(row.id) ? row.id : null;
    const name = isRecord(row) ? text(row.name, NAME_MAX) : null;
    if (!id || !name || seen.has(id)) return [];
    seen.add(id);
    return [{ id, name }];
  });
}

/** Set in the environment, these outrank a folder's own login, so an added account would read Main's. */
export const LOGIN_VARIABLES = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const;

export function withoutLoginVariables(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const out = { ...env };
  for (const name of LOGIN_VARIABLES) delete out[name];
  return out;
}

/** Main's key among the readings: not an id `FOLDER_ID` takes, so no added account can share its run. */
const MAIN_KEY = "";

export const claudeAccountDir = (dataDir: string, id: string) => join(dataDir, "accounts", "claude", id);

/** Main's `.claude.json`: in its config folder when one is set, else in the home folder (as Claude Code keeps it). */
export function mainAccountFile(environment: AgentEnvironment): string {
  return join(environment.env.CLAUDE_CONFIG_DIR || environment.homeDir, ".claude.json");
}

function oauthAccountIn(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return isRecord(parsed) && isRecord(parsed.oauthAccount) ? parsed.oauthAccount : null;
  } catch {
    return null;
  }
}

/** The account id a signed-in folder's `.claude.json` names, or null. */
export const accountIdIn = (file: string): string | null => text(oauthAccountIn(file)?.accountUuid);

/** `InboxAccount.login`: the account and its organization (one account's limits differ between two), hashed together. */
export function loginStandIn(file: string): string | null {
  const account = oauthAccountIn(file);
  const id = text(account?.accountUuid);
  return id ? createHash("sha256").update(`plannotator-claude-login\n${id}\n${text(account?.organizationUuid) ?? ""}`).digest("hex").slice(0, 16) : null;
}

function usageWindow(value: unknown): InboxUsageWindow | null {
  if (!isRecord(value) || typeof value.utilization !== "number" || !Number.isFinite(value.utilization)) return null;
  const resetsAt = text(value.resets_at, 64);
  const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  // A reset gone by: the figure is from before it.
  if (Number.isFinite(at) && at <= Date.now()) return null;
  return { pct: value.utilization, resetsAt: Number.isFinite(at) ? resetsAt : null, countdown: null, clock: null };
}

const SCOPED: [key: string, name: string][] = [
  ["seven_day_opus", "Opus"],
  ["seven_day_sonnet", "Sonnet"],
];

/** What one read says of a folder: its status, plan and usage. Lines that are not the two answers are skipped. */
/** Where a Claude Code run starts: the home folder, or, where that folder is not there (a sandbox's agent home), the Inbox's own. */
export const runFolder = (environment: AgentEnvironment): string | undefined => (existsSync(environment.homeDir) ? environment.homeDir : undefined);

export function parseClaudeUsage(stdout: string): Pick<InboxAccount, "usageStatus" | "usageError" | "usage" | "plan"> {
  let account: Record<string, unknown> | null = null;
  let usage: Record<string, unknown> | null = null;
  for (const line of stdout.split("\n")) {
    if (!line.includes('"control_response"')) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    const response = isRecord(message) && isRecord(message.response) ? message.response : null;
    if (!response || response.subtype !== "success" || !isRecord(response.response)) continue;
    if (response.request_id === "init") account = isRecord(response.response.account) ? response.response.account : {};
    if (response.request_id === "usage") usage = response.response;
  }
  const none = { usageError: null, usage: null, plan: null };
  if (!usage) return { ...none, usageStatus: null, usageError: "no_answer" };
  const limits = isRecord(usage.rate_limits) ? usage.rate_limits : null;
  if (usage.rate_limits_available === true && limits) {
    const scoped = SCOPED.flatMap(([key, name]) => {
      const window = usageWindow(limits[key]);
      return window ? [{ ...window, name }] : [];
    });
    const read: InboxAccountUsage = { fiveHour: usageWindow(limits.five_hour), sevenDay: usageWindow(limits.seven_day), scoped };
    const plan = text(usage.subscription_type, 40);
    return { usageStatus: "ok", usageError: null, usage: read.fiveHour || read.sevenDay || scoped.length > 0 ? read : null, plan };
  }
  // No limits: an API key is billed per token; no login at all is no saved login; a login with none is a failed read.
  if (account && typeof account.apiKeySource === "string") return { ...none, usageStatus: "api_key" };
  if (account && account.tokenSource === "none") return { ...none, usageStatus: "no_credentials" };
  return { ...none, usageStatus: null, usageError: "unavailable" };
}

export interface ClaudeUsageOptions {
  /** Whether Claude's usage may be read at all, asked each time. Every way in goes through it here, so no caller has to. */
  on: () => boolean;
  environment: AgentEnvironment;
  dataDir: string;
  /** Default `INBOX_ACCOUNTS_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Default `INBOX_ACCOUNTS_HARD_LIMIT_MS`. */
  hardLimitMs?: number;
  /** Default `INBOX_ACCOUNTS_CACHE_MS`. */
  cacheMs?: number;
}

type Reading = Pick<InboxAccount, "usageStatus" | "usageError" | "usage" | "plan" | "login">;

export function createClaudeUsage({ on, environment, dataDir, timeoutMs = INBOX_ACCOUNTS_TIMEOUT_MS, hardLimitMs = INBOX_ACCOUNTS_HARD_LIMIT_MS, cacheMs = INBOX_ACCOUNTS_CACHE_MS }: ClaudeUsageOptions) {
  /** `good`: the newest reading that did not fail, for `last()`: a failed run later does not take its figures away. */
  const reads = new Map<string, { running: Promise<Reading> | null; startedAt: number; last: { at: number; reading: Reading } | null; good: { at: number; reading: Reading } | null }>();

  const runOnce = async (claude: string, configDir: string | null): Promise<Reading> => {
    if (!on()) return { usageStatus: null, usageError: "off", usage: null, plan: null };
    // Main: exactly the environment plain `claude` gets. An added account: its own folder, and none of the variables
    // that would outrank the folder's own login.
    const env = configDir ? { ...withoutLoginVariables(environment.env), CLAUDE_CONFIG_DIR: configDir } : environment.env;
    const run = await runUntilExit([claude, ...CLAUDE_USAGE_ARGS], env, hardLimitMs, {
      cwd: runFolder(environment),
      platform: environment.platform,
      which: environment.which,
      stdin: CLAUDE_USAGE_INPUT,
      outputCap: OUTPUT_CAP,
    });
    if (run.timedOut) return { usageStatus: null, usageError: "timeout", usage: null, plan: null };
    const reading = parseClaudeUsage(run.stdout);
    // A key or a token in Main's environment outranks the login its file names, so that file says nothing of this reading.
    const outranked = configDir === null && LOGIN_VARIABLES.some((name) => environment.env[name]);
    if (outranked || reading.usageStatus === "api_key" || reading.usageStatus === "no_credentials") return reading;
    const login = loginStandIn(configDir ? join(configDir, ".claude.json") : mainAccountFile(environment));
    return login ? { ...reading, login } : reading;
  };

  /** The kept reading, the run going, or a new run, for one folder (`null`: Main). */
  const readOne = (claude: string, key: string, configDir: string | null, fresh: boolean, keepMs: number): { at: () => number; reading: Promise<Reading> } => {
    const now = Date.now();
    const state = reads.get(key) ?? { running: null, startedAt: Number.NEGATIVE_INFINITY, last: null, good: null };
    reads.set(key, state);
    const recent = (at: number) => now >= at && now - at < keepMs;
    if (state.last && recent(state.last.at) && (!fresh || recent(state.startedAt))) {
      const kept = state.last;
      return { at: () => kept.at, reading: Promise.resolve(kept.reading) };
    }
    if (!state.running) {
      state.startedAt = now;
      const run: Promise<Reading> = runOnce(claude, configDir)
        .then((reading) => {
          state.last = { at: Date.now(), reading };
          if (reading.usageStatus !== null) state.good = state.last;
          return reading;
        })
        .finally(() => {
          if (state.running === run) state.running = null;
        });
      state.running = run;
    }
    return { at: () => state.last?.at ?? Date.now(), reading: state.running };
  };

  const accountRow = (row: { key: string; name: string; added: boolean }, index: number, reading: Reading, at: number | null): InboxAccount => ({
    number: index + 1,
    alias: row.name,
    ...(row.added ? { id: row.key } : {}),
    email: null,
    organizationName: null,
    isOrganization: false,
    // Main is what plain `claude` uses, so the agents started without an account run on it.
    active: !row.added,
    usageRetryAt: null,
    usageAgeSeconds: at === null ? null : Math.max(0, Math.round((Date.now() - at) / 1000)),
    ...reading,
  });

  const late: Reading = { usageStatus: null, usageError: "timeout", usage: null, plan: null };
  /** Each caller waits its own limit; the run goes on and its answer is kept for the next read. */
  const waitAtMost = (work: Promise<Reading>): Promise<Reading> => {
    let limit: ReturnType<typeof setTimeout>;
    const tooLong = new Promise<Reading>((done) => {
      limit = setTimeout(() => done(late), timeoutMs);
    });
    return Promise.race([work, tooLong]).finally(() => clearTimeout(limit));
  };

  return {
    /** The kept readings as of now (each row says its age), a folder's last good one over a failed one since; starts nothing. Null: no folder read yet, or `claude` is gone. */
    last(): { at: number; read: InboxAccountsRead } | null {
      if (!on() || !environment.which("claude")) return null;
      const rows = [{ key: MAIN_KEY, name: "Main", added: false }, ...readClaudeAccountFolders(dataDir).map((folder) => ({ key: folder.id, name: folder.name, added: true }))];
      if (!rows.some((row) => reads.get(row.key)?.last)) return null;
      const accounts = rows.map((row, index) => {
        const state = reads.get(row.key);
        const kept = state?.good ?? state?.last;
        return accountRow(row, index, kept?.reading ?? { usageStatus: null, usageError: null, usage: null, plan: null }, kept?.at ?? null);
      });
      return { at: Date.now(), read: { state: "accounts", accounts } };
    },
    /** When the folder read longest ago was read, failed or not; null when one has not been. */
    readAt(): number | null {
      // Off: nothing is due.
      if (!on()) return Date.now();
      const ats = [MAIN_KEY, ...readClaudeAccountFolders(dataDir).map((folder) => folder.id)].map((key) => reads.get(key)?.last?.at ?? null);
      return ats.some((at) => at === null) ? null : Math.min(...(ats as number[]));
    },
    /** `keepMs`: how old a folder's reading may be and still serve, so only the older ones run. */
    async read({ fresh = false, keepMs = cacheMs }: { fresh?: boolean; keepMs?: number } = {}): Promise<InboxAccountsRead> {
      if (!on()) return { state: "off" };
      const claude = environment.which("claude");
      if (!claude) return { state: "not_installed", tool: "claude" };
      const folders = readClaudeAccountFolders(dataDir);
      const rows = [{ key: MAIN_KEY, name: "Main", configDir: null as string | null }, ...folders.map((folder) => ({ key: folder.id, name: folder.name, configDir: claudeAccountDir(dataDir, folder.id) }))];
      const accounts = await Promise.all(
        rows.map(async (row, index): Promise<InboxAccount> => {
          const one = readOne(claude, row.key, row.configDir, fresh, keepMs);
          const reading = await waitAtMost(one.reading);
          return accountRow({ key: row.key, name: row.name, added: row.configDir !== null }, index, reading, reading === late ? null : one.at());
        }),
      );
      return { state: "accounts", accounts };
    },
  };
}
