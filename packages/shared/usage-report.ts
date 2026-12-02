/**
 * Anonymous daily usage totals: the sending side. The contract (every fact,
 * its allowed values, the body builder and the validator) is
 * @plannotator/core/usage-metrics; the receiver is apps/telemetry POST /usage.
 *
 * What is sent: once a UTC day, one report per past day that has something to
 * report (up to USAGE_MAX_DAYS_BACK days back), beside the daily ping and never
 * inside it. Only switches (0/1) and count buckets ("0", "1", "2-5", "6-20",
 * "21+") from the fixed list. No ID, no version, no install age, no text.
 *
 *   POST https://ping.plannotator.ai/usage
 *   {"v":1,"day":"2026-11-30","inbox":{…},"plan":{…},"review":{…}}
 *
 * Which groups a day's report carries: a group is noted for a day when its
 * tool runs that day (`noteUsageGroup`, at the daily ping's moment), so a plan
 * review with no annotations still counts as a plan report with zeros. The
 * `inbox` group is sent only by the Inbox process, which works its facts out
 * from its store at send time (`inboxFacts`); the review tools send theirs from
 * the counters alone.
 *
 * Off (any one): DO_NOT_TRACK (any value but empty, 0, false, no, off),
 * NO_ANON_PING (as the ping reads it), a CI variable, config.json
 * `usageMetrics: false` (the Settings switch), or a build that is not a release
 * (the ping's own gate, `dailyPingEndpoint`: under the test sandbox only a
 * loopback PLANNOTATOR_TELEMETRY_URL). Off: nothing is counted, nothing is
 * sent, and the local counts are removed at the next check.
 *
 * On disk, `${dataDir}/usage/`:
 *  - `<day>.txt`: one line per flush, `<fact path> <n>` (n added), or `@<group>`
 *    (the group ran that day). Appended, never rewritten, so processes sharing a
 *    data dir need no lock to count. Lines that are not a listed fact are
 *    ignored; a file over USAGE_DAY_FILE_MAX_BYTES is ignored and removed.
 *  - `state.json`: `{"tried":{"inbox":"2026-12-01","tools":"2026-12-01"},"sent":{"2026-11-30":["plan"]}}`:
 *    the day each sender last tried (one try a UTC day each) and the groups
 *    already sent per report day.
 *  - `send.lock`: O_EXCL while one process sends; another skips.
 * A day is removed once all its groups are sent, or once it is older than
 * USAGE_MAX_DAYS_BACK days, sent or not.
 *
 * Never breaks the app: every exported function catches everything and
 * returns quietly (one debug line under PLANNOTATOR_DEBUG). Counting is an
 * in-memory add; the disk is written by a debounced, unref'd timer with async
 * appends. The send runs on a timer, never awaited, with a short timeout and
 * no retry until the next UTC day. A 404, 5xx, timeout or no network keeps the
 * counts for the next day.
 */
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  USAGE_FACTS,
  USAGE_GROUPS,
  USAGE_MAX_DAYS_BACK,
  USAGE_TOOL_ACTIONS,
  type UsageFacts,
  type UsageGroup,
  type UsageToolGroup,
  type UsageReport,
  usageBucket,
  usageFact,
  usageFactGroup,
  usageReportBody,
} from "@plannotator/core/usage-metrics";
import { loadConfig, type PlannotatorConfig, TELEMETRY_CI_VARS } from "./config";
import { type DailyPingTool, dailyPingEndpoint, isMarkedReleaseBuild, utcDay } from "./daily-ping";
import { getPlannotatorDataDir } from "./data-dir";

export const USAGE_DIR = "usage";
export const USAGE_STATE_FILE = "state.json";
export const USAGE_LOCK_FILE = "send.lock";
/** A send gives up after this long; the day's counts wait for the next UTC day. */
export const USAGE_SEND_TIMEOUT_MS = 3_000;
/** How long counts stay in memory before they are appended to the day's file. */
export const USAGE_FLUSH_MS = 5_000;
/** A day file larger than this is not ours to trust: ignored and removed. */
export const USAGE_DAY_FILE_MAX_BYTES = 256 * 1024;
/** The most one fact can add in one call (the window's batch is capped the same). */
export const USAGE_MAX_ADD = 1_000;
const LOCK_STALE_MS = 60_000;
const DAY_MS = 86_400_000;
const DAY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.txt$/;

export type UsageOff = "dev" | "DO_NOT_TRACK" | "NO_ANON_PING" | "CI" | "setting";

/** The do-not-track convention (consoledonottrack.com): any value but empty, 0, false, no or off. */
export function doNotTrack(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.DO_NOT_TRACK?.trim().toLowerCase();
  return !!v && !["0", "false", "no", "off"].includes(v);
}

/** Why the environment or the setting turns usage totals off, or null. The build gate is `usageReportEndpoint`. */
export function usageMetricsOff(env: NodeJS.ProcessEnv, config: Pick<PlannotatorConfig, "usageMetrics"> | null | undefined): Exclude<UsageOff, "dev"> | null {
  if (doNotTrack(env)) return "DO_NOT_TRACK";
  const noPing = env.NO_ANON_PING;
  if (noPing !== undefined && noPing !== "" && noPing.trim() !== "0") return "NO_ANON_PING";
  for (const name of TELEMETRY_CI_VARS) {
    const v = env[name]?.trim().toLowerCase();
    if (v && v !== "0" && v !== "false") return "CI";
  }
  if (config?.usageMetrics === false) return "setting";
  return null;
}

/** Where a report goes, or null: the ping's endpoint with /usage for /ping (release builds only; loopback under the test sandbox). */
export function usageReportEndpoint(version: string | undefined, env: NodeJS.ProcessEnv = process.env, release: boolean = isMarkedReleaseBuild()): string | null {
  const ping = dailyPingEndpoint(version, env, release);
  return ping ? ping.replace(/\/ping$/, "/usage") : null;
}

export interface UsageGateDeps {
  version: string | undefined;
  release?: boolean;
  env?: NodeJS.ProcessEnv;
  /** config.json now; default: loadConfig (quiet). */
  config?: () => Pick<PlannotatorConfig, "usageMetrics"> | null;
}

/** Why usage totals are off for this process, or null when on. Never throws (an unreadable config counts as on). */
export function usageOff(deps: UsageGateDeps): UsageOff | null {
  try {
    const env = deps.env ?? process.env;
    if (!usageReportEndpoint(deps.version, env, deps.release)) return "dev";
    let config: Pick<PlannotatorConfig, "usageMetrics"> | null = null;
    try {
      config = (deps.config ?? (() => loadConfig({ quiet: true })))();
    } catch {
      config = null;
    }
    return usageMetricsOff(env, config);
  } catch {
    return "dev";
  }
}

// ── Debug ──

let debugged = false;
/** One line, once per process, under PLANNOTATOR_DEBUG. Usage totals never speak otherwise. */
function debugOnce(what: string, err: unknown): void {
  if (debugged || !process.env.PLANNOTATOR_DEBUG) return;
  debugged = true;
  try {
    console.error(`[plannotator] usage totals: ${what}: ${err instanceof Error ? err.message : String(err)}`);
  } catch {
    // Nothing to do.
  }
}

// ── Counting ──

interface Pending {
  dataDir: string;
  counts: Map<string, Map<string, number>>; // day → line key → n ("@group" keys carry 1)
  timer: ReturnType<typeof setTimeout> | null;
}

const pending = new Map<string, Pending>();

export interface UsageCountOptions extends UsageGateDeps {
  dataDir?: string;
  now?: number;
}

/**
 * This process's version and release mark, learned from its first
 * `noteUsageGroup` (the daily ping's moment), so a server route can count
 * without being handed them.
 */
const processDefaults: { version?: string; release?: boolean } = {};

function withDefaults<T extends UsageCountOptions>(opts: T): T {
  if (opts.version !== undefined) return opts;
  return { ...opts, version: processDefaults.version, ...(opts.release === undefined && processDefaults.release !== undefined ? { release: processDefaults.release } : {}) };
}

/** Whether counting is on, decided once per process per data dir per minute (config can change in Settings). */
const gateCache = new Map<string, { at: number; on: boolean }>();
function countingOn(opts: UsageCountOptions, dataDir: string, now: number): boolean {
  const hit = gateCache.get(dataDir);
  if (hit && now - hit.at < 60_000 && !opts.config && !opts.env) return hit.on;
  const on = usageOff(opts) === null;
  if (!opts.config && !opts.env) gateCache.set(dataDir, { at: now, on });
  return on;
}

/** Forget the cached on/off (the Settings switch just changed it). */
export function resetUsageGate(): void {
  gateCache.clear();
}

function add(dataDir: string, day: string, key: string, n: number): void {
  let p = pending.get(dataDir);
  if (!p) pending.set(dataDir, (p = { dataDir, counts: new Map(), timer: null }));
  const day_ = p.counts.get(day) ?? new Map<string, number>();
  p.counts.set(day, day_);
  day_.set(key, key.startsWith("@") ? 1 : Math.min((day_.get(key) ?? 0) + n, 1e6));
  if (!p.timer) {
    p.timer = setTimeout(() => void flushUsage(dataDir), USAGE_FLUSH_MS);
    (p.timer as { unref?: () => void }).unref?.();
  }
}

/**
 * Count `n` uses of a listed fact today (in memory; written within a few
 * seconds). A path that is not a listed fact, or a bad n, is ignored. Never
 * throws, never touches the disk on the caller's path.
 */
export function countUsage(path: string, n: number = 1, given: UsageCountOptions = { version: undefined }): void {
  try {
    const opts = withDefaults(given);
    if (!usageFact(path) || !Number.isInteger(n) || n < 1 || n > USAGE_MAX_ADD) return;
    const now = opts.now ?? Date.now();
    const dataDir = opts.dataDir ?? getPlannotatorDataDir();
    if (!countingOn(opts, dataDir, now)) return;
    add(dataDir, utcDay(now), path, n);
  } catch (err) {
    debugOnce("count", err);
  }
}

/** The report group a daily-ping tool counts as (annotate-last uses annotate's toolbar). */
export function usageGroupOfTool(tool: DailyPingTool): UsageGroup {
  return tool === "last" ? "annotate" : tool;
}

/** Note that `group`'s tool ran today, so today gets a report for it. Never throws. */
export function noteUsageGroup(group: UsageGroup, given: UsageCountOptions = { version: undefined }): void {
  try {
    if (given.version !== undefined && !given.env && !given.config) {
      processDefaults.version = given.version;
      if (given.release !== undefined) processDefaults.release = given.release;
    }
    const opts = withDefaults(given);
    if (!USAGE_GROUPS.includes(group)) return;
    const now = opts.now ?? Date.now();
    const dataDir = opts.dataDir ?? getPlannotatorDataDir();
    if (!countingOn(opts, dataDir, now)) return;
    add(dataDir, utcDay(now), `@${group}`, 1);
  } catch (err) {
    debugOnce("note", err);
  }
}

/**
 * Append what is in memory to the day files. Async, never throws; a failed
 * write drops those counts. Flushes run one after another, so once it returns
 * every earlier count is on disk.
 */
export async function flushUsage(dataDir: string = getPlannotatorDataDir()): Promise<void> {
  const p = pending.get(dataDir);
  if (!p) return;
  if (p.timer) clearTimeout(p.timer);
  p.timer = null;
  const counts = p.counts;
  p.counts = new Map();
  const prev = writing.get(dataDir) ?? Promise.resolve();
  const next = prev.then(() => (counts.size ? appendCounts(dataDir, counts) : undefined));
  writing.set(dataDir, next);
  await next;
}

const writing = new Map<string, Promise<void>>();

async function appendCounts(dataDir: string, counts: Map<string, Map<string, number>>): Promise<void> {
  try {
    const dir = join(dataDir, USAGE_DIR);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const [day, keys] of counts) {
      const lines = [...keys].map(([key, n]) => (key.startsWith("@") ? key : `${key} ${n}`)).join("\n");
      await appendFile(join(dir, `${day}.txt`), `${lines}\n`, { mode: 0o600 });
    }
  } catch (err) {
    debugOnce("write", err);
  }
}

/** The review tools' counter route (plan review, annotate, code review; both server runtimes). */
export const USAGE_TOOL_COUNT_PATH = "/api/usage-count";

/**
 * A review tool's batch of toolbar counts, `{ counts: { "<action>": n } }`:
 * only the actions that tool's toolbar offers (USAGE_TOOL_ACTIONS), n a whole
 * number, at most 32 keys; anything else is dropped. Written soon (a review
 * server exits once the person decides). Never throws; the route always
 * answers 204.
 */
export function countToolUsage(group: UsageToolGroup, body: unknown, opts: UsageCountOptions = { version: undefined }): void {
  try {
    const counts = (body as { counts?: unknown } | null)?.counts;
    if (!counts || typeof counts !== "object" || Array.isArray(counts)) return;
    const allowed = USAGE_TOOL_ACTIONS[group] as readonly string[];
    for (const [action, n] of Object.entries(counts).slice(0, 32)) {
      if (allowed.includes(action) && Number.isInteger(n) && (n as number) >= 1) countUsage(`${group}.${action}`, Math.min(n as number, USAGE_MAX_ADD), opts);
    }
    const dataDir = opts.dataDir ?? getPlannotatorDataDir();
    if (pending.get(dataDir)?.counts.size) void flushUsage(dataDir);
  } catch (err) {
    debugOnce("tool count", err);
  }
}

// ── Reading ──

export interface UsageDay {
  groups: Set<UsageGroup>;
  /** Fact path → count (what the day file adds up to). */
  counts: Map<string, number>;
}

/** A day file, added up. Unknown lines are skipped; a missing, unreadable or oversized file is empty (an oversized one is removed). */
export async function readUsageDay(dataDir: string, day: string): Promise<UsageDay> {
  const out: UsageDay = { groups: new Set(), counts: new Map() };
  const path = join(dataDir, USAGE_DIR, `${day}.txt`);
  try {
    const st = await stat(path);
    if (st.size > USAGE_DAY_FILE_MAX_BYTES) {
      await unlink(path).catch(() => {});
      return out;
    }
    const text = await readFile(path, "utf-8");
    for (const line of text.split("\n")) {
      if (line.startsWith("@")) {
        const g = line.slice(1).trim();
        if ((USAGE_GROUPS as readonly string[]).includes(g)) out.groups.add(g as UsageGroup);
        continue;
      }
      const [key, raw, extra] = line.split(" ");
      if (extra !== undefined || !key || !usageFact(key)) continue;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 1e6) continue;
      out.counts.set(key, Math.min((out.counts.get(key) ?? 0) + n, 1e6));
    }
  } catch {
    // Missing or unreadable: nothing for that day.
  }
  // What this process has not written yet counts too.
  const mem = pending.get(dataDir)?.counts.get(day);
  if (mem) {
    for (const [key, n] of mem) {
      if (key.startsWith("@")) out.groups.add(key.slice(1) as UsageGroup);
      else out.counts.set(key, Math.min((out.counts.get(key) ?? 0) + n, 1e6));
    }
  }
  return out;
}

interface UsageState {
  tried: { inbox?: string; tools?: string };
  sent: Record<string, UsageGroup[]>;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

async function readState(dataDir: string): Promise<UsageState> {
  try {
    const raw = JSON.parse(await readFile(join(dataDir, USAGE_DIR, USAGE_STATE_FILE), "utf-8")) as Record<string, any>;
    const state: UsageState = { tried: {}, sent: {} };
    for (const k of ["inbox", "tools"] as const) if (typeof raw?.tried?.[k] === "string" && DAY_RE.test(raw.tried[k])) state.tried[k] = raw.tried[k];
    if (raw?.sent && typeof raw.sent === "object") {
      for (const [day, groups] of Object.entries(raw.sent)) {
        if (DAY_RE.test(day) && Array.isArray(groups)) state.sent[day] = USAGE_GROUPS.filter((g) => groups.includes(g));
      }
    }
    return state;
  } catch {
    return { tried: {}, sent: {} };
  }
}

async function writeState(dataDir: string, state: UsageState): Promise<void> {
  const path = join(dataDir, USAGE_DIR, USAGE_STATE_FILE);
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}

// ── The report ──

/** Raw numbers per fact (a switch: 0 or 1; a count: any whole number). */
export type UsageRawFacts = Record<string, number>;

/**
 * The report for `day` from the day's counts and, for the `inbox` group, the
 * facts the Inbox worked out. Every fact in the carried groups is bucketed;
 * nothing outside the fixed list can get in (usageReportBody throws on it).
 */
export function buildUsageReport(day: string, groups: readonly UsageGroup[], counts: Map<string, number>, inboxFacts: UsageRawFacts | null): UsageReport {
  const facts: UsageFacts = {};
  for (const def of USAGE_FACTS) {
    const group = usageFactGroup(def.path);
    if (!groups.includes(group)) continue;
    const raw = (counts.get(def.path) ?? 0) + (group === "inbox" ? Number(inboxFacts?.[def.path] ?? 0) || 0 : 0);
    facts[def.path] = def.kind === "switch" ? (raw > 0 ? 1 : 0) : usageBucket(raw);
  }
  return usageReportBody(day, groups, facts);
}

/** The days a check looks at: from USAGE_MAX_DAYS_BACK days ago to yesterday, oldest first. */
function reportDays(today: string): string[] {
  const t = Date.parse(`${today}T00:00:00Z`);
  const out: string[] = [];
  for (let back = USAGE_MAX_DAYS_BACK; back >= 1; back--) out.push(utcDay(t - back * DAY_MS));
  return out;
}

export interface UsageCheckDeps extends UsageCountOptions {
  /** Set only by the Inbox: its facts for a past day, worked out from its store. May throw; then the inbox group waits for the next day. */
  inboxFacts?: (day: string) => UsageRawFacts;
  fetch?: typeof fetch;
}

export type UsageCheckResult = UsageOff | "tried-today" | "busy" | "nothing" | "sent" | "failed";

/** Remove every day file and the state (usage totals are off). */
async function clearUsage(dataDir: string): Promise<void> {
  const dir = join(dataDir, USAGE_DIR);
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) if (DAY_FILE_RE.test(name) || name === USAGE_STATE_FILE) await unlink(join(dir, name)).catch(() => {});
}

async function tryLock(path: string): Promise<boolean> {
  try {
    await writeFile(path, randomBytes(8).toString("hex"), { flag: "wx", mode: 0o600 });
    return true;
  } catch {
    try {
      if (Date.now() - (await stat(path)).mtimeMs > LOCK_STALE_MS) await unlink(path);
    } catch {
      // Gone in between.
    }
    return false;
  }
}

/**
 * One check: when on and this sender has not tried today, send each past
 * day's unsent groups, oldest first, one POST per day; stop at the first
 * failure (the rest wait for tomorrow). Never throws.
 */
export async function checkUsageReport(deps: UsageCheckDeps): Promise<UsageCheckResult> {
  try {
    const env = deps.env ?? process.env;
    const dataDir = deps.dataDir ?? getPlannotatorDataDir();
    const off = usageOff(deps);
    if (off) {
      if (off !== "dev") await clearUsage(dataDir);
      return off;
    }
    const endpoint = usageReportEndpoint(deps.version, env, deps.release)!;
    const today = utcDay(deps.now ?? Date.now());
    const sender = deps.inboxFacts ? "inbox" : "tools";
    await flushUsage(dataDir);
    const dir = join(dataDir, USAGE_DIR);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lock = join(dir, USAGE_LOCK_FILE);
    if (!(await tryLock(lock))) return "busy";
    try {
      const state = await readState(dataDir);
      if (state.tried[sender] === today) return "tried-today";
      state.tried[sender] = today;
      await writeState(dataDir, state);
      const days = reportDays(today);
      // Drop what is too old, sent or not.
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        const m = DAY_FILE_RE.exec(name);
        if (m && m[1]! < days[0]!) await unlink(join(dir, name)).catch(() => {});
      }
      for (const day of Object.keys(state.sent)) if (day < days[0]!) delete state.sent[day];
      let result: UsageCheckResult = "nothing";
      for (const day of days) {
        const usage = await readUsageDay(dataDir, day);
        const sent = state.sent[day] ?? [];
        let groups = USAGE_GROUPS.filter((g) => usage.groups.has(g) && !sent.includes(g));
        let inboxFacts: UsageRawFacts | null = null;
        if (groups.includes("inbox")) {
          try {
            inboxFacts = deps.inboxFacts ? deps.inboxFacts(day) : null;
          } catch (err) {
            debugOnce("inbox facts", err);
            inboxFacts = null;
          }
          if (!inboxFacts) groups = groups.filter((g) => g !== "inbox");
        }
        if (groups.length === 0) continue;
        const body = JSON.stringify(buildUsageReport(day, groups, usage.counts, inboxFacts));
        let ok = false;
        try {
          const response = await (deps.fetch ?? fetch)(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json", "user-agent": "plannotator" },
            body,
            signal: AbortSignal.timeout(USAGE_SEND_TIMEOUT_MS),
          });
          ok = response.ok;
        } catch {
          ok = false;
        }
        if (!ok) {
          result = "failed";
          break;
        }
        state.sent[day] = USAGE_GROUPS.filter((g) => sent.includes(g) || groups.includes(g));
        result = "sent";
        // Every group the day noted is sent: the day is done.
        if ([...usage.groups].every((g) => state.sent[day]!.includes(g))) await unlink(join(dir, `${day}.txt`)).catch(() => {});
      }
      await writeState(dataDir, state);
      return result;
    } finally {
      await unlink(lock).catch(() => {});
    }
  } catch (err) {
    debugOnce("check", err);
    return "failed";
  }
}

/** Run a check on a timer: never awaited, never throws, never delays the caller. */
export function scheduleUsageReport(deps: UsageCheckDeps): void {
  try {
    const timer = setTimeout(() => {
      void checkUsageReport(deps).catch(() => {});
    }, 0);
    (timer as { unref?: () => void }).unref?.();
  } catch (err) {
    debugOnce("schedule", err);
  }
}

export interface UsagePreview {
  /** Why it is not sent, or null when it is. */
  off: UsageOff | null;
  day: string;
  /** Yesterday's report as it is (or would be) sent; null when there is nothing to send for yesterday. */
  report: UsageReport | null;
}

/**
 * Yesterday's report, exactly as a check would build it, for "See what's
 * sent" and `plannotator usage --show`. Local only, no network. When off it
 * still shows what the counts and the store hold, with the reason. `alwaysInbox`:
 * the Inbox shows its group even before it noted the day. Never throws.
 */
export async function previewUsageReport(deps: UsageCheckDeps & { alwaysInbox?: boolean }): Promise<UsagePreview> {
  const now = deps.now ?? Date.now();
  const day = utcDay(now - DAY_MS);
  const off = usageOff(deps);
  try {
    const dataDir = deps.dataDir ?? getPlannotatorDataDir();
    const usage = await readUsageDay(dataDir, day);
    if (deps.alwaysInbox && deps.inboxFacts) usage.groups.add("inbox");
    let inboxFacts: UsageRawFacts | null = null;
    if (usage.groups.has("inbox") && deps.inboxFacts) {
      try {
        inboxFacts = deps.inboxFacts(day);
      } catch (err) {
        debugOnce("inbox facts", err);
      }
    }
    const groups = USAGE_GROUPS.filter((g) => usage.groups.has(g) && (g !== "inbox" || inboxFacts));
    return { off, day, report: groups.length ? buildUsageReport(day, groups, usage.counts, inboxFacts) : null };
  } catch (err) {
    debugOnce("preview", err);
    return { off, day, report: null };
  }
}
