/**
 * Anonymous daily usage totals: the sending side. The contract (every fact,
 * its allowed values, the body builder and the validator) is
 * @plannotator/core/usage-metrics; the receiver is apps/telemetry POST /usage.
 *
 * What is sent: one report per past UTC day and tool group that has something
 * to report (up to USAGE_MAX_DAYS_BACK days back), never inside the daily ping
 * and never at its moment: a check runs USAGE_SEND_DELAY_MIN_MS to
 * USAGE_SEND_DELAY_MAX_MS after the process's ping moment (a new random delay
 * each time; a process that exits first simply tries on a later run). Only
 * switches (0/1) and count buckets ("0", "1", "2-5", "6-20", "21+") from the
 * fixed list. No ID, no version, no install age, no text.
 *
 *   POST https://ping.plannotator.ai/usage
 *   {"v":1,"day":"2026-11-30","plan":{"comment":"2-5",…}}
 *
 * One group per report, so a report's bytes do not depend on which process
 * sends it: a group is noted for a day when its tool runs that day
 * (`noteUsageGroup`, at the daily ping's moment), so a plan review with no
 * annotations still counts as a plan report with zeros. The `inbox` group is
 * sent only by the Inbox process, which works its facts out from its store at
 * send time (`inboxFacts`); any process sends the tool groups from the counts.
 *
 * Off (any one): DO_NOT_TRACK (`doNotTrackSet`), NO_ANON_PING or a CI variable
 * (the ping's `parseTelemetryEnvOff`), config.json `usageMetrics: false` (the
 * Settings switch), or a build that is not a release (the ping's own gate,
 * `dailyPingEndpoint`: under the test sandbox only a loopback
 * PLANNOTATOR_TELEMETRY_URL). Off: nothing is counted, nothing is sent, counts
 * still in memory are dropped before they are written (the gate is asked again
 * at each flush), and the local files are removed: at once by the Settings
 * switch (`clearUsageCounts`), else when a process starts (or the Inbox's
 * hourly tick) with usage totals off, and at each check.
 *
 * On disk, `${dataDir}/usage/`:
 *  - `<day>.txt`: one line per fact, `<fact path> <n>`, and `@<group>` (the
 *    group ran that day). Rewritten whole on each flush (temp file + rename,
 *    under `write.lock`), so a busy day stays a few KB. Lines that are not a
 *    listed fact are ignored; a file over USAGE_DAY_FILE_MAX_BYTES is ignored
 *    (and replaced by the next flush).
 *  - `state.json`: `{"tried":{"inbox":"2026-12-01"},"sent":{"2026-11-30":["plan"]},"last":{"plan":{"day":…,"body":…}}}`:
 *    the day each sender last tried (one try a UTC day each), the groups sent
 *    (or refused by the Worker) per report day, written after each one, and the
 *    last report sent per group (for "See what's sent").
 *  - `send.lock`: one sender at a time (a token in the file, refreshed before
 *    each report; taken over only once stale).
 * A day file is removed once all its groups are sent, or once it is older than
 * USAGE_MAX_DAYS_BACK days, sent or not (when a tool notes its day, and at each
 * check). A `*.tmp` a crash left between write and rename goes after
 * USAGE_TMP_STALE_MS.
 *
 * Never breaks the app: every exported function catches everything and
 * returns quietly (one debug line under PLANNOTATOR_DEBUG). Counting is an
 * in-memory add; the disk is written by a debounced, unref'd timer. The send
 * runs on an unref'd timer, never awaited, with a short timeout per report.
 * A 404, 5xx, timeout or no network keeps the counts for the next day. A
 * report the Worker refuses (400: a Worker not yet deployed with a new report
 * version) is sent once more at the version before (`fallback`), then dropped.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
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
  usageValueOf,
  usageVersionFor,
} from "@plannotator/core/usage-metrics";
import { doNotTrackSet, loadConfig, parseTelemetryEnvOff, type PlannotatorConfig } from "./config";
import { type DailyPingTool, dailyPingEndpoint, isMarkedReleaseBuild, utcDay } from "./daily-ping";
import { getPlannotatorDataDir } from "./data-dir";

export const USAGE_DIR = "usage";
export const USAGE_STATE_FILE = "state.json";
export const USAGE_LOCK_FILE = "send.lock";
export const USAGE_WRITE_LOCK_FILE = "write.lock";
/** One report gives up after this long; the rest wait for the next UTC day. */
export const USAGE_SEND_TIMEOUT_MS = 3_000;
/** How long counts stay in memory before they are written to the day's file. */
export const USAGE_FLUSH_MS = 5_000;
/** A compacted day file is a few KB (one line per fact); one larger than this is not ours: ignored. */
export const USAGE_DAY_FILE_MAX_BYTES = 64 * 1024;
/** The most one fact can add in one call (a window's or a toolbar's batch). Any count over 20 is "21+" anyway. */
export const USAGE_MAX_ADD = 100;
/** The most one fact counts in one day: a buggy page cannot push a count past it (it is "21+" long before). */
export const USAGE_DAY_CAP = 1_000;
/** The send waits this long, at least and at most, after the process's ping moment (uniformly, drawn each time). */
export const USAGE_SEND_DELAY_MIN_MS = 5 * 60_000;
export const USAGE_SEND_DELAY_MAX_MS = 55 * 60_000;
/** A send lock not refreshed for this long belongs to a process that died: another may take it. */
const SEND_LOCK_STALE_MS = 60_000;
/** A write lock older than this belongs to a process that died (a write takes milliseconds). */
const WRITE_LOCK_STALE_MS = 10_000;
const DAY_MS = 86_400_000;
const DAY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.txt$/;

export type UsageOff = "dev" | "DO_NOT_TRACK" | "NO_ANON_PING" | "CI" | "setting";

/**
 * Why the environment or the setting turns usage totals off, or null. The build gate is `usageReportEndpoint`.
 * DO_NOT_TRACK is `doNotTrackSet`; NO_ANON_PING and the CI variables are the ping's own `parseTelemetryEnvOff`.
 */
export function usageMetricsOff(env: NodeJS.ProcessEnv, config: Pick<PlannotatorConfig, "usageMetrics"> | null | undefined): Exclude<UsageOff, "dev"> | null {
  if (doNotTrackSet(env)) return "DO_NOT_TRACK";
  const envOff = parseTelemetryEnvOff(env);
  if (envOff) return envOff;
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
/** One line, once per process, under PLANNOTATOR_DEBUG. Usage totals never speak otherwise. Never the input. */
function debugOnce(what: string, err: unknown): void {
  if (debugged || !process.env.PLANNOTATOR_DEBUG) return;
  debugged = true;
  try {
    console.error(`[plannotator] usage totals: ${what}: ${err instanceof Error ? err.name : "error"}`);
  } catch {
    // Nothing to do.
  }
}

// ── Locks ──

/** A held lock: its file and the token written in it (released only while the file still holds it). */
export interface UsageLock {
  path: string;
  token: string;
}

/**
 * Take the lock at `path`, or null when another process holds it. A lock file
 * whose mtime is older than `staleMs` belongs to a process that died; it is
 * removed only after reading it twice (same token, still stale), then taken
 * with O_EXCL like a fresh one, so two takers cannot both win.
 */
export async function acquireUsageLock(path: string, staleMs: number, now: () => number = Date.now): Promise<UsageLock | null> {
  const token = randomBytes(8).toString("hex");
  const create = async () => {
    try {
      await writeFile(path, token, { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  };
  if (await create()) return { path, token };
  try {
    const seen = await readFile(path, "utf-8");
    if (now() - (await stat(path)).mtimeMs <= staleMs) return null;
    // Stale: check again right before removing it, so a lock just taken over by someone else is left alone.
    if ((await readFile(path, "utf-8")) !== seen || now() - (await stat(path)).mtimeMs <= staleMs) return null;
    await unlink(path);
  } catch {
    return null;
  }
  return (await create()) ? { path, token } : null;
}

/** Whether `lock` is still ours; when it is, its mtime is refreshed so nobody takes it as stale. */
export async function refreshUsageLock(lock: UsageLock): Promise<boolean> {
  try {
    if ((await readFile(lock.path, "utf-8")) !== lock.token) return false;
    const at = new Date();
    await utimes(lock.path, at, at);
    return true;
  } catch {
    return false;
  }
}

/** Release `lock` only while the file still holds our token (a lock taken over by another is theirs). */
export async function releaseUsageLock(lock: UsageLock): Promise<void> {
  try {
    if ((await readFile(lock.path, "utf-8")) === lock.token) await unlink(lock.path);
  } catch {
    // Gone already.
  }
}

// ── Counting ──

interface Pending {
  dataDir: string;
  counts: Map<string, Map<string, number>>; // day → line key → n ("@group" keys carry 1)
  timer: ReturnType<typeof setTimeout> | null;
  /** The gate the counts were counted under: asked again (uncached) before they are written. */
  gate: UsageGateDeps | null;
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

function mergeKey(day: Map<string, number>, key: string, n: number): void {
  day.set(key, key.startsWith("@") ? 1 : Math.min((day.get(key) ?? 0) + n, USAGE_DAY_CAP));
}

function armFlush(p: Pending): void {
  if (p.timer) return;
  p.timer = setTimeout(() => void flushUsage(p.dataDir), USAGE_FLUSH_MS);
  (p.timer as { unref?: () => void }).unref?.();
}

function add(dataDir: string, day: string, key: string, n: number, gate: UsageGateDeps): void {
  let p = pending.get(dataDir);
  if (!p) pending.set(dataDir, (p = { dataDir, counts: new Map(), timer: null, gate: null }));
  p.gate = { version: gate.version, release: gate.release, env: gate.env, config: gate.config };
  const counts = p.counts.get(day) ?? new Map<string, number>();
  p.counts.set(day, counts);
  mergeKey(counts, key, n);
  armFlush(p);
}

/**
 * Count `n` uses of a listed fact today (in memory; written within a few
 * seconds). A path that is not a listed fact, or a bad n, is ignored. Never
 * throws, never touches the disk on the caller's path.
 */
export function countUsage(path: string, n: number = 1, given: UsageCountOptions = { version: undefined }): void {
  try {
    const opts = withDefaults(given);
    if (!usageFact(path) || !Number.isInteger(n) || n < 1) return;
    const now = opts.now ?? Date.now();
    const dataDir = opts.dataDir ?? getPlannotatorDataDir();
    if (!countingOn(opts, dataDir, now)) return;
    add(dataDir, utcDay(now), path, Math.min(n, USAGE_MAX_ADD), opts);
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
    if (!countingOn(opts, dataDir, now)) {
      // Off by an environment variable or the setting: what an earlier run counted goes now, not at a later check.
      const off = usageOff(opts);
      if (off && off !== "dev") void clearUsageCounts(dataDir);
      return;
    }
    add(dataDir, utcDay(now), `@${group}`, 1, opts);
    // Days past the window and temp files a crash left go now too, not only when a check runs.
    void pruneUsage(dataDir, now);
  } catch (err) {
    debugOnce("note", err);
  }
}

/**
 * Write what is in memory into the day files: each day file is read, added
 * to and rewritten whole (temp file + rename) under the write lock, so it
 * holds one line per fact however many flushes a day has. When another
 * process holds the write lock, the counts stay in memory for the next flush.
 * Async, never throws. Flushes run one after another, so once it returns every
 * earlier count is on disk (or, with the lock busy, still in memory).
 */
export async function flushUsage(dataDir: string = getPlannotatorDataDir()): Promise<void> {
  const p = pending.get(dataDir);
  if (!p) return;
  if (p.timer) clearTimeout(p.timer);
  p.timer = null;
  const prev = writing.get(dataDir) ?? Promise.resolve();
  const next = prev.then(async () => {
    const counts = p.counts;
    p.counts = new Map();
    if (!counts.size) return;
    // Turned off since they were counted (the Settings switch, in this process or another): they are dropped, not written.
    if (p.gate && usageOff(p.gate) !== null) return;
    const kept = await writeCounts(dataDir, counts);
    if (!kept) return;
    // The lock was busy: put them back (with anything counted meanwhile) for the next flush.
    for (const [day, keys] of kept) {
      const now = p.counts.get(day) ?? new Map<string, number>();
      p.counts.set(day, now);
      for (const [key, n] of keys) mergeKey(now, key, n);
    }
    armFlush(p);
  });
  writing.set(dataDir, next.catch(() => {}));
  await next.catch(() => {});
}

const writing = new Map<string, Promise<void>>();

/** Parse a day file's text: groups and summed counts; anything else is skipped. */
function parseDayText(text: string, out: UsageDay): void {
  for (const line of text.split("\n")) {
    if (line.startsWith("@")) {
      const g = line.slice(1).trim();
      if ((USAGE_GROUPS as readonly string[]).includes(g)) out.groups.add(g as UsageGroup);
      continue;
    }
    const [key, raw, extra] = line.split(" ");
    if (extra !== undefined || !key || !usageFact(key)) continue;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > USAGE_DAY_CAP * 10) continue;
    out.counts.set(key, Math.min((out.counts.get(key) ?? 0) + n, USAGE_DAY_CAP));
  }
}

/** The day file's text: its groups, then one line per fact. */
function dayText(day: UsageDay): string {
  const lines = [...day.groups].map((g) => `@${g}`);
  for (const [key, n] of day.counts) lines.push(`${key} ${n}`);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

async function readDayFile(path: string): Promise<UsageDay> {
  const out: UsageDay = { groups: new Set(), counts: new Map() };
  try {
    if ((await stat(path)).size > USAGE_DAY_FILE_MAX_BYTES) return out;
    parseDayText(await readFile(path, "utf-8"), out);
  } catch {
    // Missing or unreadable: nothing.
  }
  return out;
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

/** Add `counts` into the day files under the write lock; the counts back when the lock is busy, null once written (or dropped on a failed write). */
async function writeCounts(dataDir: string, counts: Map<string, Map<string, number>>): Promise<Map<string, Map<string, number>> | null> {
  try {
    const dir = join(dataDir, USAGE_DIR);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lock = await acquireUsageLock(join(dir, USAGE_WRITE_LOCK_FILE), WRITE_LOCK_STALE_MS);
    if (!lock) return counts;
    try {
      for (const [day, keys] of counts) {
        const path = join(dir, `${day}.txt`);
        const current = await readDayFile(path);
        for (const [key, n] of keys) {
          if (key.startsWith("@")) current.groups.add(key.slice(1) as UsageGroup);
          else current.counts.set(key, Math.min((current.counts.get(key) ?? 0) + n, USAGE_DAY_CAP));
        }
        await writeAtomic(path, dayText(current));
      }
    } finally {
      await releaseUsageLock(lock);
    }
  } catch (err) {
    debugOnce("write", err);
  }
  return null;
}

/** The review tools' counter route (plan review, annotate, code review; both server runtimes). */
export const USAGE_TOOL_COUNT_PATH = "/api/usage-count";

/** The most keys one counter batch may carry; the rest are dropped. */
export const USAGE_MAX_BATCH_KEYS = 32;

/**
 * A review tool's batch of toolbar counts, `{ counts: { "<action>": n } }`:
 * only the actions that tool's toolbar offers (USAGE_TOOL_ACTIONS), n a whole
 * number (at most USAGE_MAX_ADD; a day at most USAGE_DAY_CAP), at most
 * USAGE_MAX_BATCH_KEYS keys; anything else is dropped. Written soon, never
 * awaited (a review server exits once the person decides). Never throws.
 */
export function countToolUsage(group: UsageToolGroup, body: unknown, opts: UsageCountOptions = { version: undefined }): void {
  try {
    const counts = (body as { counts?: unknown } | null)?.counts;
    if (!counts || typeof counts !== "object" || Array.isArray(counts)) return;
    const allowed = USAGE_TOOL_ACTIONS[group] as readonly string[];
    for (const [action, n] of Object.entries(counts).slice(0, USAGE_MAX_BATCH_KEYS)) {
      if (allowed.includes(action) && Number.isInteger(n) && (n as number) >= 1) countUsage(`${group}.${action}`, n as number, opts);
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

/** A day file, added up, with what this process has not written yet. Unknown lines are skipped; a missing, unreadable or oversized file is empty. */
export async function readUsageDay(dataDir: string, day: string): Promise<UsageDay> {
  const out = await readDayFile(join(dataDir, USAGE_DIR, `${day}.txt`));
  const mem = pending.get(dataDir)?.counts.get(day);
  if (mem) {
    for (const [key, n] of mem) {
      if (key.startsWith("@")) out.groups.add(key.slice(1) as UsageGroup);
      else out.counts.set(key, Math.min((out.counts.get(key) ?? 0) + n, USAGE_DAY_CAP));
    }
  }
  return out;
}

interface UsageState {
  tried: { inbox?: string; tools?: string };
  /** Per report day, the groups sent or refused by the Worker: never sent again. */
  sent: Record<string, UsageGroup[]>;
  /** The last report sent per group, as sent. */
  last: Partial<Record<UsageGroup, { day: string; body: string }>>;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

async function readState(dataDir: string): Promise<UsageState> {
  const state: UsageState = { tried: {}, sent: {}, last: {} };
  try {
    const raw = JSON.parse(await readFile(join(dataDir, USAGE_DIR, USAGE_STATE_FILE), "utf-8")) as Record<string, any>;
    for (const k of ["inbox", "tools"] as const) if (typeof raw?.tried?.[k] === "string" && DAY_RE.test(raw.tried[k])) state.tried[k] = raw.tried[k];
    if (raw?.sent && typeof raw.sent === "object") {
      for (const [day, groups] of Object.entries(raw.sent)) {
        if (DAY_RE.test(day) && Array.isArray(groups)) state.sent[day] = USAGE_GROUPS.filter((g) => groups.includes(g));
      }
    }
    for (const g of USAGE_GROUPS) {
      const last = raw?.last?.[g];
      if (last && typeof last.day === "string" && DAY_RE.test(last.day) && typeof last.body === "string" && last.body.length < 8192) state.last[g] = { day: last.day, body: last.body };
    }
  } catch {
    // Missing or corrupt: start fresh.
  }
  return state;
}

async function writeState(dataDir: string, state: UsageState): Promise<void> {
  await writeAtomic(join(dataDir, USAGE_DIR, USAGE_STATE_FILE), `${JSON.stringify(state)}\n`);
}

// ── The report ──

/** Raw numbers per fact (a switch: 0 or 1; a count: any whole number). */
export type UsageRawFacts = Record<string, number>;

/**
 * The report for `day` from the day's counts and, for the `inbox` group, the
 * facts the Inbox worked out. Every fact in the carried groups is bucketed;
 * nothing outside the fixed list can get in (usageReportBody throws on it).
 */
export function buildUsageReport(day: string, groups: readonly UsageGroup[], counts: Map<string, number>, inboxFacts: UsageRawFacts | null, version?: number): UsageReport {
  const facts: UsageFacts = {};
  // A fact worked out whole (the Inbox's version-3 facts) that is missing sends the version before: never a made-up zero.
  const worked = usageVersionFor(groups, (path) => typeof inboxFacts?.[path] === "number" && Number.isFinite(inboxFacts[path]));
  const v = Math.min(version ?? worked, worked);
  for (const def of USAGE_FACTS) {
    const group = usageFactGroup(def.path);
    if (!groups.includes(group) || def.since > v) continue;
    if (def.computed) {
      facts[def.path] = usageValueOf(def, inboxFacts![def.path]!);
      continue;
    }
    const raw = (counts.get(def.path) ?? 0) + (group === "inbox" ? Number(inboxFacts?.[def.path] ?? 0) || 0 : 0);
    facts[def.path] = def.kind === "switch" ? (raw > 0 ? 1 : 0) : usageBucket(raw);
  }
  return usageReportBody(day, groups, facts, v);
}

/** The days a check looks at: from USAGE_MAX_DAYS_BACK days ago to yesterday, oldest first. */
function reportDays(today: string): string[] {
  const t = Date.parse(`${today}T00:00:00Z`);
  const out: string[] = [];
  for (let back = USAGE_MAX_DAYS_BACK; back >= 1; back--) out.push(utcDay(t - back * DAY_MS));
  return out;
}

/** One report a check would send: its day, its one group, and the exact body. */
export interface PendingUsageReport {
  day: string;
  group: UsageGroup;
  body: string;
  /**
   * The same report at the version before (the facts that version had, unchanged), when the body is newer than
   * version 1: sent once in its place if the Worker refuses the body (a Worker not yet deployed with the new
   * version answers 400), so a release that reaches people before the Worker loses nothing it sent before.
   */
  fallback?: string;
}

/**
 * The reports a check would send now, oldest day first: one per day and noted
 * group not yet sent, the `inbox` group only with `inboxFacts` (the Inbox's
 * own check). The ONE builder the sender and "See what's sent" share, so what
 * is shown is what is sent. A day's `inboxFacts` that throws leaves its Inbox
 * group for the next check. Lazy per day, so a check that stops early builds
 * no more.
 */
export async function* pendingUsageReports(dataDir: string, today: string, sent: Record<string, UsageGroup[]>, inboxFacts: ((day: string) => UsageRawFacts) | undefined): AsyncGenerator<PendingUsageReport> {
  for (const day of reportDays(today)) {
    const usage = await readUsageDay(dataDir, day);
    const done = sent[day] ?? [];
    for (const group of USAGE_GROUPS) {
      if (!usage.groups.has(group) || done.includes(group)) continue;
      let facts: UsageRawFacts | null = null;
      if (group === "inbox") {
        if (!inboxFacts) continue;
        try {
          facts = inboxFacts(day);
        } catch (err) {
          debugOnce("inbox facts", err);
          continue;
        }
      }
      const report = buildUsageReport(day, [group], usage.counts, facts);
      const before = report.v > 1 ? buildUsageReport(day, [group], usage.counts, facts, report.v - 1) : null;
      yield { day, group, body: JSON.stringify(report), ...(before ? { fallback: JSON.stringify(before) } : {}) };
    }
  }
}

export interface UsageCheckDeps extends UsageCountOptions {
  /**
   * Set only by the Inbox: its facts for a past day, worked out from its store, within `budgetMs` when given (its own
   * budget otherwise). May throw; then the inbox group waits for the next day.
   */
  inboxFacts?: (day: string, budgetMs?: number) => UsageRawFacts;
  fetch?: typeof fetch;
}

export type UsageCheckResult = UsageOff | "tried-today" | "busy" | "nothing" | "sent" | "failed";

/** Remove every day file, temp file and the state (usage totals are off). */
async function clearUsage(dataDir: string): Promise<void> {
  const dir = join(dataDir, USAGE_DIR);
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) if (DAY_FILE_RE.test(name) || name === USAGE_STATE_FILE || name.endsWith(".tmp")) await unlink(join(dir, name)).catch(() => {});
}

/**
 * Usage totals were just turned off (the Settings switch, or a process that
 * starts with them off): drop what this process holds in memory and remove
 * the day files, the temp files and the state (with the last reports sent),
 * at once. Never throws.
 */
export async function clearUsageCounts(dataDir: string = getPlannotatorDataDir()): Promise<void> {
  try {
    const p = pending.get(dataDir);
    if (p) {
      if (p.timer) clearTimeout(p.timer);
      p.timer = null;
      p.counts = new Map();
    }
    // A write already under way finishes first, so it cannot bring a file back after the removal.
    await (writing.get(dataDir) ?? Promise.resolve());
    await clearUsage(dataDir);
  } catch (err) {
    debugOnce("clear", err);
  }
}

/** A temp file older than this was left by a process that died between writing and renaming (a write takes milliseconds). */
export const USAGE_TMP_STALE_MS = 5 * 60_000;

/**
 * Remove the day files older than the window (USAGE_MAX_DAYS_BACK days, sent
 * or not) and the temp files a crash left behind (older than
 * USAGE_TMP_STALE_MS, by the real clock). Runs when a tool notes its day and
 * at each check. Never throws.
 */
async function pruneUsage(dataDir: string, now: number): Promise<void> {
  try {
    const dir = join(dataDir, USAGE_DIR);
    const oldest = reportDays(utcDay(now))[0]!;
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const m = DAY_FILE_RE.exec(name);
      if (m) {
        if (m[1]! < oldest) await unlink(join(dir, name)).catch(() => {});
      } else if (name.endsWith(".tmp")) {
        const at = await stat(join(dir, name)).then((s) => s.mtimeMs).catch(() => null);
        if (at !== null && Date.now() - at > USAGE_TMP_STALE_MS) await unlink(join(dir, name)).catch(() => {});
      }
    }
  } catch (err) {
    debugOnce("prune", err);
  }
}

/** The Worker refused this report for good (its body is wrong for it): drop it and go on. A 404 (not deployed), 408 or 429 is not. */
function refused(status: number): boolean {
  return status >= 400 && status < 500 && status !== 404 && status !== 408 && status !== 429;
}

/** Remove the day files whose noted groups are all sent, under the write lock (a flush cannot bring one back half-written). */
async function removeDoneDays(dataDir: string, state: UsageState, days: string[]): Promise<void> {
  const dir = join(dataDir, USAGE_DIR);
  const lock = await acquireUsageLock(join(dir, USAGE_WRITE_LOCK_FILE), WRITE_LOCK_STALE_MS);
  if (!lock) return;
  try {
    for (const day of days) {
      const path = join(dir, `${day}.txt`);
      const usage = await readDayFile(path);
      if (usage.groups.size && [...usage.groups].every((g) => state.sent[day]?.includes(g))) await unlink(path).catch(() => {});
    }
  } finally {
    await releaseUsageLock(lock);
  }
}

/**
 * One check: when on and this sender has not tried today, send each pending
 * report (one per past day and group), oldest first. After each report the
 * state says it is sent (atomically), so a process that dies after a 2xx
 * never sends that report again. A report the Worker refuses for good is
 * dropped and the next one goes; a 404, 5xx, timeout or no network stops the
 * check, and the rest wait for tomorrow. One sender at a time (send.lock).
 * Never throws.
 */
export async function checkUsageReport(deps: UsageCheckDeps): Promise<UsageCheckResult> {
  try {
    const env = deps.env ?? process.env;
    const dataDir = deps.dataDir ?? getPlannotatorDataDir();
    const off = usageOff(deps);
    if (off) {
      if (off !== "dev") await clearUsageCounts(dataDir);
      return off;
    }
    const endpoint = usageReportEndpoint(deps.version, env, deps.release)!;
    const today = utcDay(deps.now ?? Date.now());
    const sender = deps.inboxFacts ? "inbox" : "tools";
    await flushUsage(dataDir);
    const dir = join(dataDir, USAGE_DIR);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // Drop what is too old, sent or not, and temp files a crash left behind.
    await pruneUsage(dataDir, deps.now ?? Date.now());
    const lock = await acquireUsageLock(join(dir, USAGE_LOCK_FILE), SEND_LOCK_STALE_MS);
    if (!lock) return "busy";
    try {
      const state = await readState(dataDir);
      if (state.tried[sender] === today) return "tried-today";
      state.tried[sender] = today;
      await writeState(dataDir, state);
      const days = reportDays(today);
      for (const day of Object.keys(state.sent)) if (day < days[0]!) delete state.sent[day];
      let result: UsageCheckResult = "nothing";
      for await (const report of pendingUsageReports(dataDir, today, state.sent, deps.inboxFacts)) {
        // Still ours? (A process paused past the stale time may have lost it: then it stops.)
        if (!(await refreshUsageLock(lock))) break;
        const post = async (body: string): Promise<number> => {
          try {
            const response = await (deps.fetch ?? fetch)(endpoint, {
              method: "POST",
              headers: { "content-type": "application/json", "user-agent": "plannotator" },
              body,
              signal: AbortSignal.timeout(USAGE_SEND_TIMEOUT_MS),
            });
            return response.status;
          } catch {
            return 0;
          }
        };
        let sentBody = report.body;
        let status = await post(sentBody);
        // Refused: a Worker that does not know this version yet. The version before goes once in its place.
        if (refused(status) && report.fallback) {
          sentBody = report.fallback;
          status = await post(sentBody);
        }
        // Lost the lock while waiting (paused past the stale time): the new holder owns the state now.
        if (!(await refreshUsageLock(lock))) break;
        const ok = status >= 200 && status < 300;
        if (!ok && !refused(status)) {
          result = "failed";
          break;
        }
        state.sent[report.day] = USAGE_GROUPS.filter((g) => g === report.group || state.sent[report.day]?.includes(g));
        if (ok) {
          state.last[report.group] = { day: report.day, body: sentBody };
          result = "sent";
        } else if (result === "nothing") result = "failed";
        await writeState(dataDir, state);
      }
      await removeDoneDays(dataDir, state, days);
      return result;
    } finally {
      await releaseUsageLock(lock);
    }
  } catch (err) {
    debugOnce("check", err);
    return "failed";
  }
}

/** This process's one waiting check, so the Inbox's hourly tick never stacks them. */
let scheduled: ReturnType<typeof setTimeout> | null = null;

/** A fresh delay, uniformly from USAGE_SEND_DELAY_MIN_MS to USAGE_SEND_DELAY_MAX_MS. */
export function usageSendDelay(random: () => number = Math.random): number {
  return USAGE_SEND_DELAY_MIN_MS + Math.floor(random() * (USAGE_SEND_DELAY_MAX_MS - USAGE_SEND_DELAY_MIN_MS));
}

/**
 * Run a check after a random delay (usageSendDelay; `delayMs` for tests), on an
 * unref'd timer: never awaited, never throws, never delays the caller or its
 * exit. One waiting check per process; a process that exits before it fires
 * sends nothing, and a later run tries again.
 */
export function scheduleUsageReport(deps: UsageCheckDeps & { delayMs?: number }): void {
  try {
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      void checkUsageReport(deps).catch(() => {});
    }, deps.delayMs ?? usageSendDelay());
    (scheduled as { unref?: () => void }).unref?.();
  } catch (err) {
    debugOnce("schedule", err);
  }
}

/** A report for "See what's sent": its day and its parsed body. */
export interface UsageShownReport {
  day: string;
  report: UsageReport;
}

export interface UsageReportsView {
  /** Why nothing is sent, or null when it is. */
  off: UsageOff | null;
  /** What the next check would send, built by the sender's own builder (pendingUsageReports), as it would be sent now. */
  next: UsageShownReport[];
  /** The last report sent for each group: the body that was sent, parsed (the window formats it for reading). */
  last: UsageShownReport[];
}

/** The time one "See what's sent" may spend on the Inbox's facts, for all its days together. */
export const USAGE_VIEW_BUDGET_MS = 250;

export interface UsageViewDeps extends UsageCheckDeps {
  /** The whole view's budget for `inboxFacts` (default USAGE_VIEW_BUDGET_MS) and its clock (tests pass both). */
  budgetMs?: number;
  clock?: () => number;
}

/**
 * "See what's sent": the reports waiting to be sent (exactly what a check by
 * this sender would send now) and the last report sent per group (recorded
 * when it was sent). Off, nothing is waiting: only the last sent are shown.
 * The Inbox's facts share ONE budget for every pending day: once it is spent,
 * the view holds what was built so far and nothing more. Local only, no
 * network, writes nothing. Never throws.
 */
export async function usageReportsView(deps: UsageViewDeps): Promise<UsageReportsView> {
  const off = usageOff(deps);
  const view: UsageReportsView = { off, next: [], last: [] };
  try {
    const dataDir = deps.dataDir ?? getPlannotatorDataDir();
    const state = await readState(dataDir);
    if (!off) {
      const clock = deps.clock ?? (() => performance.now());
      const budget = deps.budgetMs ?? USAGE_VIEW_BUDGET_MS;
      const start = clock();
      let spent = false;
      const facts = deps.inboxFacts;
      const inboxFacts =
        facts &&
        ((day: string): UsageRawFacts => {
          const left = budget - (clock() - start);
          if (spent || left <= 0) {
            spent = true;
            throw new Error("view budget spent");
          }
          try {
            return facts(day, left);
          } catch (err) {
            spent = true;
            throw err;
          }
        });
      for await (const r of pendingUsageReports(dataDir, utcDay(deps.now ?? Date.now()), state.sent, inboxFacts)) {
        if (spent) break;
        view.next.push({ day: r.day, report: JSON.parse(r.body) as UsageReport });
      }
    }
    for (const g of USAGE_GROUPS) {
      const last = state.last[g];
      if (last) view.last.push({ day: last.day, report: JSON.parse(last.body) as UsageReport });
    }
  } catch (err) {
    debugOnce("view", err);
  }
  return view;
}
