/**
 * The Accounts read's shared pieces: its limits, and the pick by name of a
 * linked machine's answer. This computer's read is Claude Code's own
 * (inbox-claude-usage.ts); a linked machine's is that same read on that
 * machine, asked for through its door (`accountsOf` in inbox-machines.ts) and
 * picked by name again here. An older machine may still answer with
 * claude-swap's rows: the same shape, read the same way.
 */

import { inboxAccountEmail, type InboxAccount, type InboxAccountUsage, type InboxMachineAccountsRead, type InboxUsageWindow } from "@plannotator/core/inbox-types";
/** How long a person waits for a read. The run goes on. */
export const INBOX_ACCOUNTS_TIMEOUT_MS = 20_000;
/** How long this Inbox waits for a linked machine: past its limit above, so a slow run comes back as its own `timed_out`. */
export const INBOX_MACHINE_ACCOUNTS_WAIT_MS = INBOX_ACCOUNTS_TIMEOUT_MS + 5_000;
/** Last resort for a run that is truly stuck; a slow login refresh ends long before this. */
export const INBOX_ACCOUNTS_HARD_LIMIT_MS = 120_000;
/** How long a run's answer serves, a failure's too, and so the least time between two runs. */
export const INBOX_ACCOUNTS_CACHE_MS = 30_000;
/** The most of a linked machine's answer this Inbox reads. */
export const INBOX_MACHINE_ACCOUNTS_MAX_BYTES = 1024 * 1024;
/** No person has this many logins: the rest of a far answer's list is dropped, so it can't slow a window that draws every row. */
const MACHINE_ACCOUNTS_MAX_ROWS = 200;
/** No address, alias or name is this long: past it a field is dropped, so a far answer can't fill a window with one. */
const TEXT_MAX = 1_024;
/** The address an older machine's claude-swap gave an API-key account (`api-key-3@token.local`). */
const PLACEHOLDER_EMAIL = /@token\.local$/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" && value.length <= TEXT_MAX ? value : null);
/** A status or error kind (`api_key`, `http-429`): a word, or nothing, so a sentence never travels in it. */
const word = (value: unknown): string | null => (typeof value === "string" && /^[\w-]{1,40}$/.test(value) ? value : null);

/** A reset time gone by: the figure is from before that reset. */
function hasPassed(resetsAt: string | null): boolean {
  const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  return Number.isFinite(at) && at <= Date.now();
}

function usageWindow(value: unknown): InboxUsageWindow | null {
  if (!isRecord(value) || typeof value.pct !== "number" || !Number.isFinite(value.pct)) return null;
  const resetsAt = text(value.resetsAt);
  if (hasPassed(resetsAt)) return null;
  return { pct: value.pct, resetsAt, countdown: text(value.countdown), clock: text(value.clock) };
}

function accountUsage(value: unknown): InboxAccountUsage | null {
  if (!isRecord(value)) return null;
  const fiveHour = usageWindow(value.fiveHour);
  const sevenDay = usageWindow(value.sevenDay);
  const scoped = (Array.isArray(value.scoped) ? value.scoped : []).flatMap((item) => {
    const window = usageWindow(item);
    const name = isRecord(item) ? text(item.name) : null;
    return window && name ? [{ ...window, name }] : [];
  });
  return fiveHour || sevenDay || scoped.length > 0 ? { fiveHour, sevenDay, scoped } : null;
}

function account(row: unknown): InboxAccount | null {
  if (!isRecord(row) || !Number.isInteger(row.number)) return null;
  const usageStatus = word(row.usageStatus);
  const email = inboxAccountEmail(row.email);
  return {
    number: row.number as number,
    alias: text(row.alias),
    email: usageStatus === "api_key" || (email && PLACEHOLDER_EMAIL.test(email)) ? null : email,
    organizationName: text(row.organizationName),
    isOrganization: row.isOrganization === true,
    active: row.active === true,
    usageStatus,
    usageError: word(row.usageError),
    usageRetryAt: text(row.usageRetryAt),
    usage: accountUsage(row.usage),
    usageAgeSeconds: typeof row.usageAgeSeconds === "number" && Number.isFinite(row.usageAgeSeconds) && row.usageAgeSeconds >= 0 ? row.usageAgeSeconds : null,
    // A linked machine's folder-per-account read names the plan (inbox-claude-usage.ts).
    ...(word(row.plan) ? { plan: word(row.plan) } : {}),
    ...(typeof row.id === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(row.id) ? { id: row.id } : {}),
    ...(usageStatus !== "api_key" && typeof row.login === "string" && /^[0-9a-f]{16}$/.test(row.login) ? { login: row.login } : {}),
  };
}


function accountList(rows: unknown[]): InboxAccount[] | null {
  const accounts = rows.map(account);
  return accounts.some((row) => row === null) ? null : (accounts as InboxAccount[]);
}

/**
 * What a linked machine's door answered, picked by name here too: its Inbox
 * may be older, newer or hostile, so nothing it adds reaches this window, and
 * its failure stays a fixed code. An object this build can't read comes from a
 * version apart; anything else is no answer to this read.
 */
export function parsePeerAccounts(value: unknown): InboxMachineAccountsRead {
  if (!isRecord(value)) return { state: "unreachable" };
  if (value.state === "off") return { state: "off" };
  // Only an older Plannotator, which still reads through claude-swap, answers "not installed" without naming Claude
  // Code, or a whole read that failed: what that machine needs is an update, not Claude Code.
  if (value.state === "not_installed") return value.tool === "claude" ? { state: "not_installed", tool: "claude" } : { state: "needs_update" };
  if (value.state === "failed") return { state: "needs_update" };
  const accounts = value.state === "accounts" && Array.isArray(value.accounts) ? accountList(value.accounts.slice(0, MACHINE_ACCOUNTS_MAX_ROWS)) : null;
  return accounts ? { state: "accounts", accounts } : { state: "needs_update" };
}

/**
 * What a spec may set on a compiled binary, heard only in a sandbox (loopback
 * links need one, and it empties the agent PATH): the folder of a fake
 * `claude` the read runs, and the time an answer serves, for a spec that
 * changes it between reads.
 */
export function accountsTestOptions(env: Record<string, string | undefined>): { claudeDir?: string; cacheMs?: number } {
  if (!env.PLANNOTATOR_TEST_SANDBOX) return {};
  const cache = env.PLANNOTATOR_TEST_ACCOUNTS_CACHE_MS;
  return { ...(env.PLANNOTATOR_TEST_CLAUDE_DIR ? { claudeDir: env.PLANNOTATOR_TEST_CLAUDE_DIR } : {}), ...(cache ? { cacheMs: Number(cache) } : {}) };
}

